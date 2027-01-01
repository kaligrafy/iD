import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { RqaPoint } from '../../../modules/core/registry_types';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import type { NodeId, osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('operations/address_groups', () => {
    const NEXT_LOT = metersFrom(FAKE_LOC, 20, 0);
    const tagsOf = (housenumber: string): Tags => ({ 'addr:housenumber': housenumber, 'addr:street': 'Rue A' });
    const rqa = (civic: string, unitCount = 0) => fakeRqaPoint({
        ids: [`rqa-${civic}`], civic, address: fakeAddress(`${civic} Rue A`), osmTags: tagsOf(civic), unitCount
    });
    let map: Awaited<ReturnType<typeof addressMap>>;

    /** Map with the nodes n1, n2, etc., each one at this distance to the east */
    async function start(rqaPoints: RqaPoint[], nodes: [string, number][] = []) {
        map = await addressMap({ lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT_LOT })], units: [fakeUnit({ aligned: true })], rqaPoints });
        nodes.forEach(([housenumber, east], i) => { map.addNode(metersFrom(FAKE_LOC, east, 0), tagsOf(housenumber), `n${i + 1}`); });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    const select = (ids: NodeId[]) => {
        map.context.enter((ids.length ? modeSelect(map.context, ids) : modeSelectError(map.context, 'unit-1', 'addressValidation')) as any);
    };
    const operations = () => editMenuOperations(map.context, map.context.projection(FAKE_LOC))
        .filter(({ id }) => id.endsWith('_addresses'));
    const names = () => operations().map(({ title }) => map.container.append('p').call(title).text());
    const created = () => (map.context.history().changes().created as osmNode[]).map(({ tags }) => tags['addr:housenumber']);

    it.each<{ description: string; rqaPoints: RqaPoint[]; nodes?: [string, number][]; selected?: NodeId[]; expected: string[] }>([
        { description: 'a missing address', rqaPoints: [rqa('12')], expected: ['Create the OSM address'] },
        { description: 'a missing address with units', rqaPoints: [rqa('12', 6)], expected: ['Create the OSM address', 'Separate the units'] },
        { description: 'several missing addresses', rqaPoints: [rqa('12'), rqa('14')], expected: ['Separate the civic numbers', 'Group the civic numbers'] },
        { description: 'an OSM address with another one beside', rqaPoints: [], nodes: [['12', 0], ['12A', 1.2]], selected: ['n1'], expected: ['Group the suffixes'] },
        {
            description: 'nodes of two lots',
            rqaPoints: [],
            nodes: [['12', 0], ['14', 1.2], ['20', 20], ['22', 21.2]],
            selected: ['n1', 'n2', 'n3', 'n4'],
            expected: ['Group the selected addresses']
        },
        { description: 'an address with nothing to do', rqaPoints: [], nodes: [['12', 0]], selected: ['n1'], expected: [] }
    ])('are in the menu of $description: $expected', async ({ rqaPoints, nodes, selected = [], expected }) => {
        await start(rqaPoints, nodes);
        select(selected);
        expect(names()).toEqual(expected);
    });

    it.each([
        { id: 'create_addresses', rqaPoints: [rqa('12', 2)], expected: ['12'] },
        { id: 'separate_addresses', rqaPoints: [rqa('12', 2)], expected: ['12', '12'] },
        { id: 'group_addresses', rqaPoints: [rqa('12'), rqa('14')], expected: ['12;14'] }
    ])('$id makes the nodes $expected, as one step to undo', async ({ id, rqaPoints, expected }) => {
        await start(rqaPoints);
        select([]);
        operations().find((operation) => operation.id === id)();
        expect(created()).toEqual(expected);
        map.context.undo();
        expect(created()).toEqual([]);
    });

    it('creates the address of an RQA point without unit', async () => {
        await start([rqa('14')]);
        map.context.enter(modeSelectError(map.context, 'rqa-14', 'addressValidation') as any);
        expect(names()).toEqual(['Create the OSM address']);
        operations()[0]();
        expect(created()).toEqual(['14']);
    });

    it('group the nodes of each lot of the selection', async () => {
        await start([], [['12', 0], ['14', 1.2], ['20', 20], ['22', 21.2]]);
        select(['n1', 'n2', 'n3', 'n4']);
        operations()[0]();
        expect((['n1', 'n3'] as NodeId[]).map((id) => map.context.entity(id).tags['addr:housenumber'])).toEqual(['12;14', '20;22']);
    });
});
