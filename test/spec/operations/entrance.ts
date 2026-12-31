import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import type { osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('operations/entrance', () => {
    const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const ALL = ['entrance_home', 'entrance_main', 'entrance_shop', 'entrance_yes'];
    const UNIT = fakeUnit({ aligned: true });
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = {}) {
        map = await addressMap({ lots: [fakeLot()], units: [UNIT], rqaPoints: [fakeRqaPoint({ osmTags: ADDRESS })], ...content });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    function selectNode(tags: Tags) {
        map.addNode(metersFrom(FAKE_LOC, 5, 0), tags, 'n1');
        map.context.enter(modeSelect(map.context, ['n1']) as any);
    }
    const selectUnit = () => { map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any); };
    const menu = () => editMenuOperations(map.context, map.context.projection(FAKE_LOC));
    const operations = () => menu().filter(({ id }) => id.startsWith('entrance_'));
    const run = (id: string) => operations().find((operation) => operation.id === id)!();
    /** Name and description of the first operation */
    const texts = () => [operations()[0].title, operations()[0].tooltip()]
        .map((render) => map.container.append('p').call(render).text());

    it.each<{ description: string; tags: Tags; expected: string[] }>([
        { description: 'an address', tags: ADDRESS, expected: ALL },
        { description: 'an entrance without address, but its own value', tags: { entrance: 'main' }, expected: ['entrance_home', 'entrance_shop', 'entrance_yes'] },
        { description: 'an entrance with another value', tags: { entrance: 'staircase' }, expected: ALL },
        { description: 'a shop', tags: { ...ADDRESS, shop: 'bakery' }, expected: [] }
    ])('are the values for $description', async ({ tags, expected }) => {
        await start();
        selectNode(tags);
        expect(operations().map(({ id }) => id)).toEqual(expected);
    });

    it.each(['home', 'main', 'shop', 'yes'])('give entrance=%s to an OSM address, its other tags being kept, in one step to undo', async (value) => {
        const tags = { ...ADDRESS, entrance: 'staircase', door: 'hinged' };
        await start();
        selectNode(tags);
        run(`entrance_${value}`);
        expect(map.context.entity('n1').tags).toEqual({ ...tags, entrance: value });
        expect(map.context.history().undoAnnotation()).toBe(`Convert to entrance=${value}`);
        map.context.undo();
        expect(map.context.entity('n1').tags).toEqual(tags);
    });

    it('create the address of a unit missing in OSM with the value, and select it', async () => {
        await start();
        selectUnit();
        expect(texts()).toEqual(['Convert to entrance=home', 'Create the OSM address 12 Rue A with this entrance tag.']);
        run('entrance_home');
        const created = map.context.history().changes().created as osmNode[];
        expect(created.map(({ tags }) => tags)).toEqual([{ ...ADDRESS, entrance: 'home' }]);
        expect(map.context.selectedIDs()).toEqual([created[0].id]);
        map.context.undo();
        expect(map.context.history().changes().created).toEqual([]);
    });

    it('have their name and what they do on an OSM address', async () => {
        await start();
        selectNode(ADDRESS);
        expect(texts()).toEqual(['Convert to entrance=home', 'Give this value to the entrance tag of this node. Its other tags are kept.']);
    });

    it.each<{ description: string; content: Partial<RegistryTile> }>([
        { description: 'to align', content: { units: [fakeUnit()] } },
        { description: 'postponed', content: { units: [{ ...UNIT, postponed: { reason: null, revalidate: false } }] } },
        { description: 'without RQA address', content: { rqaPoints: [] } },
        {
            description: 'with several missing addresses',
            content: {
                rqaPoints: ['12', '12A'].map((civic) => fakeRqaPoint({
                    ids: [`rqa-${civic}`], civic, address: fakeAddress(`${civic} Rue A`), osmTags: { ...ADDRESS, 'addr:housenumber': civic }
                }))
            }
        }
    ])('are not there for a unit $description', async ({ content }) => {
        await start(content);
        selectUnit();
        expect(operations()).toEqual([]);
    });
});
