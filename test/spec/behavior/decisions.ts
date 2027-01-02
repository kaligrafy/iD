import { mapValues } from 'es-toolkit';

import { addAlignedAddresses } from '../../../modules/behavior/aligned_addresses';
import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { takeDecision, undoDecision } from '../../../modules/behavior/decisions';
import { addressNotInRqa } from '../../../modules/behavior/missing_address';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import { elementsStillInOsm, removeFromOsm } from '../../../modules/behavior/removed_address';
import type { Postponed, RegistryUnit } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import { modeSelect } from '../../../modules/modes/select';
import { osmWay } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/decisions', () => {
    const DOOR = metersFrom(FAKE_LOC, 5, 0);
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const DEMOLISHED = 'Bâtiment probablement démoli';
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

    it('ignore: removes from OSM only the ignored address of a unit with several ones', async () => {
        const address = '20 Rue B';
        await start([{ addresses: [fakeAddress('12 Rue A'), fakeAddress(address)], ignoredAddresses: [] }]);
        map.socket.answer = () => ({
            status: 'ok',
            result: { units: { 'unit-1': { postponed: null, remarks: [], ignoredAddresses: [{ text: address, reason: null }] } }, rqa: {} }
        });
        const kept = map.addNode(DOOR, TAGS);
        const missing = map.addNode(metersFrom(FAKE_LOC, 0, 5), { 'addr:housenumber': '20', 'addr:street': 'Rue B' });
        expect(await takeDecision(map.context, place(), 'ignore_nonexistent', '', address)).toBe(true);
        expect(map.context.hasEntity(kept.id)?.tags).toEqual(TAGS);
        expect(map.context.hasEntity(missing.id)).toBeUndefined();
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

    it.each<{ choice: Parameters<typeof takeDecision>[2]; isRemoved: boolean }>([
        { choice: 'postpone', isRemoved: true },
        { choice: 'probably_demolished', isRemoved: true },
        { choice: 'ignore_other', isRemoved: true },
        { choice: 'note', isRemoved: false },
        { choice: 'report', isRemoved: false },
        { choice: 'report_mamh', isRemoved: false },
        { choice: 'no_postal_code', isRemoved: false },
        { choice: 'confirm_osm_place', isRemoved: false }
    ])('$choice removes the address from OSM: $isRemoved', async ({ choice, isRemoved }) => {
        await start();
        const { id } = map.addNode(DOOR, TAGS);
        map.socket.answer = () => ({ status: 'ok', result: { units: { 'unit-1': { postponed: null, remarks: [] } }, rqa: {} } });
        expect(await takeDecision(map.context, place(), choice, 'A reason')).toBe(true);
        expect(map.context.hasEntity(id) === undefined).toBe(isRemoved);
    });

    describe('a postponed address still in OSM', () => {
        const stillThere = (units = map.service.units(new geoExtent(FAKE_LOC).padByMeters(50))) => (
            elementsStillInOsm(map.context, { units, rqaPoints: [] }).map(({ id }) => id)
        );

        it.each<{ description: string; units: Partial<RegistryUnit>[]; tags?: Tags; expected: boolean }>([
            { description: 'postponed', units: [{ postponed: POSTPONED }], expected: true },
            { description: 'with another number too', units: [{ postponed: POSTPONED }], tags: { ...TAGS, 'addr:housenumber': '12;14' }, expected: true },
            { description: 'with another number only', units: [{ postponed: POSTPONED }], tags: { ...TAGS, 'addr:housenumber': '14' }, expected: false },
            { description: 'without address', units: [{ postponed: POSTPONED }], tags: { entrance: 'yes' }, expected: false },
            { description: 'not postponed', units: [{}], expected: false },
            { description: 'to validate again', units: [{ postponed: TO_VALIDATE }], expected: false },
            { description: 'of another unit not postponed', units: [{ postponed: POSTPONED }, {}], expected: false },
            { description: 'of units all postponed', units: [{ postponed: POSTPONED }, { postponed: POSTPONED }], expected: true }
        ])('is found when it is $description: $expected', async ({ units, tags = TAGS, expected }) => {
            await start(units);
            const { id } = map.addNode(DOOR, tags);
            expect(stillThere()).toEqual(expected ? [id] : []);
        });

        it('is no longer found once it is removed', async () => {
            await start([{ postponed: POSTPONED }]);
            map.addNode(DOOR, TAGS);
            removeFromOsm(map.context, place());
            expect(stillThere()).toEqual([]);
            map.context.undo();
            expect(stillThere()).toHaveLength(1);
        });

        it('is found on an RQA point without unit', async () => {
            await start([]);
            const { id } = map.addNode(DOOR, TAGS);
            const [point] = map.service.rqaPoints(new geoExtent(FAKE_LOC).padByMeters(50));
            const found = (postponed: Postponed | null) => (
                elementsStillInOsm(map.context, { units: [], rqaPoints: [{ ...point, postponed }] }).map((entity) => entity.id)
            );
            expect([found(null), found(POSTPONED)]).toEqual([[], [id]]);
        });
    });

    describe('an ignored address', () => {
        const IGNORED = { units: { 'unit-1': { postponed: null, remarks: [{ kind: 'ignore', text: 'Gone' }] } }, rqa: {} };

        /** Ignore the address of the unit, `12 Rue A`, with this answer of the API */
        function ignore(answer: object = { status: 'ok', result: IGNORED }) {
            map.socket.answer = () => answer;
            return takeDecision(map.context, place(), 'ignore_gone', 'Gone');
        }

        it.each<{ description: string; tags: Tags; expected: Tags | undefined }>([
            { description: 'deletes a node with only this address', tags: { ...TAGS, 'addr:city': 'Laval' }, expected: undefined },
            { description: 'keeps an entrance', tags: { ...TAGS, entrance: 'yes' }, expected: { entrance: 'yes' } },
            { description: 'keeps a shop', tags: { ...TAGS, shop: 'bakery' }, expected: { shop: 'bakery' } },
            {
                description: 'keeps the other numbers',
                tags: { ...TAGS, 'addr:housenumber': '12;14' },
                expected: { ...TAGS, 'addr:housenumber': '14' }
            },
            { description: 'keeps another number', tags: { ...TAGS, 'addr:housenumber': '14' }, expected: { ...TAGS, 'addr:housenumber': '14' } },
            { description: 'keeps another street', tags: { ...TAGS, 'addr:street': 'Rue B' }, expected: { ...TAGS, 'addr:street': 'Rue B' } }
        ])('$description', async ({ tags, expected }) => {
            await start();
            const { id } = map.addNode(DOOR, tags);
            expect(await ignore()).toBe(true);
            expect(map.context.hasEntity(id)?.tags).toEqual(expected);
        });

        it('keeps a building, without its address', async () => {
            await start();
            const nodes = [[0, 0], [10, 0], [10, 10]].map(([east, north]) => map.addNode(metersFrom(FAKE_LOC, east, north), {}));
            const ids = nodes.map(({ id }) => id);
            const building = new osmWay({ nodes: [...ids, ids[0]], tags: { ...TAGS, building: 'house' } });
            map.context.history().merge([building]);
            await ignore();
            expect(map.context.entity(building.id).tags).toEqual({ building: 'house' });
        });

        it('is put back in OSM in one undo, and told', async () => {
            await start();
            const { id } = map.addNode(DOOR, TAGS);
            map.context.enter(modeSelect(map.context, [id]));
            await ignore();
            expect(map.context.mode()!.id).toBe('browse');
            expect(map.message()).toMatch(/removed from OSM/);
            map.context.undo();
            expect(map.context.hasEntity(id)?.tags).toEqual(TAGS);
        });

        it('stays in OSM when the decision is not saved', async () => {
            await start();
            const { id } = map.addNode(DOOR, TAGS);
            expect(await ignore({ status: 'error', error: 'read only' })).toBe(false);
            expect(map.context.hasEntity(id)).toBeTruthy();
        });

        it('is not added to OSM with the missing ones', async () => {
            await start();
            await ignore();
            addAlignedAddresses(map.context);
            expect(map.context.history().changes().created).toEqual([]);
        });
    });
});
