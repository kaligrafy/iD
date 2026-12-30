import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorFollowDoors } from '../../../modules/behavior/follow_doors';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeBrowse, modeMove } from '../../../modules/modes';
import { placeDoor } from '../../../modules/behavior/registry_links';
import { isSamePoint } from '../../../modules/core/registry_doors';
import { osmWay, type NodeId } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/follow_doors', () => {
    /** Door of the unit by the lot and the civic number, and a bench out of the lot */
    const DOOR = metersFrom(FAKE_LOC, 5, 0);
    const BENCH = metersFrom(FAKE_LOC, -15, 0);
    const TO: Vec2 = [-40, 30];
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' })],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 0, 5) })]
        });
        behaviorAddressPoints(map.context)();
        behaviorFollowDoors(map.context)();
        map.addNode(DOOR, { 'addr:housenumber': '12' }, 'n1');
        map.addNode(BENCH, { amenity: 'bench' }, 'n2');
    });

    afterEach(() => { map.remove(); });

    /** Location at this distance in pixels */
    const at = (loc: Vec2, [x, y]: Vec2) => {
        const { projection } = map.context;
        const [left, top] = projection(loc);
        return projection.invert([left + x, top + y]).map((degrees: number) => expect.closeTo(degrees, 6));
    };

    /** Where the unit, its RQA point and its door are */
    const locations = () => [map.positions().a.loc, map.rqaPositions()['rqa-1'], map.nodeLoc('n1')];

    /** Drag an OSM node by these distances in pixels, `whileDragging` before the button is released */
    function drag(id: 'n1' | 'n2', offsets: Vec2[], { altKey = false, whileDragging = () => {} } = {}) {
        const loc = map.nodeLoc(id);
        const on = map.nodeTarget(id);
        map.mouse('mousedown', loc, { on, buttons: 1 });
        for (const offset of offsets) map.mouse('mousemove', loc, { buttons: 1, altKey, offset });
        whileDragging();
        map.mouse('mouseup', loc, { offset: offsets.at(-1), altKey });
    }

    it('places the unit and its RQA point where their door is dragged, as one step', () => {
        const before = locations();
        const [middle, after] = [[-10, 0] as Vec2, TO].map((offset) => at(DOOR, offset));
        drag('n1', [[-5, 0], [-10, 0]], {
            whileDragging: () => {
                expect(map.context.mode()!.id).toBe('drag-node');
                expect(locations()).toEqual([middle, middle, middle]);
                map.mouse('mousemove', DOOR, { buttons: 1, offset: TO });
                expect(locations()).toEqual([after, after, after]);
                map.mouse('mousemove', DOOR, { buttons: 1, offset: [-10, 0] });
            }
        });
        expect(locations()).toEqual([middle, middle, middle]);
        expect(map.positions().a.aligned).toBe(true);
        expect(map.separatedIds()).toEqual([]);
        expect(map.service.pendingCount()).toBe(2);
        map.context.undo();
        expect(locations()).toEqual(before);
        expect(map.context.history().undoAnnotation()).toBeUndefined();
        map.context.redo();
        expect(locations()).toEqual([middle, middle, middle]);
    });

    it('places them the same way with Alt, still linked', () => {
        const after = at(DOOR, TO);
        drag('n1', [[-5, 0], TO], {
            altKey: true,
            whileDragging: () => { expect(locations()).toEqual([after, after, after]); }
        });
        expect(locations()).toEqual([after, after, after]);
        expect(map.separatedIds()).toEqual([]);
    });

    it.each([
        { description: 'on the same node as the other address when it is snapped on it', altKey: false, expected: { n1: '12;14' }, isThere: true },
        { description: 'on its own node beside with Alt', altKey: true, expected: { n1: '12', n3: '14' }, isThere: false }
    ])('places them $description', ({ altKey, expected, isThere }) => {
        const { units } = map.service.getError('a')!;
        map.service.replay(map.service.movesTo({ units, rqaPoints: [] }, DOOR), 'to');
        const other = map.addNode(metersFrom(DOOR, -3, 0), { 'addr:housenumber': '14' }, 'n3');
        const [from, to] = [DOOR, other.loc].map((loc): Vec2 => map.context.projection(loc));
        const offset: Vec2 = [to[0] - from[0] + 1, to[1] - from[1]];
        const loc = DOOR;
        map.mouse('mousedown', loc, { on: map.nodeTarget('n1'), buttons: 1 });
        for (const x of [-5, offset[0]]) map.mouse('mousemove', loc, { on: map.nodeTarget('n3'), buttons: 1, altKey, offset: [x, offset[1]] });
        map.mouse('mouseup', loc, { on: map.nodeTarget('n3'), offset, altKey });
        const nodes = ['n1', 'n3'].flatMap((id) => map.context.hasEntity(id as NodeId) ?? []);
        expect(Object.fromEntries(nodes.map(({ id, tags }) => [id, tags['addr:housenumber']]))).toEqual(expected);
        expect(isSamePoint(map.positions().a.loc, other.loc)).toBe(isThere);
        expect(placeDoor(map.context, map.service.getError('a')!.units)?.id).toBe('n1');
    });

    it.each([
        { description: 'the drag is undone', leave: () => { map.context.undo(); } },
        { description: 'another mode is entered with the door back', leave: () => { map.context.pop(); map.context.enter(iD.modeBrowse(map.context) as any); } }
    ])('puts them back when $description', ({ leave }) => {
        const before = locations();
        drag('n1', [[-5, 0], TO], {
            whileDragging: () => {
                expect(locations()).not.toEqual(before);
                leave();
            }
        });
        expect(locations()).toEqual(before);
        expect(map.service.pendingCount()).toBe(0);
    });

    it.each([
        { description: 'another node', id: 'n2' as const, tags: undefined },
        { description: 'a shop with their address', id: 'n1' as const, tags: { 'addr:housenumber': '12', shop: 'bakery' } }
    ])('leaves them when $description is dragged', ({ id, tags }) => {
        if (tags) map.context.replace((graph) => graph.replace(graph.entity(id).update({ tags })));
        const [unit, rqaPoint] = locations();
        const from = map.nodeLoc(id);
        drag(id, [[-5, 0], TO]);
        expect(locations().slice(0, 2)).toEqual([unit, rqaPoint]);
        expect(map.nodeLoc(id)).toEqual(at(from, TO));
        expect(map.service.pendingCount()).toBe(0);
    });

    it('puts them back when another mode is entered before the button is released', () => {
        const [unit, rqaPoint, door] = locations();
        drag('n1', [[-5, 0], TO], {
            whileDragging: () => {
                map.context.enter(modeBrowse(map.context) as any);
                expect(locations().slice(0, 2)).toEqual([unit, rqaPoint]);
                map.mouse('mousemove', DOOR, { buttons: 1, offset: TO });
            }
        });
        expect(locations()).toEqual([unit, rqaPoint, at(DOOR, TO)]);
        expect(map.service.pendingCount()).toBe(0);
        map.context.undo();
        expect(locations()).toEqual([unit, rqaPoint, door]);
    });

    describe('of a building', () => {
        /** Square building of 6 m to the west of its entrance, where the unit is */
        beforeEach(() => {
            const { context, service } = map;
            const corners = [[-6, 0], [-6, -6], [0, -6]].map(([x, y]) => metersFrom(DOOR, x, y));
            corners.forEach((loc, i) => map.addNode(loc, {}, `n${i + 11}`));
            context.history().merge([
                new osmWay({ id: 'w1', nodes: ['n1', 'n11', 'n12', 'n13', 'n1'], tags: { building: 'yes' } })
            ]);
            service.replay(service.movesTo({ units: service.getError('a')!.units, rqaPoints: [] }, DOOR), 'to');
        });

        it('follows its entrance', () => {
            drag('n1', [[5, 0], [15, -10]]);
            expect(map.positions().a.loc).toEqual(at(DOOR, [15, -10]));
        });

        it('goes back with an entrance which cannot be there', () => {
            // 9 m to the west and 3 m to the south: its side to the south-east corner crosses the west side
            const { projection } = map.context;
            const [from, to] = [DOOR, metersFrom(DOOR, -9, -3)].map((loc) => projection(loc));
            const across: Vec2 = [to[0] - from[0], to[1] - from[1]];
            drag('n1', [[-5, 0], across], {
                whileDragging: () => { expect(map.positions().a.loc).toEqual(at(DOOR, across)); }
            });
            expect(map.positions().a.loc).toEqual(DOOR.map((degrees) => expect.closeTo(degrees, 7)));
            map.context.undo();
            expect(map.positions().a.loc).toEqual(DOOR.map((degrees) => expect.closeTo(degrees, 7)));
        });
    });

    describe('with the mode moving elements', () => {
        function startMove() {
            map.mouse('mousemove', DOOR);
            map.context.enter(modeMove(map.context, ['n1', 'n2'], undefined) as any);
            map.mouse('mousemove', DOOR, { offset: [-5, 0] });
            // Twice: iD moves the elements to where the mouse was at the previous event
            map.mouse('mousemove', DOOR, { offset: TO });
            map.mouse('mousemove', DOOR, { offset: TO });
        }

        it('places them with their door', () => {
            const before = locations();
            startMove();
            map.click(DOOR, { offset: TO });
            expect(map.context.mode()!.id).toBe('select');
            const after = at(DOOR, TO);
            expect(locations()).toEqual([after, after, after]);
            map.context.undo();
            expect(locations()).toEqual(before);
        });

        it('puts them back with it when the move is cancelled', () => {
            const before = locations();
            startMove();
            expect(locations()).not.toEqual(before);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(map.context.mode()!.id).toBe('select');
            expect(locations()).toEqual(before);
            expect(map.service.pendingCount()).toBe(0);
        });

        it('puts them back when another mode is entered before the end of the move', () => {
            const before = locations();
            startMove();
            map.context.enter(modeBrowse(map.context) as any);
            expect(locations()).toEqual([before[0], before[1], at(DOOR, TO)]);
            map.addNode(FAKE_LOC, { amenity: 'bench' }, 'n3');
            map.context.undo();
            expect(locations()).toEqual(before);
        });

        it('keeps the moves of the step before when it is cancelled without moving', () => {
            const before = locations();
            drag('n1', [[-5, 0], TO]);
            const after = locations();
            map.context.enter(modeMove(map.context, ['n1'], undefined) as any);
            document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            expect(locations()).toEqual(after);
            map.context.undo();
            expect(locations()).toEqual(before);
        });
    });

    it('leaves them when the layer is hidden', () => {
        map.context.layers().layer('address-validation').enabled(false);
        const [unit] = locations();
        drag('n1', [[-5, 0], TO]);
        expect(map.positions().a.loc).toEqual(unit);
    });
});
