import type { Vec2 } from '../geo/vector';

/** Point of a unit of the property registry, and whether it is on its door, null when it was never checked */
export interface UnitPosition {
    loc: Vec2;
    aligned: boolean | null;
}

export interface UnitMove {
    id: string;
    from: UnitPosition;
    to: UnitPosition;
}

/** Save of the pending units. Until its answer, and after when it never comes, nobody knows what is saved for them:
 * they stay pending, even put back where they were. */
export interface UnitsSave {
    /** Positions to save */
    sent: Map<string, UnitPosition>;
    /** They are saved. A unit moved again since stays pending. */
    accept(): void;
    /** None of them is saved */
    refuse(): void;
}

export interface RegistryMoves {
    /** Position of a unit as the API sends it: a moved unit stays where it was moved */
    load(id: string, position: UnitPosition): void;
    /** Where a unit is now, moved or not, undefined when it is not loaded */
    position(id: string): UnitPosition | undefined;
    /** Put the units where they were after (`to`) or before (`from`) these moves */
    replay(moves: UnitMove[], side: 'from' | 'to'): void;
    /** Units which are not where they are saved, or may not be, with their position */
    pending(): Map<string, UnitPosition>;
    /** Start to save the pending units. One save at a time. */
    startSave(): UnitsSave;
}

const isSame = (a: UnitPosition, b: UnitPosition) => (
    a.loc[0] === b.loc[0] && a.loc[1] === b.loc[1] && a.aligned === b.aligned
);

/** Positions of the units of the property registry: saved, and moved but not saved yet */
export function createRegistryMoves(): RegistryMoves {
    const _saved = new Map<string, UnitPosition>();
    const _pending = new Map<string, UnitPosition>();
    /** Units sent without answer: `_saved` can be wrong */
    const _uncertain = new Set<string>();

    const positionOf = (id: string) => _pending.get(id) ?? _saved.get(id);

    function place(id: string, position: UnitPosition) {
        const saved = _saved.get(id);
        if (saved && isSame(saved, position) && !_uncertain.has(id)) _pending.delete(id);
        else _pending.set(id, position);
    }

    return {
        load(id, position) {
            const moved = _pending.get(id);
            _saved.set(id, position);
            if (moved) place(id, moved);
        },

        position: positionOf,

        replay(moves, side) {
            for (const move of moves) place(move.id, move[side]);
        },

        pending: () => new Map(_pending),

        startSave() {
            const sent = new Map(_pending);
            // Those of a former save without answer stay uncertain when this one is refused
            const ids = [...sent.keys()].filter((id) => !_uncertain.has(id));
            for (const id of ids) _uncertain.add(id);
            return {
                sent,
                accept() {
                    for (const [id, position] of sent) {
                        const now = positionOf(id)!;
                        _uncertain.delete(id);
                        _saved.set(id, position);
                        place(id, now);
                    }
                },
                refuse() {
                    for (const id of ids) {
                        _uncertain.delete(id);
                        place(id, positionOf(id)!);
                    }
                }
            };
        }
    };
}
