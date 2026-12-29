import { coreGraph } from '../../../modules/core/graph';
import { civicOf, isDoor, isSamePoint, sharedCivic } from '../../../modules/core/registry_doors';
import { osmNode, osmWay } from '../../../modules/osm';

describe('core/registry_doors', () => {
    it.each([
        { housenumber: '12', expected: '12' },
        { housenumber: '12A', expected: '12A' },
        { housenumber: '12-a', expected: '12A' },
        { housenumber: ' 12 a ', expected: '12A' },
        { housenumber: '12-14', expected: null },
        { housenumber: '12;14', expected: null },
        { housenumber: '101-12', expected: null },
        { housenumber: 'A', expected: null },
        { housenumber: '', expected: null },
        { housenumber: undefined, expected: null }
    ])('civicOf: $housenumber is $expected', ({ housenumber, expected }) => {
        expect(civicOf(housenumber)).toBe(expected);
    });

    it.each([
        { description: 'of three flats', civics: ['12', '12', '12'], expected: '12' },
        { description: 'which differ', civics: ['12', '14'], expected: null },
        { description: 'with a unit without one', civics: ['12', null], expected: null },
        { description: 'without any', civics: [null], expected: null }
    ])('sharedCivic: numbers $description', ({ civics, expected }) => {
        expect(sharedCivic(civics.map((civic) => ({ civic })))).toBe(expected);
    });

    const address = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };

    it.each<{ description: string; tags: Tags; wayTags?: Tags; expected: boolean }>([
        { description: 'an entrance', tags: { entrance: 'yes' }, expected: true },
        { description: 'an entrance for routing', tags: { 'routing:entrance': 'main' }, expected: true },
        { description: 'an entrance with an address', tags: { entrance: 'main', ...address }, expected: true },
        {
            description: 'a described entrance',
            tags: { entrance: 'main', access: 'private', door: 'hinged', name: 'Aile B' },
            expected: true
        },
        { description: 'an address', tags: address, expected: true },
        {
            description: 'an address with notes',
            tags: { ...address, source: 'survey', note: 'n', fixme: 'f', 'check_date:address': '2026-12-29' },
            expected: true
        },
        { description: 'an entrance of a building', tags: { entrance: 'yes' }, wayTags: { building: 'yes' }, expected: true },
        { description: 'a shop with an address', tags: { shop: 'bakery', ...address }, expected: false },
        { description: 'an entrance which is a shop', tags: { shop: 'bakery', entrance: 'main' }, expected: false },
        {
            description: 'the entrance of a parking lot',
            tags: { amenity: 'parking_entrance', entrance: 'yes' },
            expected: false
        },
        {
            description: 'an address of an interpolation line',
            tags: address,
            wayTags: { 'addr:interpolation': 'even' },
            expected: false
        },
        { description: 'an address with a name', tags: { ...address, name: 'Chez A' }, expected: false },
        { description: 'a street without number', tags: { 'addr:street': 'Rue A' }, expected: false },
        { description: 'nothing', tags: {}, expected: false }
    ])('isDoor: $description is $expected', ({ tags, wayTags, expected }) => {
        const node = new osmNode({ id: 'n1', loc: [0, 0], tags });
        const way = new osmWay({ id: 'w1', nodes: ['n1'], tags: wayTags });
        expect(isDoor(new coreGraph(wayTags ? [node, way] : [node]), node)).toBe(expected);
    });

    it.each([
        { description: 'the same 7 decimals', loc: [-73.74500001, 45.53500004], expected: true },
        { description: 'another longitude', loc: [-73.7450001, 45.535], expected: false },
        { description: 'another latitude', loc: [-73.745, 45.5350001], expected: false }
    ])('isSamePoint: $description is $expected', ({ loc: [lon, lat], expected }) => {
        expect(isSamePoint([-73.745, 45.535], [lon, lat])).toBe(expected);
    });
});
