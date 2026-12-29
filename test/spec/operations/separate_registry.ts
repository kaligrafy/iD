import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorFollowDoors } from '../../../modules/behavior/follow_doors';
import { modeSelect } from '../../../modules/modes';
import type { NodeId } from '../../../modules/osm';
import { operationSeparateRegistry } from '../../../modules/operations';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('operations/separate_registry', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    beforeEach(async () => {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', aligned: true })],
            rqaPoints: [fakeRqaPoint()]
        });
        behaviorAddressPoints(map.context)();
        behaviorFollowDoors(map.context)();
        map.addNode(metersFrom(FAKE_LOC, 5, 0), { 'addr:housenumber': '12' }, 'n1');
        map.addNode(metersFrom(FAKE_LOC, -5, 0), { amenity: 'bench' }, 'n2');
    });

    afterEach(() => { map.remove(); });

    const operation = (...ids: NodeId[]) => operationSeparateRegistry(map.context, ids);

    it.each<{ description: string; ids: NodeId[]; expected: boolean }>([
        { description: 'a door with units', ids: ['n1'], expected: true },
        { description: 'another node', ids: ['n2'], expected: false },
        { description: 'several nodes', ids: ['n1', 'n2'], expected: false }
    ])('is available: $expected for $description', ({ ids, expected }) => {
        expect(operation(...ids).available()).toBe(expected);
    });

    it('is not available when the layer is hidden', () => {
        map.context.layers().layer('address-validation').enabled(false);
        expect(operation('n1').available()).toBe(false);
    });

    it('is in the menu of a selected door', () => {
        map.context.enter(modeSelect(map.context, ['n1']) as any);
        const { title, tooltip } = (map.context.mode() as any).operations()
            .find(({ id }: { id: string }) => id === 'separate_registry');
        const [heading, text] = [title, tooltip()].map((render) => map.container.append('p').call(render).text());
        expect(heading).toBe('Separate from the registry');
        expect(text).toBe('Move this node and its property registry point one without the other.');
    });

    it('separates the units without moving anything, as one step', () => {
        const before = [map.positions(), map.rqaPositions(), map.nodeLoc('n1')];
        operation('n1')();
        expect([map.positions(), map.rqaPositions(), map.nodeLoc('n1')]).toEqual(before);
        expect(map.separatedIds()).toEqual(['a', 'b']);
        expect(map.service.pendingCount()).toBe(2);
        expect(map.context.history().undoAnnotation()).toBe('Separate a property registry point from OSM');
        expect(map.context.history().hasChanges()).toBe(false);
        expect(operation('n1').available()).toBe(false);

        map.context.undo();
        expect(map.separatedIds()).toEqual([]);
        expect(map.service.pendingCount()).toBe(0);
        expect(operation('n1').available()).toBe(true);
    });

    it('lets the door move alone', () => {
        operation('n1')();
        const { a } = map.positions();
        const loc = map.nodeLoc('n1');
        map.mouse('mousedown', loc, { on: map.nodeTarget('n1'), buttons: 1 });
        map.mouse('mousemove', loc, { buttons: 1, offset: [5, 5] });
        map.mouse('mousemove', loc, { buttons: 1, offset: [30, 30] });
        map.mouse('mouseup', loc, { offset: [30, 30] });
        expect(map.nodeLoc('n1')).not.toEqual(loc);
        expect(map.positions().a).toEqual(a);
    });
});
