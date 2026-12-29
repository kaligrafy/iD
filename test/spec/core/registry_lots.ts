import { areStacked, lotIntersects, shapeContains, type PlacedUnit } from '../../../modules/core/registry_lots';
import { geoExtent } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { fakeUnit, metersFrom, rectangleRing } from '../../fake_address_api';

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
});
