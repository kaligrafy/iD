import { isMovable, linkedPlace, placesOfDoor } from '../../../modules/behavior/registry_links';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmWay } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

/** Lots of 20 m side by side */
const NEXT = metersFrom(FAKE_LOC, 20, 0);
const LOTS = [fakeLot(), fakeLot({ number: '2', loc: NEXT })];
const BESIDE = metersFrom(FAKE_LOC, 5, 0);
const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };

describe('behavior/registry_links', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    afterEach(() => { map.remove(); });

    type Node = { id: `n${number}`; loc: Vec2; tags: Tags };
    const door: Node = { id: 'n1', loc: BESIDE, tags: ADDRESS };

    async function start(content: Partial<RegistryTile> = {}, nodes: Node[] = []) {
        map = await addressMap({ lots: LOTS, units: [fakeUnit({ id: 'a' })], ...content });
        for (const { id, loc, tags } of nodes) map.addNode(loc, tags, id);
    }

    const placeOf = (id: string) => linkedPlace(map.context, map.service.getError(id)!.units);

    describe('door of the units of a place', () => {
        it.each<{ description: string; content?: Partial<RegistryTile>; nodes: Node[]; expected?: string }>([
            { description: 'the one at the same point', nodes: [{ ...door, loc: FAKE_LOC, tags: { entrance: 'yes' } }], expected: 'n1' },
            {
                description: 'the one at the same point, before the one with their number',
                nodes: [door, { id: 'n2', loc: FAKE_LOC, tags: { entrance: 'yes' } }],
                expected: 'n2'
            },
            { description: 'the one of the lot with their number', nodes: [door], expected: 'n1' },
            {
                description: 'the one with their number written otherwise',
                content: { units: [fakeUnit({ id: 'a', civic: '12A' })] },
                nodes: [{ ...door, tags: { 'addr:housenumber': '12-a' } }],
                expected: 'n1'
            },
            {
                description: 'the one with their number, beside a shop and an entrance without address',
                nodes: [
                    door,
                    { id: 'n2', loc: FAKE_LOC.map((degrees) => degrees + 1e-5) as Vec2, tags: { ...ADDRESS, shop: 'bakery' } },
                    { id: 'n3', loc: metersFrom(FAKE_LOC, 0, 5), tags: { entrance: 'service' } }
                ],
                expected: 'n1'
            },
            { description: 'none with another number', nodes: [{ ...door, tags: { 'addr:housenumber': '14' } }] },
            {
                description: 'none of two with an address',
                nodes: [door, { id: 'n2', loc: metersFrom(FAKE_LOC, 0, 5), tags: { 'addr:housenumber': '14' } }]
            },
            {
                description: 'none with units at two places in the lot',
                content: { units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: metersFrom(FAKE_LOC, 0, 5) })] },
                nodes: [door]
            },
            {
                description: 'none for units with several numbers',
                content: { units: [fakeUnit({ id: 'a', civic: null })] },
                nodes: [door]
            },
            {
                description: 'none for a separated unit, even at the same point',
                content: { units: [fakeUnit({ id: 'a', separated: true })] },
                nodes: [door, { id: 'n2', loc: FAKE_LOC, tags: { entrance: 'yes' } }]
            },
            { description: 'none in the next lot', nodes: [{ ...door, loc: NEXT }] },
            {
                description: 'the one in the next lot of the same owner, without any house',
                content: { lots: [LOTS[0], { ...LOTS[1], owners: LOTS[0].owners }] },
                nodes: [{ ...door, loc: NEXT }],
                expected: 'n1'
            },
            { description: 'none without cadastre', content: { lots: undefined }, nodes: [door] }
        ])('is $description', async ({ content, nodes, expected }) => {
            await start(content, nodes);
            expect(placeOf('a').door?.id).toBe(expected);
        });

        it('is none before the OSM data of the whole lot is loaded', async () => {
            await start({}, [door]);
            const [east] = metersFrom(FAKE_LOC, 9, 0);
            map.isDataLoaded.mockImplementation(([lon]) => lon < east);
            expect(placeOf('a').door).toBeUndefined();
        });

        it('comes with all the units at less than 1 m in the lot, and their RQA point', async () => {
            await start({
                units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: metersFrom(FAKE_LOC, 0.5, 0) })],
                rqaPoints: [fakeRqaPoint()]
            }, [door]);
            const { units, rqaPoints, door: found } = placeOf('a');
            expect(units.map(({ id }) => id).sort()).toEqual(['a', 'b']);
            expect(rqaPoints.map(({ id }) => id)).toEqual(['rqa-1']);
            expect(found!.id).toBe('n1');
        });
    });

    describe('places of a door', () => {
        it.each<{ description: string; content?: Partial<RegistryTile>; nodes?: Node[]; expected: string[][] }>([
            { description: 'the one of its lot with its number', expected: [['a']] },
            {
                description: 'the one at the same point, with several units',
                content: { units: ['a', 'b'].map((id) => fakeUnit({ id, loc: BESIDE, civic: null })) },
                expected: [['a', 'b']]
            },
            {
                description: 'the one at the same point, not the separated units there',
                content: { units: [fakeUnit({ id: 'a', loc: BESIDE }), fakeUnit({ id: 'b', loc: BESIDE, separated: true })] },
                expected: []
            },
            {
                description: 'none with another number',
                content: { units: [fakeUnit({ id: 'a', civic: '14' })] },
                expected: []
            },
            { description: 'none for a shop', nodes: [{ ...door, tags: { ...ADDRESS, shop: 'bakery' } }], expected: [] }
        ])('are $description', async ({ content, nodes = [door], expected }) => {
            await start(content, nodes);
            const places = placesOfDoor(map.context, map.context.entity('n1'));
            expect(places.map(({ units }) => units.map(({ id }) => id).sort())).toEqual(expected);
        });

        it('are only the one at its point, once each unit of a lot is on its own door', async () => {
            const loc = metersFrom(FAKE_LOC, -5, 0);
            await start({ units: [fakeUnit({ id: 'a', loc: BESIDE }), fakeUnit({ id: 'b', loc, civic: '12A' })] }, [
                door,
                { id: 'n2', loc, tags: { 'addr:housenumber': '12A' } }
            ]);
            const idsOf = (id: Node['id']) => placesOfDoor(map.context, map.context.entity(id))
                .flatMap(({ units }) => units.map((unit) => unit.id));
            expect(idsOf('n1')).toEqual(['a']);
            expect(idsOf('n2')).toEqual(['b']);
        });
    });

    it('isMovable: not on a building', async () => {
        await start({}, [door, { id: 'n2', loc: FAKE_LOC, tags: { entrance: 'yes' } }]);
        const { context } = map;
        context.history().merge([new osmWay({ id: 'w1', nodes: ['n2', 'n2'], tags: { building: 'yes' } })]);
        expect(isMovable(context, context.entity('n1'))).toBe(true);
        expect(isMovable(context, context.entity('n2'))).toBe(false);
    });
});
