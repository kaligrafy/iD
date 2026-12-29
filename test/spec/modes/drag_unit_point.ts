import { behaviorAddressPoints, performMoves } from '../../../modules/behavior/address_points';
import { behaviorFollowDoors } from '../../../modules/behavior/follow_doors';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmWay } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('modes/drag_unit_point', () => {
    /** Place of units to the east of the center, which has one */
    const EAST = metersFrom(FAKE_LOC, 40, 0);
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' }), ...['b', 'c', 'd'].map((id) => fakeUnit({ id, loc: EAST, aligned: false }))],
            // Drawn, as the texts of the unit do not name its address
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, 0), address: fakeAddress('12 Rue B') })]
        });
        behaviorAddressPoints(map.context)();
    });

    afterEach(() => { map.remove(); });

    /** Drag the units of a place by these distances in pixels, `whileDragging` before the button is released
     * @param options.on What is dragged, the units by default
     * @param options.over What is under the mouse then, the map by default */
    function drag(
        id: string,
        loc: Vec2,
        offsets: Vec2[],
        { shiftKey = false, altKey = false, on = map.target(id), over, whileDragging = () => {} }: {
            shiftKey?: boolean;
            altKey?: boolean;
            on?: Element;
            over?: Element;
            whileDragging?: () => void;
        } = {}
    ) {
        map.mouse('mousedown', loc, { on, buttons: 1, shiftKey });
        for (const offset of offsets) map.mouse('mousemove', loc, { on: over, buttons: 1, shiftKey, altKey, offset });
        whileDragging();
        map.mouse('mouseup', loc, { on: over ?? on, shiftKey, altKey, offset: offsets.at(-1) });
    }

    /** Number of rings around the selected unit */
    const selectedRings = () => map.container.selectAll('.registry-selected').size();

    /** Location at this distance in pixels */
    const at = (loc: Vec2, [x, y]: Vec2) => {
        const { projection } = map.context;
        const [left, top] = projection(loc);
        return projection.invert([left + x, top + y])
            .map((degrees: number) => expect.closeTo(degrees, 6));
    };

    it('moves all the units of a place with the mouse, as one step to undo', () => {
        const before = map.positions();
        const moved = (offset: Vec2) => {
            const position = { loc: at(EAST, offset), aligned: true };
            return { ...before, b: position, c: position, d: position };
        };
        drag('b', EAST, [[5, 0], [20, 10], [40, 30]], {
            whileDragging: () => { expect(map.positions()).toEqual(moved([40, 30])); }
        });
        expect(map.positions()).toEqual(moved([40, 30]));
        expect(map.context.mode()!.id).toBe('select-error');
        expect(map.context.selectedErrorID()).toBe('b');
        expect(selectedRings()).toBe(1);
        expect(map.service.pendingCount()).toBe(3);
        expect(map.socket.requests.map(({ event }) => event)).not.toContain('propertyRegistry.savePoints');
        map.context.undo();
        expect(map.positions()).toEqual(before);
        expect(map.context.history().undoAnnotation()).toBeUndefined();
    });

    it('moves the RQA point with its unit, and puts it back with it', () => {
        const before = map.rqaPositions();
        drag('a', FAKE_LOC, [[10, 0], [40, 30]], {
            whileDragging: () => { expect(map.rqaPositions()).toEqual({ 'rqa-1': at(FAKE_LOC, [40, 30]) }); }
        });
        expect(map.rqaPositions()).toEqual({ 'rqa-1': at(FAKE_LOC, [40, 30]) });
        map.context.undo();
        expect(map.rqaPositions()).toEqual(before);
    });

    it('moves the unit with its RQA point', () => {
        const RQA_LOC = map.rqaPositions()['rqa-1'];
        const after = at(RQA_LOC, [40, 30]);
        drag('a', RQA_LOC, [[10, 0], [40, 30]], { on: map.rqaTarget('a') });
        expect([map.positions().a.loc, map.rqaPositions()['rqa-1']]).toEqual([after, after]);
        expect(map.context.selectedErrorID()).toBe('a');
    });

    it('selects the address added to OSM where the unit is put', async () => {
        map.remove();
        const osmTags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit({ id: 'a' })], rqaPoints: [fakeRqaPoint({ osmTags })] });
        drag('a', FAKE_LOC, [[10, 0], [20, 10]]);
        const [id, ...others] = map.context.selectedIDs();
        expect(others).toEqual([]);
        expect(map.context.entity(id).tags).toEqual(osmTags);
        expect(map.context.selectedErrorID()).toBeNull();
        expect(map.container.selectAll('.osm-address.selected').size()).toBe(1);
    });

    it.each([
        { description: 'goes to the way under the mouse, as in iD', altKey: false, expected: [30, 0] as Vec2 },
        { description: 'does not go to it with Alt', altKey: true, expected: [30, 4] as Vec2 }
    ])('$description', ({ altKey, expected }) => {
        const { projection } = map.context;
        const [x, y] = projection(FAKE_LOC);
        [[20, 0], [60, 0]].forEach(([dx, dy], i) => map.addNode(projection.invert([x + dx, y + dy]), {}, `n${i + 1}`));
        map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'service' } })]);
        (map.context.map() as any).pan([0, 0]);
        const over = map.context.surface().node()!.querySelector('.layer-touch.lines .target')!;
        drag('a', FAKE_LOC, [[10, 0], [30, 4]], {
            altKey,
            over,
            whileDragging: () => { expect(map.positions().a.loc).toEqual(at(FAKE_LOC, expected)); }
        });
        expect(map.positions().a.loc).toEqual(at(FAKE_LOC, expected));
        expect(map.context.history().hasChanges()).toBe(false);
    });

    describe('of a unit with a door in its lot', () => {
        /** Pixels from the unit to its door and to another place of the lot */
        const TO_DOOR: Vec2 = [25, 0];
        const ELSEWHERE: Vec2 = [-25, 20];
        const door = () => map.nodeLoc('n1');
        /** Where the unit, its RQA point and its door are */
        const locations = () => [map.positions().a.loc, map.rqaPositions()['rqa-1'], door()];
        const putOnBuilding = () => {
            map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n1'], tags: { building: 'yes' } })]);
        };

        beforeEach(() => {
            behaviorFollowDoors(map.context)();
            const { projection } = map.context;
            const [x, y] = projection(FAKE_LOC);
            map.addNode(projection.invert([x + TO_DOOR[0], y + TO_DOOR[1]]), { 'addr:housenumber': '12' }, 'n1');
        });

        it.each([
            { description: 'the unit elsewhere', isRqaPoint: false, to: ELSEWHERE, altKey: false },
            { description: 'the unit near its door', isRqaPoint: false, to: [TO_DOOR[0] + 8, 6] as Vec2, altKey: false },
            { description: 'the unit with Alt', isRqaPoint: false, to: ELSEWHERE, altKey: true },
            { description: 'the RQA point', isRqaPoint: true, to: ELSEWHERE, altKey: false }
        ])('moves the three points together with the mouse when it drags $description', ({ isRqaPoint, to, altKey }) => {
            const before = locations();
            const from = before[isRqaPoint ? 1 : 0] as Vec2;
            const after = at(from, to);
            drag('a', from, [[10, 0], to], {
                on: isRqaPoint ? map.rqaTarget('a') : map.target('a'),
                altKey,
                whileDragging: () => {
                    // The mode of iD: its snapping, its refusals and its step to undo
                    expect(map.context.mode()!.id).toBe('drag-node');
                    expect(locations()).toEqual([after, after, after]);
                }
            });
            expect(locations()).toEqual([after, after, after]);
            expect(map.separatedIds()).toEqual([]);
            map.context.undo();
            expect(locations()).toEqual(before);
            expect(map.context.history().undoAnnotation()).toBeUndefined();
        });

        it('puts the unit on its door when it is on a building, which stays where it is', () => {
            putOnBuilding();
            const before = door();
            drag('a', FAKE_LOC, [[10, 0], ELSEWHERE], {
                whileDragging: () => { expect(map.positions().a.loc).toEqual(at(FAKE_LOC, ELSEWHERE)); }
            });
            const after = at(FAKE_LOC, TO_DOOR);
            expect(locations()).toEqual([after, after, before]);
            expect(map.separatedIds()).toEqual([]);
            expect(map.context.history().hasChanges()).toBe(false);
        });

        it('moves a separated unit alone, linked again once it is on the door', () => {
            const units = map.service.getError('a')!.units;
            performMoves(map.context, map.service.movesTo({ units, rqaPoints: [] }, FAKE_LOC, { separated: true }));
            const before = door();
            drag('a', FAKE_LOC, [[10, 0], ELSEWHERE]);
            expect(door()).toEqual(before);
            expect(map.positions().a.loc).toEqual(at(FAKE_LOC, ELSEWHERE));
            expect(map.separatedIds()).toEqual(['a']);
            const back: Vec2 = [TO_DOOR[0] - ELSEWHERE[0] + 3, TO_DOOR[1] - ELSEWHERE[1]];
            drag('a', map.positions().a.loc as Vec2, [[10, 0], back], { over: map.nodeTarget('n1') });
            expect(map.positions().a.loc).toEqual(door().map((degrees) => expect.closeTo(degrees, 7)));
            expect(map.separatedIds()).toEqual([]);
        });
    });

    it('only selects when the mouse moves as little as for a click', () => {
        const before = map.positions();
        drag('a', FAKE_LOC, [[2, 0], [3, 0]]);
        expect(map.positions()).toEqual(before);
        expect(map.context.selectedErrorID()).toBe('a');
    });

    it.each([
        { description: 'the dragged unit', moved: 'a' },
        { description: 'another unit', moved: 'b' }
    ])('puts the units back when a move of $description is undone or redone meanwhile', ({ moved }) => {
        const before = map.positions();
        const place = metersFrom(FAKE_LOC, 0, 10);
        const { service, context } = map;
        performMoves(context, service.movesTo({ units: [service.getError(moved)!.units[0]], rqaPoints: [] }, place));
        const after = map.positions();
        const dragged = () => map.positions().a.loc as Vec2;

        drag('a', dragged(), [[10, 0], [40, 30]], { whileDragging: () => { context.undo(); } });
        expect(map.positions()).toEqual(before);
        expect(context.mode()!.id).toBe('browse');
        expect(selectedRings()).toBe(0);
        drag('a', dragged(), [[10, 0], [40, 30]], { whileDragging: () => { context.redo(); } });
        expect(map.positions()).toEqual(after);
        context.undo();
        expect(service.pendingCount()).toBe(0);
    });

    it('leaves Shift to the lasso', () => {
        const before = map.positions();
        drag('a', FAKE_LOC, [[10, 0], [40, 30]], { shiftKey: true });
        expect(map.positions()).toEqual(before);
        expect(map.context.mode()!.id).toBe('browse');
    });

    it('puts the units back when another mode is entered before the end', () => {
        const before = map.positions();
        drag('a', FAKE_LOC, [[10, 0], [40, 30]], {
            whileDragging: () => { map.context.enter(iD.modeBrowse(map.context) as any); }
        });
        expect(map.positions()).toEqual(before);
        expect(map.service.pendingCount()).toBe(0);
        expect(map.context.mode()!.id).toBe('browse');
        expect(map.context.selectedErrorID()).toBeNull();
        expect(selectedRings()).toBe(0);
    });
});
