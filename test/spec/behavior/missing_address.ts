import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmWay, type osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/missing_address', () => {
    /** In the lot of 20 m, out of the point of the unit, and out of the lot */
    const DOOR = metersFrom(FAKE_LOC, 6, 0);
    const CORNER = metersFrom(FAKE_LOC, -8, -8);
    const OUTSIDE = metersFrom(FAKE_LOC, 30, 0);
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval' };
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = {}) {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' })],
            rqaPoints: [fakeRqaPoint({ loc: CORNER, osmTags: TAGS })],
            ...content
        });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    /** OSM nodes and ways created or changed in iD */
    const edited = () => {
        const { created, modified } = map.context.history().changes();
        return [...created, ...modified];
    };
    const shiftClick = (loc: Vec2, options = {}) => map.click(loc, { shiftKey: true, ...options });

    it.each([
        { description: 'Shift+click', place: () => shiftClick(DOOR) },
        {
            description: 'a drag',
            place: () => {
                const [from, to] = [FAKE_LOC, DOOR].map((loc) => map.context.projection(loc));
                map.mouse('mousedown', FAKE_LOC, { on: map.target('a'), buttons: 1 });
                for (const part of [0.5, 1]) {
                    const offset: Vec2 = [part * (to[0] - from[0]), part * (to[1] - from[1])];
                    map.mouse('mousemove', FAKE_LOC, { buttons: 1, offset });
                }
                map.mouse('mouseup', FAKE_LOC, { offset: [to[0] - from[0], to[1] - from[1]] });
            }
        }
    ])('is made in OSM where $description puts the units, in the same step', async ({ place }) => {
        await start();
        place();
        const [node, ...others] = edited() as osmNode[];
        expect(others).toEqual([]);
        expect(node.tags).toEqual(TAGS);
        expect(node.loc.map((degrees, i) => Math.abs(degrees - DOOR[i]) < 2e-6)).toEqual([true, true]);
        expect(isSamePoint(node.loc, map.positions().a.loc)).toBe(true);
        expect(isSamePoint(node.loc, map.rqaPositions()['rqa-1'])).toBe(true);
        expect(linkedPlace(map.context, map.service.getError('a')!.units).door!.id).toBe(node.id);
        expect(map.message()).toBe('');

        map.context.undo();
        expect(edited()).toEqual([]);
        expect(map.positions().a.loc).toEqual(FAKE_LOC);
        map.context.redo();
        expect(edited().map(({ id }) => id)).toEqual([node.id]);
        // They now follow it
        shiftClick(CORNER);
        expect(edited().map(({ id }) => id)).toEqual([node.id]);
        expect(isSamePoint(map.nodeLoc(node.id), map.positions().a.loc)).toBe(true);
    });

    it.each([
        { description: 'the entrance where the units are put', entrance: DOOR, click: () => shiftClick(DOOR, { on: map.nodeTarget('n1') }), loc: DOOR },
        { description: 'their own entrance, which follows them', entrance: FAKE_LOC, click: () => shiftClick(CORNER), loc: CORNER }
    ])('is added to $description, without another node', async ({ entrance, click, loc }) => {
        await start();
        map.addNode(entrance, { entrance: 'main' }, 'n1');
        click();
        expect(edited().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: { entrance: 'main', ...TAGS } }]);
        expect(map.nodeLoc('n1').map((degrees, i) => Math.abs(degrees - loc[i]) < 2e-6)).toEqual([true, true]);
        map.context.undo();
        expect(edited()).toEqual([]);
    });

    it('is made in the second lot of the house, of the same owner', async () => {
        await start({ lots: [fakeLot(), fakeLot({ number: '2', loc: metersFrom(FAKE_LOC, 20, 0), owners: fakeLot().owners })] });
        const door = metersFrom(FAKE_LOC, 14, 0);
        shiftClick(door);
        expect(edited()).toEqual([expect.objectContaining({ tags: TAGS, loc: door.map((degrees) => expect.closeTo(degrees, 5)) })]);
        expect(isSamePoint((edited()[0] as osmNode).loc, map.positions().a.loc)).toBe(true);
    });

    it('is made when OSM only has the address on an interpolation line', async () => {
        await start();
        map.addNode(CORNER, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1');
        map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n1'], tags: { 'addr:interpolation': 'even' } })]);
        shiftClick(DOOR);
        expect(edited()).toHaveLength(1);
    });

    const withRqa = (other: Parameters<typeof fakeRqaPoint>[0]) => ({
        rqaPoints: [{}, other].map((point) => fakeRqaPoint({ loc: CORNER, osmTags: TAGS, ...point }))
    });
    type NotMadeCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void; click?: Vec2 };
    it.each<NotMadeCase>([
        { description: 'the lot has an OSM address', prepare: () => { map.addNode(CORNER, { 'addr:housenumber': '14' }, 'n1'); } },
        { description: 'the lot has a shop with an address', prepare: () => { map.addNode(CORNER, { shop: 'yes', 'addr:housenumber': '12' }, 'n1'); } },
        {
            description: 'the building of the lot has an address',
            prepare: () => {
                [[-5, -5], [5, -5], [5, 5]].forEach(([x, y], i) => map.addNode(metersFrom(FAKE_LOC, x, y), {}, `n${i + 1}`));
                map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags: { building: 'yes', 'addr:housenumber': '12' } })]);
            }
        },
        {
            description: 'OSM has the address a little farther',
            prepare: () => { map.addNode(OUTSIDE, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1'); }
        },
        { description: 'the OSM data of the lot is not loaded', prepare: () => { map.isDataLoaded.mockReturnValue(false); } },
        { description: 'the RQA has another number in the lot', content: withRqa({ ids: ['rqa-2'], loc: DOOR, civic: '14', address: fakeAddress('14 Rue A') }) },
        { description: 'the RQA has the number on two streets', content: withRqa({ ids: ['rqa-2'], address: fakeAddress('12 Rue B') }) },
        { description: 'the RQA has two points with the address', content: withRqa({ ids: ['rqa-2'] }) },
        { description: 'the lot has two units', content: { units: ['a', 'b'].map((id) => fakeUnit({ id })) } },
        { description: 'the RQA has no address in the lot', content: { rqaPoints: [] } },
        { description: 'the units were separated from OSM', content: { units: [fakeUnit({ id: 'a', separated: true })] } },
        { description: 'the units are put out of their lot', click: OUTSIDE }
    ])('is not made when $description', async ({ content, prepare, click }) => {
        await start(content);
        prepare?.();
        if (click) {
            const { units } = map.service.getError('a')!;
            placeUnits(map.context, linkedPlace(map.context, units), click);
        } else {
            shiftClick(DOOR);
        }
        expect(map.positions().a.aligned).toBe(true);
        expect(edited()).toEqual([]);
        expect(map.message()).toBe('');
    });

    it.each([
        { description: 'without all its tags', osmTags: null, expected: /^12 Rue A is not added to OSM: its street is not combined/ },
        { description: 'with an API which does not give them', osmTags: undefined, expected: /^12 Rue A is not added to OSM: the address API is older/ }
    ])('is not made $description, and a message tells it', async ({ osmTags, expected }) => {
        await start({ rqaPoints: [fakeRqaPoint({ loc: CORNER, osmTags })] });
        shiftClick(DOOR);
        expect(map.positions().a.aligned).toBe(true);
        expect(edited()).toEqual([]);
        expect(map.message()).toMatch(expected);
    });
});
