import { createRegistryMoves, type RegistryMoves, type UnitPosition } from '../../../modules/core/registry_moves';

const ORIGINAL: UnitPosition = { loc: [-73.745, 45.535], aligned: null };
const DOOR: UnitPosition = { loc: [-73.7451, 45.5351], aligned: true };
const OTHER_DOOR: UnitPosition = { loc: [-73.7452, 45.5352], aligned: true };

describe('core/registry_moves', () => {
    let moves: RegistryMoves;
    const toDoor = { id: 'a', from: ORIGINAL, to: DOOR };

    beforeEach(() => {
        moves = createRegistryMoves();
        moves.load('a', ORIGINAL);
        moves.load('b', ORIGINAL);
    });

    const pending = () => [...moves.pending()];

    it('has no position for an unknown unit', () => {
        expect(moves.position('unknown')).toBeUndefined();
        expect(moves.position('a')).toEqual(ORIGINAL);
    });

    it('has the moved units pending until they are back where they were', () => {
        moves.replay([toDoor], 'to');
        expect(moves.position('a')).toEqual(DOOR);
        expect(pending()).toEqual([['a', DOOR]]);
        moves.replay([toDoor], 'from');
        expect(moves.position('a')).toEqual(ORIGINAL);
        expect(pending()).toEqual([]);
    });

    it('has a unit aligned without moving pending', () => {
        const aligned = { ...ORIGINAL, aligned: true };
        moves.replay([{ id: 'a', from: ORIGINAL, to: aligned }], 'to');
        expect(pending()).toEqual([['a', aligned]]);
    });

    it('has an undone move pending again once it was saved, with the previous value', () => {
        moves.replay([toDoor], 'to');
        const save = moves.startSave();
        expect([...save.sent]).toEqual([['a', DOOR]]);
        save.accept();
        expect(pending()).toEqual([]);
        moves.replay([toDoor], 'from');
        expect(pending()).toEqual([['a', ORIGINAL]]);
    });

    it('keeps the second move of a unit pending when the first one is saved', () => {
        moves.replay([toDoor], 'to');
        const save = moves.startSave();
        moves.replay([{ id: 'a', from: DOOR, to: OTHER_DOOR }], 'to');
        save.accept();
        expect(pending()).toEqual([['a', OTHER_DOOR]]);
    });

    it('has a unit put back while its move is saved pending', () => {
        moves.replay([toDoor], 'to');
        const save = moves.startSave();
        moves.replay([toDoor], 'from');
        expect(pending()).toEqual([['a', ORIGINAL]]);
        save.accept();
        expect(pending()).toEqual([['a', ORIGINAL]]);
    });

    it('has nothing pending when the save of a move undone since is refused', () => {
        moves.replay([toDoor], 'to');
        const save = moves.startSave();
        moves.replay([toDoor], 'from');
        save.refuse();
        expect(pending()).toEqual([]);
    });

    it('keeps a unit put back pending while nobody knows whether its move was saved', () => {
        moves.replay([toDoor], 'to');
        moves.startSave();
        moves.replay([toDoor], 'from');
        expect(pending()).toEqual([['a', ORIGINAL]]);
        moves.startSave().refuse();
        expect(pending()).toEqual([['a', ORIGINAL]]);
        moves.startSave().accept();
        expect(pending()).toEqual([]);
    });

    it('keeps the moved units where they are when they are loaded again, not the others', () => {
        moves.replay([toDoor], 'to');
        moves.load('a', ORIGINAL);
        moves.load('b', OTHER_DOOR);
        expect(moves.position('a')).toEqual(DOOR);
        expect(moves.position('b')).toEqual(OTHER_DOOR);
        expect(pending()).toEqual([['a', DOOR]]);
    });
});
