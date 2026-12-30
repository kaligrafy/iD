import { localizer } from '../../../modules/core/localizer';
import { registerCustomStrings } from '../../../modules/presets/custom_strings';
import { ownersLabel, placeLabels, rqaColor, unitColor } from '../../../modules/svg/address_validation_styles';
import type { PlacedUnit } from '../../../modules/core/registry_lots';
import type { Lot, RegistryAddress, RegistryUnit } from '../../../modules/core/registry_types';
import { FAKE_LOC, fakeAddress, fakeLot, fakeUnit } from '../../fake_address_api';

const placed = (properties: Partial<RegistryUnit> = {}): PlacedUnit => ({ ...fakeUnit(properties), loc: FAKE_LOC });

describe('svg/address_validation_styles', () => {
    beforeAll(() => { registerCustomStrings(localizer); });

    it.each([
        { flats: null, expected: '#FF59D0' },
        { flats: 0, expected: '#FF59D0' },
        { flats: 1, expected: '#1FBCFF' },
        { flats: 5, expected: '#FF9417' },
        { flats: 6, expected: '#FF1226' },
        { flats: 300, expected: '#FF1226' }
    ])('unitColor: $flats flats', ({ flats, expected }) => {
        expect(unitColor(flats)).toBe(expected);
    });

    it.each([
        { category: 'RESI', expected: '#2a598a' },
        { category: 'other', expected: '#ffffff' },
        { category: null, expected: '#ffffff' }
    ])('rqaColor: $category', ({ category, expected }) => {
        expect(rqaColor(category)).toBe(expected);
    });

    describe('placeLabels', () => {
        const sourcesOf = ({ sources }: RegistryAddress) => sources;
        const texts = (units: PlacedUnit[]) => placeLabels(units, sourcesOf).map(({ text }) => text);

        it.each<{ description: string; unit: Partial<RegistryUnit>; expected: [text: string, color: string][] }>([
            {
                description: 'ordinary house',
                unit: { levelsAreaM2: 121, builtYear: 1970, landAreaM2: 500.4 },
                expected: [['12 Rue A · PR RQA', '#ffffff'], ['120 m² 1970', '#c0ffc6'], ['500 m²', '#c59e9e']]
            },
            {
                description: 'apartment building with rooms and shops',
                unit: {
                    addresses: [fakeAddress('12 Rue A'), fakeAddress('14 Rue A', { sources: ['PR'] })],
                    flats: 6,
                    rentalRooms: 3,
                    otherSpaces: 2,
                    levels: 3,
                    builtYear: null,
                    useCode: 1541,
                    useDescription: 'Maison pour retraités',
                    approximate: true
                },
                expected: [
                    ['12 Rue A · PR RQA', '#ffffff'],
                    ['14 Rue A · PR', '#ffffff'],
                    ['Maison pour retraités | 1541', '#fae1ff'],
                    ['6+3', '#75c6ff'],
                    ['2', '#ffe641'],
                    ['3', '#ffa5ff'],
                    ['120 m² ?', '#c0ffc6'],
                    ['500 m²', '#c59e9e'],
                    ['*', '#ffcbcc']
                ]
            },
            {
                description: 'rooms without flat',
                unit: { flats: null, rentalRooms: 8, landAreaM2: null },
                expected: [['12 Rue A · PR RQA', '#ffffff'], ['0+8', '#75c6ff'], ['120 m² 1970', '#c0ffc6']]
            },
            {
                description: 'without the area of its levels: the value of its building',
                unit: { levelsAreaM2: null, landAreaM2: null },
                expected: [['12 Rue A · PR RQA', '#ffffff'], ['250000 $', '#c0ffc6']]
            },
            {
                description: 'without anything known',
                unit: {
                    addresses: [],
                    flats: null,
                    levels: null,
                    levelsAreaM2: null,
                    buildingValue: null,
                    landAreaM2: null,
                    useCode: null,
                    useDescription: null
                },
                expected: []
            }
        ])('$description', ({ unit, expected }) => {
            expect(placeLabels([placed(unit)], sourcesOf).map(({ text, color }) => [text, color])).toEqual(expected);
        });

        it.each([
            { postponed: { reason: null, revalidate: false }, expected: ['Postponed', '#cccccc'] },
            { postponed: { reason: 'Demolished', revalidate: false }, expected: ['Postponed: Demolished', '#cccccc'] },
            { postponed: { reason: 'Demolished', revalidate: true }, expected: ['To validate again: Demolished', '#ff8c00'] }
        ])('postponed units: once after their addresses, $expected', ({ postponed, expected }) => {
            const lines = placeLabels([placed({ postponed }), placed({ postponed }), placed()], sourcesOf);
            expect(lines.map(({ text, color }) => [text, color])).toEqual([['12 Rue A · PR RQA', '#ffffff'], expected]);
        });

        it('several units: their addresses only, once each, by civic number', () => {
            const units = ['100 Rue A', '12 Rue A', '12 Rue A'].map((address) => placed({ addresses: [fakeAddress(address)] }));
            expect(texts(units)).toEqual(['12 Rue A · PR RQA', '100 Rue A · PR RQA']);
        });

        it.each([
            { count: 5, expected: ['1 Rue A', '2 Rue A', '3 Rue A', '4 Rue A', '5 Rue A'] },
            { count: 1172, expected: ['1 Rue A', '2 Rue A', '3 Rue A', '4 Rue A', '5 Rue A', '+1167'] }
        ])('$count units with as many addresses', ({ count, expected }) => {
            expect(texts(Array.from({ length: count }, (_, i) => placed({ addresses: [fakeAddress(`${i + 1} Rue A`, { sources: [] })] })))).toEqual(expected);
        });
    });

    it.each<{ description: string; count: number; state?: Lot['state']; expected: string[] }>([
        { description: 'none', count: 0, expected: [] },
        { description: 'three', count: 3, expected: ['Proprio 1', 'Proprio 2', 'Proprio 3'] },
        { description: 'five', count: 5, expected: ['Proprio 1', 'Proprio 2', 'Proprio 3', '+2'] },
        { description: 'none, new lot', count: 0, state: 'new', expected: [] },
        { description: 'one, new lot', count: 1, state: 'new', expected: ['Proprio 1', '(2025)'] }
    ])('ownersLabel: $description', ({ count, state = 'current', expected }) => {
        const owners = Array.from({ length: count }, (_, i) => `Proprio ${i + 1}`);
        expect(ownersLabel(fakeLot({ owners, state }), 2025).map(({ text }) => text)).toEqual(expected);
    });

    it('ownersLabel: new lot, without the year of the owners', () => {
        const lot = fakeLot({ owners: ['Proprio 1'], state: 'new' });
        expect(ownersLabel(lot, null).map(({ text }) => text)).toEqual(['Proprio 1', '(?)']);
    });
});
