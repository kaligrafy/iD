import { createRegistryMoves, type RegistryMoves, type RqaPosition, type UnitPosition } from '../../../modules/core/registry_moves';

const ORIGINAL: UnitPosition = { loc: [-73.745, 45.535], aligned: null, separated: false, approximate: false };
const DOOR: UnitPosition = { loc: [-73.7451, 45.5351], aligned: true, separated: false, approximate: false };
const OTHER_DOOR: UnitPosition = { loc: [-73.7452, 45.5352], aligned: true, separated: false, approximate: false };

describe('core/registry_moves', () => {
    let moves: RegistryMoves<UnitPosition>;
    const toDoor = { id: 'a', from: ORIGINAL, to: DOOR };

    beforeEach(() => {
        moves = createRegistryMoves<UnitPosition>();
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

    it.each([
        { description: 'aligned', change: { aligned: true } },
        { description: 'separated', change: { separated: true } }
    ])('has a unit $description without moving pending', ({ change }) => {
        const to = { ...ORIGINAL, ...change };
        moves.replay([{ id: 'a', from: ORIGINAL, to }], 'to');
        expect(pending()).toEqual([['a', to]]);
    });

    it('has an RQA point pending until it is back with the same link', () => {
        const link = { unitId: 'a', lot: '1', osmNodeId: 1 };
        const linked = (osmNodeId: number): RqaPosition => ({ loc: DOOR.loc, link: { ...link, osmNodeId } });
        const rqaMoves = createRegistryMoves<RqaPosition>();
        rqaMoves.load('r', linked(1));
        rqaMoves.replay([{ id: 'r', from: linked(1), to: linked(2) }], 'to');
        expect([...rqaMoves.pending()]).toEqual([['r', linked(2)]]);
        rqaMoves.replay([{ id: 'r', from: linked(2), to: linked(1) }], 'to');
        expect([...rqaMoves.pending()]).toEqual([]);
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
