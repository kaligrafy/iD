import { isEqual } from 'es-toolkit';

import type { Vec2 } from '../geo/vector';
import type { Approximation } from './registry_approximation';
import type { RqaLink } from './registry_types';

/** Point of a unit of the property registry, whether it is on its door, null when it was never checked, and whether it
 * was separated by hand from its OSM door and whether it is approximate */
export interface UnitPosition extends Approximation {
    loc: Vec2;
    aligned: boolean | null;
    separated: boolean;
}

/** Point of RQA addresses, with what it follows once it was placed by hand, null where the RQA has it */
export interface RqaPosition {
    loc: Vec2;
    link: RqaLink | null;
}

export interface Move<P> {
    id: string;
    from: P;
    to: P;
}

/** Moves made by one gesture */
export interface LinkedMoves {
    units: Move<UnitPosition>[];
    rqaPoints: Move<RqaPosition>[];
}

/** Moves of several gestures, as the ones of a single one */
export const joinedMoves = (moves: LinkedMoves[]): LinkedMoves => ({
    units: moves.flatMap(({ units }) => units),
    rqaPoints: moves.flatMap(({ rqaPoints }) => rqaPoints)
});

/** Pending points kept from one page to the next one, with all the ids of each RQA point */
export interface KeptMoves {
    units: Move<UnitPosition>[];
    rqaPoints: (Move<RqaPosition> & { ids: string[] })[];
}

/** Save of the pending points. Until its answer, and after when it never comes, nobody knows what is saved for them:
 * they stay pending, even put back where they were. */
export interface PointsSave<P> {
    /** Positions to save */
    sent: Map<string, P>;
    /** They are saved. A point moved again since stays pending. */
    accept(): void;
    /** None of them is saved */
    refuse(): void;
}

export interface RegistryMoves<P> {
    /** Position of a point as the API sends it: a moved point stays where it was moved */
    load(id: string, position: P): void;
    /** Where a point is now, moved or not, undefined when it is not loaded */
    position(id: string): P | undefined;
    /** Put the points where they were after (`to`) or before (`from`) these moves */
    replay(moves: Move<P>[], side: 'from' | 'to'): void;
    /** Whether a point is one of `pending` */
    isPending(id: string): boolean;
    /** Points which are not where they are saved, or may not be, with their position */
    pending(): Map<string, P>;
    /** Moves of the pending points, from where they are saved */
    pendingMoves(): Move<P>[];
    /** Start to save the pending points. One save at a time. */
    startSave(): PointsSave<P>;
}

/** Positions of the units of the property registry, or of the RQA points: saved, and moved but not saved yet */
export function createRegistryMoves<P extends UnitPosition | RqaPosition>(): RegistryMoves<P> {
    const _saved = new Map<string, P>();
    const _pending = new Map<string, P>();
    /** Points sent without answer: `_saved` can be wrong */
    const _uncertain = new Set<string>();

    const positionOf = (id: string) => _pending.get(id) ?? _saved.get(id);

    function place(id: string, position: P) {
        const saved = _saved.get(id);
        if (isEqual(saved, position) && !_uncertain.has(id)) _pending.delete(id);
        else _pending.set(id, position);
    }

    return {
        load(id, position) {
            const moved = _pending.get(id);
            _saved.set(id, position);
            // Kept by an older page, it can have less than the position now has
            if (moved) place(id, { ...position, ...moved });
        },

        position: positionOf,

        replay(moves, side) {
            for (const move of moves) place(move.id, move[side]);
        },

        isPending: (id) => _pending.has(id),
        pending: () => new Map(_pending),
        pendingMoves: () => [..._pending].map(([id, to]) => ({ id, from: _saved.get(id)!, to })),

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
