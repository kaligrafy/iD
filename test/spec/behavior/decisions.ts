import { mapValues } from 'es-toolkit';

import { addAlignedAddresses } from '../../../modules/behavior/aligned_addresses';
import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { takeDecision, undoDecision } from '../../../modules/behavior/decisions';
import { addressNotInRqa } from '../../../modules/behavior/missing_address';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import type { Postponed, RegistryUnit } from '../../../modules/core/registry_types';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/decisions', () => {
    const DOOR = metersFrom(FAKE_LOC, 5, 0);
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const DEMOLISHED = 'Building probably demolished';
    const NO_ANSWER = 'the address API does not answer this request. It may be older than this version of iD: start it again (yarn start:api).';
    const POSTPONED: Postponed = { reason: DEMOLISHED, revalidate: false };
    const TO_VALIDATE: Postponed = { reason: DEMOLISHED, revalidate: true };
    let map: Awaited<ReturnType<typeof addressMap>>;

    /** Units of the lot, aligned at the same place by default, and what the API has saved after a decision, or its error */
    async function start(units: Partial<RegistryUnit>[] = [{}], saved: Record<string, Postponed> | string = {}) {
        map = await addressMap({
            lots: [fakeLot()],
            units: units.map((unit, i) => fakeUnit({ id: `unit-${i + 1}`, aligned: true, ...unit })),
            rqaPoints: [fakeRqaPoint({ osmTags: TAGS })]
        });
        behaviorAddressPoints(map.context)();
        const { answer } = map.socket;
        const decision = typeof saved === 'string' ? { status: 'error', error: saved } : {
            status: 'ok',
            result: { units: mapValues(saved, (postponed) => ({ postponed, remarks: [] })), rqa: {} }
        };
        map.socket.answer = (event, arg) => (/\.(decide|undoDecision)$/.test(event) ? decision : answer(event, arg));
    }

    afterEach(() => { map.remove(); });

    const units = () => map.service.getError('unit-1')!.units;
    const place = () => ({ units: units(), rqaPoints: [] });
    const decisions = () => map.socket.requests.filter(({ event }) => event !== 'propertyRegistry.tile');

    it.each([
        { choice: 'postpone' as const, reason: null },
        { choice: 'probably_demolished' as const, reason: DEMOLISHED }
    ])('$choice: postpones all the units of the place', async ({ choice, reason }) => {
        const postponed = { reason, revalidate: false };
        await start([{}, {}], { 'unit-1': postponed, 'unit-2': postponed });
        expect(await takeDecision(map.context, place(), choice)).toBe(true);
        expect(units().map((unit) => unit.postponed)).toEqual([postponed, postponed]);
        expect(decisions()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: ['unit-1', 'unit-2'], rqaIds: [], decision: 'postpone', text: reason }
        }]);
    });

    it('postpone: gives an address to validate again the reason the API kept', async () => {
        await start([{ postponed: TO_VALIDATE }], { 'unit-1': POSTPONED });
        await takeDecision(map.context, place(), 'postpone');
        expect(units()[0].postponed).toEqual(POSTPONED);
    });

    it('undo: no longer postpones the address', async () => {
        await start([{ postponed: POSTPONED }]);
        expect(await undoDecision(map.context, place(), 'postpone')).toBe(true);
        expect(units()[0].postponed).toBeNull();
        expect(decisions()).toEqual([{
            event: 'propertyRegistry.undoDecision',
            arg: { unitIds: ['unit-1'], rqaIds: [], decision: 'postpone' }
        }]);
    });

    it('saves the point of the unit before, for the API to postpone it there', async () => {
        await start([{ aligned: false }], { 'unit-1': POSTPONED });
        placeUnits(map.context, { units: units(), rqaPoints: [] }, DOOR);
        await takeDecision(map.context, place(), 'postpone');
        expect(units()[0].postponed).not.toBeNull();
        expect(decisions().map(({ event }) => event)).toEqual(['propertyRegistry.savePoints', 'propertyRegistry.decide']);
        expect(map.service.pendingCount()).toBe(0);
    });

    it.each([
        { description: 'refused by the API', remarks: [], error: 'read only', requests: 1 },
        { description: 'with an API which does not know it', remarks: undefined, error: NO_ANSWER, requests: 0 }
    ])('tells when it fails, $description', async ({ remarks, error, requests }) => {
        await start([{ remarks }], 'read only');
        expect(await takeDecision(map.context, place(), 'postpone')).toBe(false);
        expect(map.message()).toBe(`The decision is not saved: ${error}`);
        expect(units()[0].postponed).toBeNull();
        expect(decisions()).toHaveLength(requests);
    });

    describe('a postponed address', () => {
        const osmEdits = () => map.context.history().changes().created;

        it('is not added to OSM with the missing ones, but once it is to validate again', async () => {
            await start([{ postponed: POSTPONED }]);
            addAlignedAddresses(map.context);
            expect(osmEdits()).toEqual([]);
            expect(map.message()).toBe('No address to add in this view. Aligned points still without address: 0.');
            map.remove();
            await start([{ postponed: TO_VALIDATE }]);
            addAlignedAddresses(map.context);
            expect(osmEdits()).toHaveLength(1);
        });

        it('is not added to OSM when its unit is moved', async () => {
            await start([{ postponed: POSTPONED }]);
            placeUnits(map.context, linkedPlace(map.context, units()), DOOR);
            expect(map.service.pendingCount()).toBeGreaterThan(0);
            expect(osmEdits()).toEqual([]);
        });

        it.each([
            { postponed: null, isProposed: true },
            { postponed: TO_VALIDATE, isProposed: true },
            { postponed: POSTPONED, isProposed: false }
        ])('is not proposed without the RQA: $postponed', async ({ postponed, isProposed }) => {
            map = await addressMap({
                lots: [fakeLot()],
                units: [fakeUnit({ aligned: true, addresses: [fakeAddress('12 Rue A', { sources: ['PR', 'DGEQ'] })], postponed })]
            });
            expect(addressNotInRqa(map.context, units()) !== undefined).toBe(isProposed);
        });
    });
});
