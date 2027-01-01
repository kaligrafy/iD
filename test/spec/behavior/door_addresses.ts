import { addressesOfDoor } from '../../../modules/behavior/door_addresses';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

/** Lots of 20 m side by side */
const NEXT = metersFrom(FAKE_LOC, 20, 0);
const DOOR = metersFrom(FAKE_LOC, 5, 0);
const OTHER_DOOR = metersFrom(FAKE_LOC, -5, 0);
const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };

type Case = {
    description: string;
    content?: Partial<RegistryTile>;
    tags?: Tags;
    /** Tags of another node of the lot */
    other?: Tags;
    expected: { units: string[]; rqa: string[]; civics: string[] };
};

describe('behavior/door_addresses', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    afterEach(() => { map.remove(); });

    const duplex: Partial<RegistryTile> = {
        units: [
            fakeUnit({ id: 'a', civic: null, addresses: [fakeAddress('12 - 14 Rue A', { street: 'Rue A', civics: ['12', '14'] })] }),
            fakeUnit({ id: 'b', loc: NEXT })
        ],
        rqaPoints: [
            fakeRqaPoint({ ids: ['r12'], loc: DOOR }),
            fakeRqaPoint({ ids: ['r14'], loc: OTHER_DOOR, civic: '14', address: fakeAddress('14 Rue A') }),
            fakeRqaPoint({ ids: ['next'], loc: NEXT })
        ]
    };

    it.each<Case>([
        { description: 'the units and the RQA point linked to it', expected: { units: ['a'], rqa: ['rqa-1'], civics: ['12'] } },
        {
            description: 'those of its lot with its address, when it has several doors',
            content: duplex,
            other: { ...ADDRESS, 'addr:housenumber': '14' },
            expected: { units: ['a'], rqa: ['r12'], civics: ['12'] }
        },
        {
            description: 'those with all its numbers',
            content: { ...duplex, rqaPoints: [fakeRqaPoint({ address: fakeAddress('12 - 14 Rue A', { street: 'Rue A', civics: ['12', '14'] }) })] },
            tags: { ...ADDRESS, 'addr:housenumber': '12;14' },
            expected: { units: ['a'], rqa: ['rqa-1'], civics: ['12', '14'] }
        },
        {
            description: 'those with each of its numbers',
            content: {
                units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: OTHER_DOOR, civic: '14', addresses: [fakeAddress('14 Rue A')] })],
                rqaPoints: duplex.rqaPoints
            },
            tags: { ...ADDRESS, 'addr:housenumber': '12;14' },
            expected: { units: ['a', 'b'], rqa: ['r12', 'r14'], civics: ['12', '14'] }
        },
        {
            description: 'its numbers, not only the one of its units',
            content: { units: [fakeUnit({ id: 'a', loc: DOOR })], rqaPoints: [] },
            tags: { ...ADDRESS, 'addr:housenumber': '12;14' },
            expected: { units: ['a'], rqa: [], civics: ['12', '14'] }
        },
        {
            description: 'none with another address',
            tags: { ...ADDRESS, 'addr:housenumber': '16' },
            expected: { units: [], rqa: [], civics: ['16'] }
        },
        {
            description: 'those with its address, once separated by hand',
            content: { units: [fakeUnit({ id: 'a', separated: true })], rqaPoints: [fakeRqaPoint()] },
            expected: { units: ['a'], rqa: ['rqa-1'], civics: ['12'] }
        },
        {
            description: 'the numbers of its units, for an entrance without address',
            content: { units: [fakeUnit({ id: 'a', loc: DOOR }), fakeUnit({ id: 'b', loc: DOOR })], rqaPoints: [] },
            tags: { entrance: 'yes' },
            expected: { units: ['a', 'b'], rqa: [], civics: ['12'] }
        },
        {
            description: 'none for a shop',
            tags: { ...ADDRESS, shop: 'bakery' },
            expected: { units: [], rqa: [], civics: [] }
        },
        {
            description: 'only the linked ones without cadastre',
            content: { lots: null, units: [fakeUnit({ id: 'a', loc: DOOR })], rqaPoints: [fakeRqaPoint({ loc: DOOR })] },
            expected: { units: ['a'], rqa: [], civics: ['12'] }
        }
    ])('gives $description', async ({ content, tags = ADDRESS, other, expected }) => {
        map = await addressMap({
            lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT })],
            units: [fakeUnit({ id: 'a' })],
            rqaPoints: [fakeRqaPoint()],
            ...content
        });
        map.addNode(DOOR, tags, 'n1');
        if (other) map.addNode(OTHER_DOOR, other, 'n2');
        const { units, rqaPoints, civics } = addressesOfDoor(map.context, map.context.entity('n1'));
        expect({
            units: units.map(({ id }) => id).sort(),
            rqa: rqaPoints.map(({ id }) => id),
            civics
        }).toEqual(expected);
    });

    it('gives nothing once the layer is hidden', async () => {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()] });
        map.addNode(DOOR, ADDRESS, 'n1');
        map.context.layers().layer('address-validation').enabled(false);
        expect(addressesOfDoor(map.context, map.context.entity('n1'))).toEqual({ units: [], rqaPoints: [], civics: [] });
    });
});
