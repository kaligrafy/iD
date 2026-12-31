import { behaviorPreciseCursor } from '../../../modules/behavior/precise_cursor';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeAddPoint } from '../../../modules/modes/add_point';
import { modeSelect } from '../../../modules/modes/select';
import { modeSelectError } from '../../../modules/modes/select_error';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/precise_cursor', () => {
    /** Lots with a unit to align, an aligned one and none, then a place without lot */
    const EAST = metersFrom(FAKE_LOC, 40, 0);
    const NORTH = metersFrom(FAKE_LOC, 0, 40);
    const OUTSIDE = metersFrom(FAKE_LOC, -40, 0);
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [FAKE_LOC, EAST, NORTH].map((loc, i) => fakeLot({ number: `${i}`, loc })),
            units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: EAST, aligned: true, civic: '14' })]
        });
        behaviorPreciseCursor(map.context)();
    });

    afterEach(() => { map.remove(); });

    const isPrecise = () => map.container.classed('precise-cursor');
    const areTextsHidden = () => map.container.classed('hiding-texts');
    const press = (type: 'keydown' | 'keyup') => {
        window.dispatchEvent(new KeyboardEvent(type, { key: 'Shift', shiftKey: type === 'keydown' }));
    };
    const moveTo = (loc: Vec2, shiftKey = false) => map.mouse('mousemove', loc, { shiftKey });

    it('is there as soon as Shift is down in a lot with units, until it is released', () => {
        moveTo(FAKE_LOC);
        expect(isPrecise()).toBe(false);
        press('keydown');
        expect(isPrecise()).toBe(true);
        press('keyup');
        expect(isPrecise()).toBe(false);
        expect(map.socket.requests).toEqual([]);
    });

    it.each([
        { description: 'the next lot with units', loc: EAST, expected: true },
        { description: 'a lot without units', loc: NORTH, expected: false },
        { description: 'a place without lot', loc: OUTSIDE, expected: false }
    ])('follows the mouse while Shift is down: $description', ({ loc, expected }) => {
        moveTo(FAKE_LOC, true);
        expect(isPrecise()).toBe(true);
        moveTo(loc, true);
        expect(isPrecise()).toBe(expected);
    });

    it.each([
        { description: 'the window is left, the release of Shift being unknown', leave: () => window.dispatchEvent(new Event('blur')) },
        { description: 'the mouse leaves the map', leave: () => map.container.select('.main-map').node().dispatchEvent(new MouseEvent('mouseleave')) },
        { description: 'something is drawn', leave: () => map.context.enter(modeAddPoint(map.context, {}) as any) }
    ])('is not there once $description', ({ leave }) => {
        moveTo(FAKE_LOC, true);
        expect(isPrecise()).toBe(true);
        leave();
        expect(isPrecise()).toBe(false);
    });

    it('is not there with OSM elements selected: Shift+click then adds to the selection of iD', () => {
        map.addNode(NORTH, { amenity: 'bench' }, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
        moveTo(FAKE_LOC, true);
        expect(isPrecise()).toBe(false);
    });

    it('is there with only the OSM address of units selected, which Shift+click then places', () => {
        map.addNode(metersFrom(FAKE_LOC, 5, 5), { 'addr:housenumber': '12' }, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
        moveTo(FAKE_LOC);
        expect(isPrecise()).toBe(false);
        moveTo(FAKE_LOC, true);
        expect(isPrecise()).toBe(true);
    });

    it.each([
        { description: 'aligned units', select: () => modeSelectError(map.context, 'b', 'addressValidation') },
        { description: 'the OSM address of aligned units', select: () => modeSelect(map.context, ['n1']) },
        { description: 'units to align', select: () => modeSelectError(map.context, 'a', 'addressValidation'), loc: FAKE_LOC }
    ])('is not there when $description are only selected', ({ select, loc = EAST }) => {
        map.addNode(EAST, { 'addr:housenumber': '14' }, 'n1');
        map.redraw();
        map.context.enter(select() as any);
        moveTo(loc);
        expect(isPrecise()).toBe(false);
        moveTo(loc, true);
        expect(isPrecise()).toBe(true);
    });

    it('is not there in another lot than the one of the selected units: Shift+click then adds to the selection', () => {
        map.context.enter(modeSelectError(map.context, 'a', 'addressValidation') as any);
        moveTo(EAST, true);
        expect(isPrecise()).toBe(false);
    });

    it.each([
        { description: 'a lot with units', loc: FAKE_LOC },
        { description: 'a lot without units', loc: NORTH },
        { description: 'a place without lot', loc: OUTSIDE }
    ])('hides the texts of the map while Shift is down over $description', ({ loc }) => {
        moveTo(loc);
        expect(areTextsHidden()).toBe(false);
        press('keydown');
        expect(areTextsHidden()).toBe(true);
        press('keyup');
        expect(areTextsHidden()).toBe(false);
    });

    it('keeps the texts of the map when Shift is pressed with the mouse elsewhere, e.g. to write in a field', () => {
        moveTo(FAKE_LOC);
        map.container.select('.main-map').node().dispatchEvent(new MouseEvent('mouseleave'));
        press('keydown');
        expect(areTextsHidden()).toBe(false);
    });
});
