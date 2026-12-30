import { areNeighboursOfSameOwners, areStacked, lotIntersects, shapeContains, type PlacedUnit } from '../../../modules/core/registry_lots';
import { geoExtent } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { fakeLot, fakeUnit, metersFrom, rectangleRing } from '../../fake_address_api';

const CENTER: Vec2 = [-73.745, 45.535];

const placed = (loc: Vec2): PlacedUnit => ({ ...fakeUnit(), loc, aligned: null });

describe('core/registry_lots', () => {
    const lot = {
        number: '1',
        shape: [
            // 20 m wide, with a hole of 4 m in its center
            [rectangleRing(CENTER, 20, 20), rectangleRing(CENTER, 4, 4)],
            [rectangleRing(metersFrom(CENTER, 50, 0), 10, 10)]
        ],
        owners: [],
        state: 'current' as const
    };

    it.each([
        { place: 'its first part', x: 8, expected: true },
        { place: 'its hole', x: 0, expected: false },
        { place: 'its second part', x: 50, expected: true },
        { place: 'between its parts', x: 30, expected: false }
    ])('shapeContains: $place', ({ x, expected }) => {
        expect(shapeContains(lot.shape, metersFrom(CENTER, x, 0))).toBe(expected);
    });

    it.each([
        { description: 'around it', x: 0, size: 200, expected: true },
        { description: 'inside it', x: 6, size: 2, expected: true },
        { description: 'on its side', x: 10, size: 6, expected: true },
        { description: 'on its second part', x: 50, size: 2, expected: true },
        { description: 'between its parts', x: 30, size: 10, expected: false }
    ])('lotIntersects: extent $description', ({ x, size, expected }) => {
        const [southWest, , northEast] = rectangleRing(metersFrom(CENTER, x, 0), size, size);
        expect(lotIntersects(lot, new geoExtent(southWest, northEast))).toBe(expected);
    });

    it.each([
        { description: 'one unit', distances: [0], expected: true },
        { description: 'units at 0.9 m', distances: [0, 0.9], expected: true },
        { description: 'units at 1.1 m', distances: [0, 1.1], expected: false },
        { description: 'the third one at 5 m', distances: [0, 0, 5], expected: false }
    ])('areStacked: $description', ({ distances, expected }) => {
        expect(areStacked(distances.map((x) => placed(metersFrom(CENTER, x, 0))))).toBe(expected);
    });

    describe('areNeighboursOfSameOwners', () => {
        const OWNERS = ['Proprio A', 'Proprio B'];
        const house = fakeLot({ loc: CENTER, owners: OWNERS });
        /** Lot of 20 m whose west side is on the east side of the one of the house */
        const beside = fakeLot({ number: '2', loc: metersFrom(CENTER, 20, 0), owners: OWNERS });

        it.each([
            { description: 'on its side', lot: beside, expected: true },
            { description: 'owners in another order', lot: { ...beside, owners: [...OWNERS].reverse() }, expected: true },
            {
                description: 'a corner of one in the middle of the side of the other',
                lot: fakeLot({ number: '2', loc: metersFrom(CENTER, 40, 30), size: 60, owners: OWNERS }),
                expected: true
            },
            {
                description: 'a smaller one in the middle of its side',
                lot: fakeLot({ number: '2', loc: metersFrom(CENTER, 12, 0), size: 4, owners: OWNERS }),
                expected: true
            },
            {
                description: 'at 1 m of it',
                lot: fakeLot({ number: '2', loc: metersFrom(CENTER, 21, 0), owners: OWNERS }),
                expected: false
            },
            { description: 'one owner less', lot: { ...beside, owners: ['Proprio A'] }, expected: false },
            { description: 'another owner', lot: { ...beside, owners: ['Proprio A', 'Proprio C'] }, expected: false },
            { description: 'a lot which no longer exists', lot: { ...beside, state: 'gone' as const }, expected: false },
            { description: 'itself', lot: house, expected: false }
        ])('$expected: $description', ({ lot: other, expected }) => {
            expect(areNeighboursOfSameOwners(house, other)).toBe(expected);
            expect(areNeighboursOfSameOwners(other, house)).toBe(expected);
        });

        it('false without known owner', () => {
            expect(areNeighboursOfSameOwners({ ...house, owners: [] }, { ...beside, owners: [] })).toBe(false);
        });
    });
});
