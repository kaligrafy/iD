import { mapValues } from 'es-toolkit';

import { addAlignedAddresses } from '../../../modules/behavior/aligned_addresses';
import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { addressNotInRqa } from '../../../modules/behavior/missing_address';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import type { Postponed, RegistryUnit } from '../../../modules/core/registry_types';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('operations/postpone', () => {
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

    const selectUnit = () => { map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any); };
    const selectDoor = () => {
        map.addNode(DOOR, TAGS, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
    };
    const units = () => map.service.getError('unit-1')!.units;
    const IDS = ['postpone', 'probably_demolished', 'undo_postpone'];
    /** Operations postponing the selected address in the menu of a right click */
    const operations = () => editMenuOperations(map.context, map.context.projection(FAKE_LOC)).filter(({ id }) => IDS.includes(id));
    const run = (id: string) => operations().find((operation) => operation.id === id)!();
    const decisions = () => map.socket.requests.filter(({ event }) => event !== 'propertyRegistry.tile');

    it.each<{ description: string; units: Partial<RegistryUnit>[]; expected: string[] }>([
        { description: 'an address', units: [{}], expected: ['postpone', 'probably_demolished'] },
        { description: 'a unit to align', units: [{ aligned: false }], expected: ['postpone', 'probably_demolished'] },
        { description: 'a postponed address', units: [{ postponed: POSTPONED }], expected: ['undo_postpone'] },
        { description: 'an address to validate again', units: [{ postponed: TO_VALIDATE }], expected: IDS },
        { description: 'units with one postponed', units: [{ postponed: POSTPONED }, {}], expected: IDS },
        { description: 'a unit without number', units: [{ addresses: [fakeAddress('Rue A', { civics: [] })] }], expected: [] }
    ])('are the ones of $description', async ({ units: loaded, expected }) => {
        await start(loaded);
        selectUnit();
        expect(operations().map(({ id }) => id)).toEqual(expected);
    });

    it('are the ones of the units of an OSM address, and of nothing else', async () => {
        await start();
        expect(operations()).toEqual([]);
        selectDoor();
        expect(operations().map(({ id }) => id)).toEqual(['postpone', 'probably_demolished']);
        map.context.layers().layer('address-validation').enabled(false);
        expect(operations()).toEqual([]);
    });

    it('have their name and what they do', async () => {
        await start();
        selectUnit();
        const texts = operations().map(({ title, tooltip }) => (
            [title, tooltip()].map((render) => map.container.append('p').call(render).text())
        ));
        expect(texts).toEqual([
            ['Postpone', 'Validate this address again later, once the property registry changes.'],
            [DEMOLISHED, 'Postpone this address with this reason, until the property registry changes.']
        ]);
    });

    it.each([
        { id: 'postpone', reason: null },
        { id: 'probably_demolished', reason: DEMOLISHED }
    ])('$id: postpones all the units of the place', async ({ id, reason }) => {
        const postponed = { reason, revalidate: false };
        await start([{}, {}], { 'unit-1': postponed, 'unit-2': postponed });
        selectUnit();
        run(id);
        await vi.waitFor(() => expect(units().map((unit) => unit.postponed)).toEqual([postponed, postponed]));
        expect(decisions()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: ['unit-1', 'unit-2'], rqaIds: [], decision: 'postpone', text: reason }
        }]);
        expect(operations().map((operation) => operation.id)).toEqual(['undo_postpone']);
    });

    it('postpone: gives an address to validate again the reason the API kept', async () => {
        await start([{ postponed: TO_VALIDATE }], { 'unit-1': POSTPONED });
        selectUnit();
        run('postpone');
        await vi.waitFor(() => expect(units()[0].postponed).toEqual(POSTPONED));
    });

    it('undo_postpone: no longer postpones the address', async () => {
        await start([{ postponed: POSTPONED }]);
        selectUnit();
        run('undo_postpone');
        await vi.waitFor(() => expect(units()[0].postponed).toBeNull());
        expect(decisions()).toEqual([{
            event: 'propertyRegistry.undoDecision',
            arg: { unitIds: ['unit-1'], rqaIds: [], decision: 'postpone' }
        }]);
    });

    it('saves the point of the unit before, for the API to postpone it there', async () => {
        await start([{ aligned: false }], { 'unit-1': POSTPONED });
        placeUnits(map.context, { units: units(), rqaPoints: [] }, DOOR);
        selectUnit();
        run('postpone');
        await vi.waitFor(() => expect(units()[0].postponed).not.toBeNull());
        expect(decisions().map(({ event }) => event)).toEqual(['propertyRegistry.savePoints', 'propertyRegistry.decide']);
        expect(map.service.pendingCount()).toBe(0);
    });

    it.each([
        { description: 'refused by the API', remarks: [], error: 'read only', requests: 1 },
        { description: 'with an API which does not know it', remarks: undefined, error: NO_ANSWER, requests: 0 }
    ])('tells when it fails, $description', async ({ remarks, error, requests }) => {
        await start([{ remarks }], 'read only');
        selectUnit();
        run('postpone');
        await vi.waitFor(() => expect(map.message()).toBe(`The decision is not saved: ${error}`));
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
