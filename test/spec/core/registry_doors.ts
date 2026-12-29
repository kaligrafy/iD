import { civicOf, sharedCivic } from '../../../modules/core/registry_doors';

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
});
