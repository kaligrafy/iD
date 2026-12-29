import { addressSourcesAround } from '../../../modules/behavior/address_sources';
import type { RegistryAddress } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import { osmNode, osmWay, type OsmEntity } from '../../../modules/osm';
import { FAKE_LOC, fakeAddress, metersFrom } from '../../fake_address_api';

describe('behavior/address_sources', () => {
    /** Address node to the east of `FAKE_LOC`, in metres */
    const node = (housenumber: string, street = 'Rue de l\'Île', { id = 'n1', east = 0 }: { id?: `n${number}`; east?: number } = {}) => new osmNode({
        id,
        loc: metersFrom(FAKE_LOC, east, 0),
        tags: { 'addr:housenumber': housenumber, 'addr:street': street }
    });

    it.each<{ description: string; address?: Partial<RegistryAddress>; osm: OsmEntity[]; expected: boolean }>([
        { description: 'nothing', osm: [], expected: false },
        { description: 'its number and street', osm: [node('12')], expected: true },
        { description: 'another number', osm: [node('14')], expected: false },
        { description: 'another street', osm: [node('12', 'Rue Bach')], expected: false },
        { description: 'the street written differently', osm: [node('12', 'rue de L’ile')], expected: true },
        { description: 'no street', osm: [new osmNode({ id: 'n1', loc: FAKE_LOC, tags: { 'addr:housenumber': '12' } })], expected: false },
        {
            description: 'the street of a section, without its discriminator',
            address: { street: '1re Rue (Est)' },
            osm: [node('12', '1re Rue')],
            expected: true
        },
        { description: 'a suffix', address: { civics: ['12A'] }, osm: [node('12 a')], expected: true },
        { description: 'the number without its suffix', address: { civics: ['12A'] }, osm: [node('12')], expected: false },
        { description: 'several numbers on a node', osm: [node('10;12')], expected: true },
        { description: 'both ends of a range', address: { civics: ['12', '16'] }, osm: [node('12'), node('16', undefined, { id: 'n2' })], expected: true },
        { description: 'one end of a range', address: { civics: ['12', '16'] }, osm: [node('12')], expected: false },
        { description: 'an address without number', address: { civics: [] }, osm: [node('12')], expected: false },
        { description: 'a street not combined', address: { street: null }, osm: [node('12')], expected: false },
        {
            description: 'the end of an interpolation line',
            osm: [node('12'), new osmWay({ id: 'w1', nodes: ['n1'], tags: { 'addr:interpolation': 'even' } })],
            expected: false
        },
        { description: 'at 140 m', osm: [node('12', undefined, { east: 140 })], expected: true },
        { description: 'at 300 m', osm: [node('12', undefined, { east: 300 })], expected: false }
    ])('in OSM with $description: $expected', ({ address, osm, expected }) => {
        const context = iD.coreContext().assetPath('../dist/').init();
        context.history().merge(osm);
        const sourcesOf = addressSourcesAround(context, new geoExtent(FAKE_LOC));
        const sources = sourcesOf(fakeAddress('12 Rue de l\'Île', { street: 'Rue de l\'Île', ...address }));
        expect(sources).toEqual(expected ? ['OSM', 'PR', 'RQA'] : ['PR', 'RQA']);
    });
});
