import { addressesToComplete, completeAddresses, incompleteAddresses } from '../../../modules/behavior/incomplete_address';
import { setAddressApiUrl } from '../../../modules/core/address_api';
import type { RqaPoint } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmNode } from '../../../modules/osm';
import { services } from '../../../modules/services';
import { addressMap } from '../../address_map';
import { answerTiles, connectedAddressValidation, FAKE_LOC, fakeProjection, fakeRqaPoint, metersFrom } from '../../fake_address_api';

describe('behavior/incomplete_address', () => {
    const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    const OTHERS = { 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval', 'addr:suburb': 'Sainte-Rose' };
    const WHOLE = { ...ADDRESS, ...OTHERS };

    afterEach(() => {
        setAddressApiUrl('');
        delete (services as Partial<typeof services>).addressValidation;
    });

    it.each<{ description: string; tags?: Tags; rqaPoints: Partial<RqaPoint>[]; expected: boolean }>([
        { description: 'the RQA has none', rqaPoints: [{ osmTags: null }], expected: true },
        { description: 'the RQA has one', rqaPoints: [{ osmTags: WHOLE }], expected: true },
        { description: 'it is decided that it has none', rqaPoints: [{ osmTags: null, remarks: [{ kind: 'no_postal_code', text: null }] }], expected: false },
        {
            description: 'it is decided for one of its RQA points',
            rqaPoints: [{ osmTags: null, remarks: [{ kind: 'no_postal_code', text: null }] }, { osmTags: null }],
            expected: false
        },
        { description: 'it only has a note', rqaPoints: [{ osmTags: null, remarks: [{ kind: 'note', text: 'seen' }] }], expected: true },
        { description: 'the RQA has no such address', tags: { ...ADDRESS, 'addr:housenumber': '14' }, rqaPoints: [{ osmTags: null }], expected: false },
        { description: 'OSM has it', tags: { ...ADDRESS, 'addr:postcode': 'H7X 1A1' }, rqaPoints: [{ osmTags: null }], expected: false }
    ])('tells whether an address without postal code is to complete when $description', async ({ tags = ADDRESS, rqaPoints, expected }) => {
        const { service, socket } = connectedAddressValidation();
        services.addressValidation = service;
        answerTiles(socket, { rqaPoints: rqaPoints.map((point, i) => ({ ...fakeRqaPoint({ ids: [`${i}`] }), ...point })) });
        service.loadTiles(fakeProjection(FAKE_LOC, 18));
        await vi.waitFor(() => expect(service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
        const node = new osmNode({ id: 'n1', loc: FAKE_LOC, tags });
        expect(addressesToComplete([node])).toEqual(expected ? [node] : []);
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

    describe('completeAddresses', () => {
        const [FIRST, SECOND, FAR] = [0, 10, 80].map((east) => metersFrom(FAKE_LOC, east, 0));
        const tagsOf = (number: string) => ({ ...WHOLE, 'addr:housenumber': number });
        const incomplete = (number: string) => ({ ...ADDRESS, 'addr:housenumber': number });
        let map: Awaited<ReturnType<typeof addressMap>>;

        beforeEach(async () => {
            map = await addressMap({
                rqaPoints: ['12', '14', '16'].map((number) => fakeRqaPoint({ ids: [number], loc: FAKE_LOC, osmTags: tagsOf(number) }))
            });
        });
        afterEach(() => { map.remove(); });

        const allTags = () => (['n1', 'n2', 'n3'] as const).map((id) => map.context.hasEntity(id)?.tags);

        it('adds the missing tags of the OSM addresses of the view, in one step to undo', () => {
            const before = [{ ...incomplete('12'), entrance: 'yes' }, incomplete('14'), incomplete('16')];
            [FIRST, SECOND, FAR].forEach((loc, i) => map.addNode(loc, before[i], `n${i + 1}`));
            completeAddresses(map.context);
            expect(allTags()).toEqual([{ ...tagsOf('12'), entrance: 'yes' }, tagsOf('14'), incomplete('16')]);
            expect(map.message()).toBe('Addresses completed in OSM: 2, to send with the changeset.');
            expect(map.context.history().undoAnnotation()).toBe('Complete the addresses');
            map.context.undo();
            expect(allTags()).toEqual(before);
        });

        it('changes nothing without any to complete', () => {
            map.addNode(FIRST, tagsOf('12'), 'n1');
            map.addNode(SECOND, incomplete('18'), 'n2');
            completeAddresses(map.context);
            expect(map.context.history().hasChanges()).toBe(false);
            expect(map.context.history().undoAnnotation()).toBeUndefined();
            expect(map.message()).toBe('No address to complete in this view.');
        });
    });
});
