import { incompleteAddresses } from '../../../modules/behavior/incomplete_address';
import { setAddressApiUrl } from '../../../modules/core/address_api';
import type { RqaPoint } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmNode } from '../../../modules/osm';
import { services } from '../../../modules/services';
import { answerTiles, connectedAddressValidation, FAKE_LOC, fakeProjection, fakeRqaPoint, metersFrom } from '../../fake_address_api';

describe('behavior/incomplete_address', () => {
    const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const OTHERS = { 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval', 'addr:suburb': 'Sainte-Rose' };
    const WHOLE = { ...ADDRESS, ...OTHERS };

    afterEach(() => {
        setAddressApiUrl('');
        delete (services as Partial<typeof services>).addressValidation;
    });

    /** Tags missing from an OSM address on `FAKE_LOC`, with these RQA points and an entrance 50 m from it */
    async function missingTags(tags: Tags, rqaPoints: { osmTags?: Tags | null; loc?: Vec2 }[]) {
        const { service, socket } = connectedAddressValidation();
        services.addressValidation = service;
        answerTiles(socket, {
            rqaPoints: rqaPoints.map((point, i): RqaPoint => fakeRqaPoint({ ids: [`${i}`], ...point } as Parameters<typeof fakeRqaPoint>[0]))
        });
        service.loadTiles(fakeProjection(FAKE_LOC, 18));
        await vi.waitFor(() => expect(service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
        const node = new osmNode({ id: 'n1', loc: FAKE_LOC, tags });
        const entrance = new osmNode({ id: 'n2', loc: metersFrom(FAKE_LOC, 50, 0), tags: { entrance: 'yes' } });
        const [found, ...others] = incompleteAddresses([node, entrance]);
        expect(others).toEqual([]);
        if (found) expect(found.node).toBe(node);
        return found?.missing;
    }

    it.each<{ description: string; tags: Tags; rqaPoints?: Parameters<typeof missingTags>[1]; expected: Tags | undefined }>([
        { description: 'nothing else', tags: ADDRESS, expected: OTHERS },
        { description: 'only its postal code', tags: { ...ADDRESS, 'addr:postcode': 'H7X 1A1' }, expected: { 'addr:city': 'Laval', 'addr:suburb': 'Sainte-Rose' } },
        { description: 'the whole address', tags: { ...WHOLE, entrance: 'yes' }, expected: undefined },
        { description: 'another value, to correct by hand', tags: { ...WHOLE, 'addr:postcode': 'H7X 9Z9' }, expected: undefined },
        { description: 'its street written differently', tags: { ...ADDRESS, 'addr:street': 'rue a' }, expected: OTHERS },
        { description: 'another number', tags: { ...ADDRESS, 'addr:housenumber': '14' }, expected: undefined },
        { description: 'another street', tags: { ...ADDRESS, 'addr:street': 'Rue B' }, expected: undefined },
        { description: 'no street', tags: { 'addr:housenumber': '12' }, expected: undefined },
        { description: 'no address', tags: { entrance: 'yes' }, expected: undefined },
        { description: 'the number of an RQA address whose tags are not all known', tags: ADDRESS, rqaPoints: [{ osmTags: null }], expected: undefined },
        { description: 'the number of an RQA address given by an older API', tags: ADDRESS, rqaPoints: [{}], expected: undefined },
        { description: 'the number of an RQA address too far to be the same', tags: ADDRESS, rqaPoints: [{ osmTags: WHOLE, loc: metersFrom(FAKE_LOC, 160, 0) }], expected: undefined },
        {
            description: 'the number of two RQA addresses with different postal codes',
            tags: ADDRESS,
            rqaPoints: [{ osmTags: WHOLE }, { osmTags: { ...WHOLE, 'addr:postcode': 'H7X 2B2' } }],
            expected: { 'addr:city': 'Laval', 'addr:suburb': 'Sainte-Rose' }
        },
        {
            description: 'two numbers, both in the RQA',
            tags: { ...ADDRESS, 'addr:housenumber': '12;14' },
            rqaPoints: [{ osmTags: WHOLE }, { osmTags: { ...WHOLE, 'addr:housenumber': '14' } }],
            expected: OTHERS
        },
        { description: 'two numbers, one not in the RQA', tags: { ...ADDRESS, 'addr:housenumber': '12;14' }, expected: undefined }
    ])('gives the tags missing from an OSM address having $description', async ({ tags, rqaPoints = [{ osmTags: WHOLE }], expected }) => {
        expect(await missingTags(tags, rqaPoints)).toEqual(expected);
    });
});
