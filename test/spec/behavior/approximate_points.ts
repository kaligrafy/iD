import { omit } from 'es-toolkit';

import { actionChangeTags } from '../../../modules/actions/change_tags';
import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { behaviorFollowAccuracy, setMaxError } from '../../../modules/behavior/approximate_points';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/approximate_points', () => {
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const OTHER_DOOR = metersFrom(FAKE_LOC, 5, 0);
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(unit: Parameters<typeof fakeUnit>[0] = {}, tags: Tags | null = TAGS, rqaPoints = [fakeRqaPoint()]) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit({ id: 'a', ...unit })], rqaPoints });
        behaviorAddressPoints(map.context)();
        behaviorFollowAccuracy(map.context)();
        if (tags) map.addNode(FAKE_LOC, tags, 'n1');
    }

    afterEach(() => { map.remove(); });

    const units = () => map.service.getError('a')!.units;
    const state = () => {
        const [{ aligned, approximate, maxErrorM }] = units();
        return { aligned, approximate, maxErrorM };
    };
    const accuracy = () => map.context.entity('n1').tags['accuracy:meters'];
    const typeTag = (value: string | undefined, change: 'perform' | 'replace' = 'perform') => {
        const tags = omit(map.context.entity('n1').tags, ['accuracy:meters']);
        map.context[change](actionChangeTags('n1', value === undefined ? tags : { ...tags, 'accuracy:meters': value }), 'Change tags');
    };
    const EXACT = { aligned: null, approximate: false, maxErrorM: null };
    const within = (maxErrorM: number | null) => ({ aligned: true, approximate: true, maxErrorM });

    it('marks the units and their OSM address as approximate, then as exact, each in a step to undo', async () => {
        await start();
        setMaxError(map.context, { units: units() }, 42);
        expect([state(), accuracy()]).toEqual([within(42), '42']);
        setMaxError(map.context, { units: units() }, null);
        expect([state(), accuracy()]).toEqual([{ ...EXACT, aligned: true }, undefined]);
        map.context.undo();
        expect([state(), accuracy()]).toEqual([within(42), '42']);
        map.context.undo();
        expect([state(), accuracy()]).toEqual([EXACT, undefined]);
        map.context.redo();
        expect([state(), accuracy()]).toEqual([within(42), '42']);
    });

    it('saves the distance', async () => {
        await start();
        setMaxError(map.context, { units: units() }, 42);
        map.socket.requests = [];
        map.service.save();
        await vi.waitFor(() => expect(map.socket.requests).toMatchObject([{
            event: 'propertyRegistry.savePoints',
            arg: { points: [{ ids: ['a'], aligned: true, separated: false, approximate: true, maxErrorM: 42 }] }
        }]));
    });

    it.each([
        { description: 'another OSM address', unit: { loc: OTHER_DOOR } },
        { description: 'the OSM address of separated units', unit: { separated: true } }
    ])('does not change the tags of $description', async ({ unit }) => {
        await start(unit);
        setMaxError(map.context, { units: units() }, 42);
        expect([state(), accuracy()]).toEqual([within(42), undefined]);
    });

    it.each([
        { description: 'a distance', value: '60', expected: within(60) },
        { description: 'not a distance', value: 'about 60', expected: within(null) },
        { description: 'nothing', value: undefined, expected: { ...EXACT, aligned: true } }
    ])('follows the tag with $description, undone with it', async ({ value, expected }) => {
        await start();
        setMaxError(map.context, { units: units() }, 42);
        typeTag(value);
        expect(state()).toEqual(expected);
        map.context.undo();
        expect([state(), accuracy()]).toEqual([within(42), '42']);
        map.context.redo();
        expect(state()).toEqual(expected);
    });

    it('follows each letter typed in the tag, in a single step', async () => {
        await start();
        typeTag('6');
        typeTag('60', 'replace');
        expect(state()).toEqual(within(60));
        map.context.undo();
        expect(state()).toEqual(EXACT);
    });

    it('does not follow the tag with an API which would not save it', async () => {
        await start({ maxErrorM: undefined });
        typeTag('60');
        expect(state()).toEqual({ ...EXACT, maxErrorM: undefined });
        expect(map.service.pendingCount()).toBe(0);
    });

    it('adds the distance to the address added to OSM', async () => {
        await start({ approximate: true, maxErrorM: 42 }, null, [fakeRqaPoint({ osmTags: TAGS })]);
        placeUnits(map.context, linkedPlace(map.context, units()), OTHER_DOOR);
        const [node] = map.context.history().intersects(map.context.map().extent());
        expect(node.tags).toEqual({ ...TAGS, 'accuracy:meters': '42' });
        expect(state()).toEqual(within(42));
    });

    it.each([
        { description: 'exact', tags: TAGS, expected: { ...EXACT, aligned: true } },
        { description: 'approximate', tags: { ...TAGS, 'accuracy:meters': '7' }, expected: within(7) }
    ])('makes the units placed on an $description door like it, without changing its tags', async ({ tags, expected }) => {
        await start({ approximate: true, maxErrorM: 42, loc: OTHER_DOOR }, tags);
        placeUnits(map.context, linkedPlace(map.context, units()), FAKE_LOC, map.context.entity('n1') as any);
        expect(state()).toEqual(expected);
        expect(map.context.entity('n1').tags).toEqual(tags);
    });
});
