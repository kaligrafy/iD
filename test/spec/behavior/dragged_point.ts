import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorDraggedPoint } from '../../../modules/behavior/dragged_point';
import { behaviorFollowDoors } from '../../../modules/behavior/follow_doors';
import type { Vec2 } from '../../../modules/geo/vector';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/dragged_point', () => {
    /** Unit with its door, its neighbour without door, OSM address without unit and bench */
    const NEIGHBOUR = metersFrom(FAKE_LOC, 40, 0);
    const ADDRESS = metersFrom(FAKE_LOC, -40, 0);
    const BENCH = metersFrom(FAKE_LOC, 0, 15);
    const BY: Vec2 = [30, 20];
    /** Where the mouse takes a point, off its center */
    const GRAB: Vec2 = [6, -4];
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [fakeLot(), fakeLot({ number: '2', loc: NEIGHBOUR })],
            units: [fakeUnit({ id: 'a', aligned: true }), fakeUnit({ id: 'b', loc: NEIGHBOUR, aligned: true, civic: '14' })],
            rqaPoints: [fakeRqaPoint()]
        });
        for (const behavior of [behaviorAddressPoints, behaviorFollowDoors, behaviorDraggedPoint]) behavior(map.context)();
        map.addNode(FAKE_LOC, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1');
        map.addNode(ADDRESS, { 'addr:housenumber': '10', 'addr:street': 'Rue A' }, 'n2');
        map.addNode(BENCH, { amenity: 'bench' }, 'n3');
        map.redraw();
    });

    afterEach(() => { map.remove(); });

    /** What is drawn on the map */
    function drawn() {
        const count = (selector: string) => map.container.selectAll(`.address-validation ${selector}`).size();
        const ringsOf = (selector: string): number => map.container.selectAll(`.address-validation ${selector}`).nodes()
            .reduce((total: number, path: Element) => total + path.getAttribute('d')!.split('M').length - 1, 0);
        return {
            isPrecise: map.container.classed('dragging-point'),
            isDoor: map.container.classed('dragging-door'),
            dots: count('.dragged-point'),
            rings: ringsOf('.registry-aligned'),
            addresses: count('.osm-address'),
            lots: count('.registry-lots'),
            texts: count('text')
        };
    }

    const AT_REST = { isPrecise: false, isDoor: false, dots: 0, rings: 2, addresses: 2, lots: 1, texts: 5 };

    it.each([
        { description: 'a door with its units', on: () => map.nodeTarget('n1'), loc: FAKE_LOC, expected: { rings: 1, addresses: 1 } },
        { description: 'units with their door', on: () => map.target('a'), loc: FAKE_LOC, expected: { rings: 1, addresses: 1 } },
        { description: 'units without door', on: () => map.target('b'), loc: NEIGHBOUR, expected: { rings: 1, addresses: 2 } },
        { description: 'an OSM address without units', on: () => map.nodeTarget('n2'), loc: ADDRESS, expected: { rings: 2, addresses: 1 } }
    ])('leaves only a dot where $description is dragged, under the mouse, and nothing written', ({ on, loc, expected }) => {
        expect(drawn()).toEqual(AT_REST);
        map.mouse('mousedown', loc, { on: on(), buttons: 1, offset: GRAB });
        for (const offset of [[5, 0], BY] as Vec2[]) map.mouse('mousemove', loc, { buttons: 1, offset });
        expect(drawn()).toEqual({ isPrecise: true, isDoor: true, dots: 1, lots: 1, texts: 0, ...expected });
        const [x, y] = map.context.projection(loc);
        const [, dotX, dotY] = /translate\((.*),(.*)\)/.exec(map.container.select('.dragged-point').attr('transform'))!;
        expect([dotX, dotY].map(Number)).toEqual([expect.closeTo(x + BY[0], 1), expect.closeTo(y + BY[1], 1)]);
        map.mouse('mouseup', loc, { offset: BY });
        expect(drawn()).toMatchObject({ isPrecise: false, isDoor: false, dots: 0, rings: 2, addresses: 2 });
    });

    it.each([
        { description: 'another OSM node', prepare: () => {}, id: 'n3' as const, loc: BENCH },
        { description: 'a door without the layer of the points', prepare: () => { map.context.layers().layer('address-validation').enabled(false); }, id: 'n1' as const, loc: FAKE_LOC }
    ])('only gives the precise cursor to $description, under the mouse, what is drawn being kept', ({ prepare, id, loc }) => {
        prepare();
        const before = drawn();
        expect(before.isPrecise).toBe(false);
        const [x, y] = map.context.projection(loc);
        map.mouse('mousedown', loc, { on: map.nodeTarget(id), buttons: 1, offset: GRAB });
        for (const offset of [[5, 0], BY] as Vec2[]) map.mouse('mousemove', loc, { buttons: 1, offset });
        expect(map.context.mode()!.id).toBe('drag-node');
        expect(drawn()).toEqual({ ...before, isPrecise: true });
        expect(map.context.projection(map.nodeLoc(id))).toEqual([
            expect.closeTo(x + BY[0], 1), expect.closeTo(y + BY[1], 1)
        ]);
        map.mouse('mouseup', loc, { offset: BY });
        expect(drawn().isPrecise).toBe(false);
    });

    it('does not bring a door under the mouse with the small movement of a click', () => {
        const [x, y] = map.context.projection(ADDRESS);
        map.mouse('mousedown', ADDRESS, { on: map.nodeTarget('n2'), buttons: 1, offset: GRAB });
        for (const by of [1, 3]) map.mouse('mousemove', ADDRESS, { buttons: 1, offset: [GRAB[0] + by, GRAB[1]] });
        map.mouse('mouseup', ADDRESS, { offset: [GRAB[0] + 3, GRAB[1]] });
        expect(map.context.projection(map.nodeLoc('n2'))).toEqual([expect.closeTo(x + 3, 1), expect.closeTo(y, 1)]);
    });
});
