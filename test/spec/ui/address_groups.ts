import { addressChoices } from '../../../modules/behavior/address_groups';
import type { RqaPoint } from '../../../modules/core/registry_types';
import type { NodeId, osmNode } from '../../../modules/osm';
import { renderAddressGroups } from '../../../modules/ui/address_groups';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeArea, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('ui/address_groups', () => {
    const tagsOf = (housenumber: string): Tags => ({ 'addr:housenumber': housenumber, 'addr:street': 'Rue A' });
    const rqa = (civic: string, unitCount = 0): RqaPoint => fakeRqaPoint({
        ids: [`rqa-${civic}`], civic, address: fakeAddress(`${civic} Rue A`), osmTags: tagsOf(civic), unitCount
    });
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;

    async function start(rqaPoints: RqaPoint[], housenumbers: string[] = []) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit({ aligned: true })], rqaPoints });
        housenumbers.forEach((housenumber, i) => { map.addNode(metersFrom(FAKE_LOC, 0, -1.2 * i), tagsOf(housenumber), `n${i + 1}`); });
        panel = map.container.append('div');
    }

    afterEach(() => { map.remove(); });

    function render(ids: NodeId[] = []) {
        const nodes = ids.map((id) => map.context.entity(id));
        renderAddressGroups(map.context, panel, () => addressChoices(map.context, nodes, ids.length ? [] : map.service.getError('unit-1')!.units));
    }
    const texts = (selector: string) => [...panel.node().querySelectorAll(selector)].map(({ textContent }) => textContent);
    const click = (text: string) => { [...panel.node().querySelectorAll('button')].find(({ textContent }) => textContent === text).click(); };
    const numbers = () => (map.context.history().changes().created as osmNode[]).map(({ tags }) => tags['addr:housenumber']);

    type ButtonsCase = { description: string; rqaPoints: RqaPoint[]; housenumbers?: string[]; selected?: NodeId[]; expected: { text: string; buttons: string[] } };
    it.each<ButtonsCase>([
        {
            description: 'one missing address',
            rqaPoints: [rqa('12')],
            expected: { text: 'In the RQA, not in OSM: 12 Rue A. Nothing is sent before the changeset.', buttons: ['Create the OSM address'] }
        },
        {
            description: 'a missing address with units',
            rqaPoints: [rqa('12', 3)],
            expected: {
                text: 'In the RQA, not in OSM: 12 Rue A. Nothing is sent before the changeset. '
                    + 'The units are not written in OSM: separated, they are 3 nodes with the same address.',
                buttons: ['Create the OSM address', 'Separate the units into distinct address nodes']
            }
        },
        {
            description: 'a missing address beside the one of OSM',
            rqaPoints: ['12', '14'].map((civic) => rqa(civic)),
            housenumbers: ['12'],
            selected: ['n1'],
            expected: {
                text: 'In the RQA, not in OSM: 14 Rue A. Nothing is sent before the changeset.',
                buttons: ['Separate the civic numbers into distinct address nodes', 'Group the civic numbers into a single address node']
            }
        },
        {
            description: 'several nodes close to each other',
            rqaPoints: [],
            housenumbers: ['12', '12A', '14'],
            selected: ['n1'],
            expected: { text: 'OSM nodes to group: 12, 12A, 14.', buttons: ['Group the addresses into a single address node'] }
        },
        { description: 'nothing to do', rqaPoints: [], housenumbers: ['12'], selected: ['n1'], expected: { text: '', buttons: [] } }
    ])('has the buttons of $description', async ({ rqaPoints, housenumbers, selected, expected }) => {
        await start(rqaPoints, housenumbers);
        render(selected);
        expect({ text: texts('p').join(), buttons: texts('button') }).toEqual(expected);
    });

    it('moves the address of the building to a node', async () => {
        await start([rqa('12')]);
        map.context.history().merge(fakeArea(FAKE_LOC, 10, { ...tagsOf('12'), building: 'house' }));
        render();
        expect({ text: texts('p').join(), buttons: texts('button') }).toEqual({
            text: 'In OSM on the building, which gives its address to the node: 12 Rue A.', buttons: ['Move the address of the building to a node']
        });
        click('Move the address of the building to a node');
        expect(numbers()).toEqual(['12']);
    });

    it.each<{ description: string; tags: Tags; expected: string[] }>([
        { description: 'the same tags', tags: { 'addr:postcode': 'H7X 1A1' }, expected: [] },
        { description: 'a province, and no postal code', tags: { 'addr:province': 'QC', 'addr:state': 'QC' }, expected: [] },
        {
            description: 'another postal code',
            tags: { 'addr:postcode': 'H7X 1A2' },
            expected: ['12 Rue A: the building has addr:postcode=H7X 1A2, the RQA has H7X 1A1. The node gets the one of the RQA.']
        },
        {
            description: 'another spelling of its street',
            tags: { 'addr:street': 'rue A' },
            expected: ['12 Rue A: the building has addr:street=rue A, the RQA has Rue A. The node gets the one of the RQA.']
        },
        {
            description: 'a tag that the RQA does not have',
            tags: { 'addr:suburb': 'Laval-Ouest' },
            expected: ['12 Rue A: the building has addr:suburb=Laval-Ouest, the RQA does not have it. The node gets it.']
        }
    ])('warns before the move when the building does not have the address of the RQA: $description', async ({ tags, expected }) => {
        const osmTags = { ...tagsOf('12'), 'addr:postcode': 'H7X 1A1' };
        await start([{ ...rqa('12'), osmTags }]);
        map.context.history().merge(fakeArea(FAKE_LOC, 10, { ...tagsOf('12'), ...tags, building: 'house' }));
        render();
        expect(texts('.registry-groups-blocker')).toEqual(expected);
        click('Move the address of the building to a node');
        const [node] = map.context.history().changes().created as osmNode[];
        expect(node.tags).toEqual({ ...osmTags, ...('addr:suburb' in tags && tags) });
    });

    it('tells when the address is only on an area', async () => {
        await start([rqa('12')]);
        map.addNode(FAKE_LOC, { entrance: 'main' }, 'n1');
        map.context.history().merge(fakeArea(FAKE_LOC, 40, { ...tagsOf('12'), leisure: 'park' }));
        render(['n1']);
        expect({ text: texts('p').join(), buttons: texts('button') }).toEqual({
            text: 'In OSM only on an area, not on this entrance: 12 Rue A.', buttons: ['Create the OSM address']
        });
    });

    it.each([
        { button: 'Create the OSM address', rqaPoints: [rqa('12', 2)], expected: ['12'] },
        { button: 'Separate the units into distinct address nodes', rqaPoints: [rqa('12', 2)], expected: ['12', '12'] },
        { button: 'Separate the suffixes into distinct address nodes', rqaPoints: ['12', '12A'].map((civic) => rqa(civic)), expected: ['12', '12A'] },
        { button: 'Group the suffixes into a single address node', rqaPoints: ['12', '12A'].map((civic) => rqa(civic)), expected: ['12;12A'] }
    ])('"$button" makes the nodes $expected', async ({ button, rqaPoints, expected }) => {
        await start(rqaPoints);
        render();
        click(button);
        expect(numbers()).toEqual(expected);
        render();
        expect(texts('button')).not.toContain(button);
    });

    it('tells that a postal code prevents from grouping, above the buttons, as long as it does', async () => {
        const other = { ...rqa('14'), osmTags: { ...tagsOf('14'), 'addr:postcode': 'H7X 1A2' } };
        await start([{ ...rqa('12'), osmTags: { ...tagsOf('12'), 'addr:postcode': 'H7X 1A1' } }, other]);
        render();
        render();
        const drawn = [...panel.node().querySelector('.registry-groups').children].map(({ textContent }) => textContent);
        expect(drawn).toEqual([
            'In the RQA, not in OSM: 12 Rue A, 14 Rue A. Nothing is sent before the changeset.',
            'Different postal code on at least one of the address points of the group.',
            'Separate the civic numbers into distinct address nodes'
        ]);
        click('Separate the civic numbers into distinct address nodes');
        map.context.perform(iD.actionChangeTags(map.context.history().changes().created[1].id, tagsOf('14')));
        render(map.context.history().changes().created.slice(0, 1).map(({ id }) => id as NodeId));
        expect(texts('.registry-groups-blocker')).toEqual([]);
        expect(texts('button')).toEqual(['Group the civic numbers into a single address node']);
    });

    it('draws the buttons again instead of doing what is no longer to do', async () => {
        await start(['12', '12A'].map((civic) => rqa(civic)));
        render();
        map.addNode(metersFrom(FAKE_LOC, 0, 1.2), tagsOf('12A'), 'n9');
        click('Separate the suffixes into distinct address nodes');
        expect(numbers()).toEqual([]);
        expect(texts('button')).toEqual(['Create the OSM address', 'Group the suffixes into a single address node']);
        click('Create the OSM address');
        expect(numbers()).toEqual(['12']);
    });
});
