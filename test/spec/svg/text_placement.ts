import { LINE_HEIGHT, placeTexts, type TextBlock, type TextPosition } from '../../../modules/svg/text_placement';

describe('svg/text_placement', () => {
    const at = (x: number, top = 0): TextPosition => ({ x, top, anchor: 'start' });
    const block = (id: string, positions: TextPosition[], texts = ['12 Rue A']): TextBlock => ({
        id,
        className: 'any',
        lines: texts.map((text) => ({ text, color: '#ffffff' })),
        positions
    });
    const placed = (blocks: TextBlock[], obstacles = [{ minX: 0, minY: 0, maxX: 5, maxY: 5 }]) => (
        placeTexts(blocks, obstacles).map(({ id, position }) => [id, position])
    );

    it('takes the first position which is not on another text nor on an obstacle', () => {
        expect(placed([
            block('a', [at(0), at(10)]),
            block('b', [at(20), at(10, LINE_HEIGHT + 1)]),
            block('c', [at(500)])
        ])).toEqual([['a', at(10)], ['b', at(10, LINE_HEIGHT + 1)], ['c', at(500)]]);
    });

    it('leaves out a text without room, whose place stays free', () => {
        expect(placed([
            block('a', [at(10)]),
            block('b', [at(12)], ['1', '2', '3']),
            block('c', [at(10, LINE_HEIGHT + 1)])
        ])).toEqual([['a', at(10)], ['c', at(10, LINE_HEIGHT + 1)]]);
    });

    it('writes a required text at its best position when it has no room', () => {
        const onObstacle = [at(0), at(2)];
        expect(placed([{ ...block('a', onObstacle), isRequired: true }, block('b', onObstacle)])).toEqual([['a', at(0)]]);
    });

    it('leaves out a text without line', () => {
        expect(placed([block('a', [at(10)], [])])).toEqual([]);
    });

    it.each<{ anchor: TextPosition['anchor']; x: number; isFree: boolean }>([
        { anchor: 'start', x: 101, isFree: true },
        { anchor: 'middle', x: 101, isFree: false },
        { anchor: 'end', x: 101, isFree: false },
        { anchor: 'start', x: 79, isFree: false },
        { anchor: 'middle', x: 79, isFree: false },
        { anchor: 'end', x: 79, isFree: true }
    ])('has its $anchor at $x', ({ anchor, x, isFree }) => {
        const obstacle = { minX: 80, minY: 0, maxX: 100, maxY: 5 };
        expect(placed([block('a', [{ x, top: 0, anchor }], ['12 Rue de la Montagne'])], [obstacle])).toHaveLength(isFree ? 1 : 0);
    });
});
