import { behaviorAddressPoints, performMoves } from '../../../modules/behavior/address_points';
import type { Vec2 } from '../../../modules/geo/vector';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('modes/drag_unit_point', () => {
    /** Place of units to the east of the center, which has one */
    const EAST = metersFrom(FAKE_LOC, 40, 0);
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' }), ...['b', 'c', 'd'].map((id) => fakeUnit({ id, loc: EAST, aligned: false }))],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, 0) })]
        });
        behaviorAddressPoints(map.context)();
    });

    afterEach(() => { map.remove(); });

    /** Drag the units of a place by these distances in pixels, `whileDragging` before the button is released */
    function drag(id: string, loc: Vec2, offsets: Vec2[], { shiftKey = false, whileDragging = () => {} } = {}) {
        const on = map.target(id);
        map.mouse('mousedown', loc, { on, buttons: 1, shiftKey });
        for (const offset of offsets) map.mouse('mousemove', loc, { buttons: 1, shiftKey, offset });
        whileDragging();
        map.mouse('mouseup', loc, { on, shiftKey, offset: offsets.at(-1) });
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
