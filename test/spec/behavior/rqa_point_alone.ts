import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorFollowDoors } from '../../../modules/behavior/follow_doors';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import type { RegistryTile, RqaPoint } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import type { NodeId, osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior of an RQA point which no unit follows', () => {
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval' };
    const TO: Vec2 = [40, 30];
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start({ point = {}, ...content }: Partial<RegistryTile> & { point?: Parameters<typeof fakeRqaPoint>[0] } = {}) {
        map = await addressMap({ lots: [fakeLot()], rqaPoints: [fakeRqaPoint({ osmTags: TAGS, ...point })], ...content });
        behaviorAddressPoints(map.context)();
        behaviorFollowDoors(map.context)();
    }

    afterEach(() => { map.remove(); });

    const at = (loc: Vec2, [x, y]: Vec2): Vec2 => {
        const { projection } = map.context;
        const [left, top] = projection(loc);
        return projection.invert([left + x, top + y]);
    };
    const closeTo = (loc: Vec2) => loc.map((degrees) => expect.closeTo(degrees, 6));
    const rqaLoc = () => map.rqaPositions()['rqa-1'];

    function drag(on: Element, loc: Vec2, to: Vec2, over?: Element) {
        map.mouse('mousedown', loc, { on, buttons: 1 });
        for (const offset of [[10, 0] as Vec2, to]) map.mouse('mousemove', loc, { on: over, buttons: 1, offset });
        map.mouse('mouseup', loc, { on: over ?? on, offset: to });
    }

    /** Drag the RQA point by these pixels, over the map or this element */
    const dragPoint = (to = TO, over?: Element) => drag(map.rqaTarget('rqa-1'), rqaLoc(), to, over);

    const created = () => map.context.history().changes().created as osmNode[];

    it('is selected by a click, with its address and its lot in the panel', async () => {
        await start();
        map.click(FAKE_LOC, { on: map.rqaTarget('rqa-1') });
        expect(map.context.selectedErrorID()).toBe('rqa-1');
        expect(map.context.mode()!.id).toBe('select-error');
        expect(map.container.selectAll('.registry-selected').size()).toBe(1);
    });

    it('is dragged with its address added to OSM there, as one step', async () => {
        await start();
        dragPoint();
        const [node, ...others] = created();
        expect(others).toEqual([]);
        expect(node.tags).toEqual(TAGS);
        expect(node.loc).toEqual(closeTo(at(FAKE_LOC, TO)));
        expect(rqaLoc()).toEqual(node.loc);
        expect(map.context.selectedIDs()).toEqual([node.id]);
        expect(map.message()).toBe('');

        map.context.undo();
        expect(created()).toEqual([]);
        expect(rqaLoc()).toEqual(FAKE_LOC);
        expect(map.context.history().undoAnnotation()).toBeUndefined();
        map.context.redo();
        expect(created().map(({ id }) => id)).toEqual([node.id]);
        expect(rqaLoc()).toEqual(node.loc);
    });

    it('is saved without unit', async () => {
        await start();
        dragPoint();
        const [lon, lat] = rqaLoc();
        await map.service.save();
        expect(map.socket.requests.at(-1)).toEqual({
            event: 'propertyRegistry.savePoints',
            arg: { points: [], rqaPoints: [{ ids: ['rqa-1'], moved: { lon, lat, link: { unitId: null, lot: '1', osmNodeId: null } } }] }
        });
        expect(map.service.pendingCount()).toBe(0);
    });

    it('follows its OSM address once it is on it', async () => {
        await start();
        dragPoint();
        const [{ id, loc }] = created();
        drag(map.nodeTarget(id), loc, [-30, 5]);
        expect(map.nodeLoc(id)).toEqual(closeTo(at(loc, [-30, 5])));
        expect(rqaLoc()).toEqual(closeTo(map.nodeLoc(id)));
        map.context.undo();
        expect([map.nodeLoc(id), rqaLoc()]).toEqual([loc, loc]);
    });

    it.each<{ description: string; point?: Partial<RqaPoint>; doorTags?: Tags; expected: Tags; message: string }>([
        { description: 'adds its address to an entrance', doorTags: { entrance: 'main' }, expected: { entrance: 'main', ...TAGS }, message: '' },
        {
            description: 'completes a door with its number only',
            doorTags: { 'addr:housenumber': '12' },
            expected: TAGS,
            message: ''
        },
        {
            description: 'keeps the other address of a door',
            doorTags: { 'addr:housenumber': '14', 'addr:street': 'Rue A' },
            expected: { 'addr:housenumber': '14', 'addr:street': 'Rue A' },
            message: '12 Rue A is not added to OSM: this door already has another address.'
        },
        {
            description: 'keeps the same number on another street',
            doorTags: { 'addr:housenumber': '12', 'addr:street': 'Rue B' },
            expected: { 'addr:housenumber': '12', 'addr:street': 'Rue B' },
            message: '12 Rue A is not added to OSM: this door already has another address.'
        },
        {
            description: 'adds nothing when its tags are not all known',
            point: { osmTags: null },
            doorTags: { entrance: 'main' },
            expected: { entrance: 'main' },
            message: '12 Rue A is not added to OSM: its street is not combined, or its postal code or its city is to choose in address_integrator.'
        }
    ])('put on a door, $description', async ({ point, doorTags = {}, expected, message }) => {
        await start({ point });
        const door = at(FAKE_LOC, TO);
        map.addNode(door, doorTags, 'n1');
        dragPoint([TO[0] + 3, TO[1]], map.nodeTarget('n1'));
        expect(rqaLoc()).toEqual(closeTo(door));
        expect(map.context.entity('n1').tags).toEqual(expected);
        expect(created()).toEqual([]);
        expect(map.message()).toBe(message);
    });

    it('moves without adding an address that OSM has elsewhere', async () => {
        await start();
        map.addNode(metersFrom(FAKE_LOC, -8, -8), { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1');
        dragPoint();
        expect(rqaLoc()).toEqual(closeTo(at(FAKE_LOC, TO)));
        expect(created()).toEqual([]);
        expect(map.message()).toBe('');
        expect(map.context.selectedErrorID()).toBe('rqa-1');
    });

    it('moves alone among the RQA points of its lot', async () => {
        const other = fakeRqaPoint({ ids: ['rqa-2'], loc: metersFrom(FAKE_LOC, -6, 0), civic: '14', address: fakeAddress('14 Rue A') });
        await start({ rqaPoints: [fakeRqaPoint({ osmTags: TAGS }), other] });
        const before = map.rqaPositions()['rqa-2'];
        dragPoint();
        expect(rqaLoc()).toEqual(closeTo(at(FAKE_LOC, TO)));
        expect(map.rqaPositions()['rqa-2']).toEqual(before);
    });

    describe('once its unit is in the registry', () => {
        const PLACED = metersFrom(FAKE_LOC, 6, 0);
        const link = { unitId: null, lot: '9', osmNodeId: null };

        beforeEach(async () => {
            await start({ point: { loc: PLACED, link }, units: [fakeUnit({ id: 'a' })] });
        });

        it('follows it, linked to it and to its lot', () => {
            const { units } = map.service.getError('a')!;
            const place = linkedPlace(map.context, units);
            expect(place.rqaPoints.map(({ id }) => id)).toEqual(['rqa-1']);
            const [move] = map.service.movesTo(place, metersFrom(FAKE_LOC, 0, 5)).rqaPoints;
            expect(move.to.link).toEqual({ unitId: 'a', lot: '1', osmNodeId: null });
        });

        it('is no longer placed by itself', () => {
            expect(map.service.isAlone(map.service.getError('rqa-1')!.rqaPoint!)).toBe(false);
        });

        it('has its unit going to the OSM address where it was placed', () => {
            map.addNode(PLACED, TAGS, 'n1' as NodeId);
            const { units, door } = linkedPlace(map.context, map.service.getError('a')!.units);
            expect([units.length, door?.id]).toEqual([1, 'n1']);
        });
    });
});
