import {
    accuracyTags,
    approximationOf,
    errorBetween,
    farthestCorner,
    locAtDistance
} from '../../../modules/core/registry_approximation';
import { geoSphericalDistance } from '../../../modules/geo';
import { FAKE_LOC, fakeLot, metersFrom } from '../../fake_address_api';

describe('core/registry_approximation', () => {
    it.each([
        { value: undefined, expected: { approximate: false, maxErrorM: null } },
        { value: '', expected: { approximate: false, maxErrorM: null } },
        { value: '42', expected: { approximate: true, maxErrorM: 42 } },
        { value: ' 42.1 ', expected: { approximate: true, maxErrorM: 43 } },
        { value: '0', expected: { approximate: true, maxErrorM: null } },
        { value: '-5', expected: { approximate: true, maxErrorM: null } },
        { value: '30;40', expected: { approximate: true, maxErrorM: null } },
        { value: '1000001', expected: { approximate: true, maxErrorM: null } }
    ])('approximationOf: reads the tag "$value"', ({ value, expected }) => {
        expect(approximationOf(value === undefined ? {} : { 'accuracy:meters': value })).toEqual(expected);
    });

    it.each([
        { description: 'no point', points: [], expected: {} },
        { description: 'an exact point', points: [{ approximate: false, maxErrorM: null }], expected: {} },
        { description: 'an unknown distance', points: [{ approximate: true, maxErrorM: null }], expected: {} },
        {
            description: 'the largest of several distances',
            points: [{ approximate: true, maxErrorM: 30 }, { approximate: true, maxErrorM: 42 }, { approximate: false }],
            expected: { 'accuracy:meters': '42' }
        }
    ])('accuracyTags: $description', ({ points, expected }) => {
        expect(accuracyTags(points)).toEqual(expected);
    });

    it.each([
        { from: FAKE_LOC, to: FAKE_LOC, expected: 1 },
        { from: FAKE_LOC, to: metersFrom(FAKE_LOC, 3, 4.1), expected: 6 }
    ])('errorBetween: gives $expected m', ({ from, to, expected }) => {
        expect(errorBetween(from, to)).toBe(expected);
    });

    it.each([
        { description: 'in the direction', towards: metersFrom(FAKE_LOC, 0, 10), expected: metersFrom(FAKE_LOC, 0, 25) },
        { description: 'to the east without direction', towards: FAKE_LOC, expected: metersFrom(FAKE_LOC, 25, 0) }
    ])('locAtDistance: $description', ({ towards, expected }) => {
        expect(geoSphericalDistance(locAtDistance(FAKE_LOC, towards, 25), expected)).toBeLessThan(0.1);
    });

    it('farthestCorner: gives the corner opposite to the point', () => {
        const corner = farthestCorner(fakeLot(), metersFrom(FAKE_LOC, 5, 5));
        expect(geoSphericalDistance(corner, metersFrom(FAKE_LOC, -10, -10))).toBeLessThan(0.1);
    });
});
