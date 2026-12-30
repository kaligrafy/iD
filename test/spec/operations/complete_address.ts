import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

describe('operations/complete_address', () => {
    const DOOR = metersFrom(FAKE_LOC, 5, 0);
    const ELSEWHERE = metersFrom(FAKE_LOC, 0, 25);
    const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const OTHERS = { 'addr:city': 'Laval', 'addr:postcode': 'H7X 1A1' };
    /** In the lot of another number */
    const BESIDE = metersFrom(FAKE_LOC, 20, 0);
    const WARNING = fakeWarning({ source: 'osm', ids: ['node/1'], loc: BESIDE });
    let map: Awaited<ReturnType<typeof addressMap>>;

    /** Select an OSM node with these tags at the door, or at this location */
    async function start(tags: Tags, loc = DOOR) {
        map = await addressMap({
            lots: [fakeLot(), fakeLot({ number: '2', loc: BESIDE })],
            units: [fakeUnit()],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, 0), osmTags: { ...ADDRESS, ...OTHERS } })]
        }, fakeSector(), [WARNING]);
        behaviorAddressPoints(map.context)();
        map.addNode(loc, tags, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
    }

    afterEach(() => { map.remove(); });

    const menuAt = (loc: Vec2) => editMenuOperations(map.context, map.context.projection(loc));
    /** The operation in the menu of a right click at a location */
    const operationAt = (loc: Vec2) => menuAt(loc).find(({ id }) => id === 'complete_address');
    const tagsOf = () => map.context.entity('n1').tags;

    it('adds the missing tags to an OSM address, its other ones being kept, in one step to undo', async () => {
        const tags = { ...ADDRESS, entrance: 'yes', 'addr:postcode': 'H7X 9Z9' };
        await start(tags);
        operationAt(DOOR)!();
        expect(tagsOf()).toEqual({ ...tags, 'addr:city': 'Laval' });
        expect(map.context.history().undoAnnotation()).toBe('Complete an address');
        expect(operationAt(DOOR)).toBeUndefined();
        map.context.undo();
        expect(tagsOf()).toEqual(tags);
        expect(operationAt(DOOR)).toBeDefined();
    });

    it('is the first one, and names what it adds', async () => {
        await start(ADDRESS);
        const [first] = menuAt(DOOR);
        expect(first.id).toBe('complete_address');
        expect(first.hasLabel).toBe(true);
        const [title, text] = [first.title, first.tooltip()].map((render) => map.container.append('p').call(render).text());
        expect(title).toBe('Complete the address');
        expect(text).toBe('Add to this address what the RQA gives: addr:city=Laval, addr:postcode=H7X 1A1.');
    });

    it('is after accepting the lot of an address to check, without line between them', async () => {
        await start(ADDRESS, BESIDE);
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(map.service.warnings.list()).toEqual([WARNING]));
        const [accept, complete] = menuAt(BESIDE);
        expect([accept.id, complete.id]).toEqual(['accept_lot', 'complete_address']);
        expect(accept.group).toBe(complete.group);
    });

    type AbsentCase = { description: string; tags?: Tags; change?: () => void; loc?: Vec2 };
    it.each<AbsentCase>([
        { description: 'on a whole address', tags: { ...ADDRESS, ...OTHERS } },
        { description: 'on a number the RQA does not have', tags: { ...ADDRESS, 'addr:housenumber': '14' } },
        { description: 'on a shop, which has no ring', tags: { ...ADDRESS, shop: 'bakery' } },
        { description: 'on a registry unit', change: () => map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any), loc: FAKE_LOC },
        { description: 'when the layer is hidden', change: () => map.context.layers().layer('address-validation').enabled(false) },
        {
            description: 'with several OSM elements selected',
            change: () => {
                map.addNode(ELSEWHERE, {}, 'n2');
                map.context.enter(modeSelect(map.context, ['n1', 'n2']) as any);
            }
        }
    ])('is not there $description', async ({ tags = ADDRESS, change = () => {}, loc = DOOR }) => {
        await start(tags);
        change();
        expect(operationAt(loc)).toBeUndefined();
    });
});
