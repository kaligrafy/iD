import RBush, { type BBox } from 'rbush';

/** Height of a line of text, in pixels */
export const LINE_HEIGHT = 13;

/** Average width of a character, in pixels: measuring each text would be slower than drawing them */
const CHARACTER_WIDTH = 6;

export interface Line {
    text: string;
    color: string;
}

/** Position of lines of text: the top of the first one, and where their `anchor` is */
export interface TextPosition {
    x: number;
    top: number;
    anchor: 'start' | 'middle' | 'end';
}

/** Lines of text with the positions they can have, the best one first */
export interface TextBlock {
    id: string;
    className: string;
    /** Opaque by default */
    opacity?: number;
    lines: Line[];
    positions: TextPosition[];
    /** Whether it is written even without room, at its best position */
    isRequired?: boolean;
}

export type PlacedText = Omit<TextBlock, 'positions' | 'isRequired'> & { position: TextPosition };

function textBox(lines: Line[], { x, top, anchor }: TextPosition): BBox {
    const width = CHARACTER_WIDTH * Math.max(...lines.map(({ text }) => text.length));
    const left = x - { start: 0, middle: width / 2, end: width }[anchor];
    return { minX: left, minY: top, maxX: left + width, maxY: top + lines.length * LINE_HEIGHT };
}

/**
 * Place texts where they hide neither each other nor an obstacle.
 * @param blocks Texts, the most important ones first
 * @param obstacles What cannot be hidden, in pixels
 * @returns The texts with some room: the others need a closer zoom
 */
export function placeTexts(blocks: TextBlock[], obstacles: BBox[]): PlacedText[] {
    const taken = new RBush<BBox>().load(obstacles);
    return blocks.filter(({ lines }) => lines.length).flatMap(({ positions, isRequired, ...block }) => {
        const free = positions.find((candidate) => !taken.collides(textBox(block.lines, candidate)));
        const position = free ?? (isRequired ? positions[0] : undefined);
        if (!position) return [];
        taken.insert(textBox(block.lines, position));
        return [{ ...block, position }];
    });
}
