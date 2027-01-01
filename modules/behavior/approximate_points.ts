import { omit } from 'es-toolkit';

import { actionChangeTags } from '../actions/change_tags';
import type { coreDifference } from '../core/difference';
import { t } from '../core/localizer';
import { accuracyTags, ACCURACY_TAG, approximationOf, type Approximation } from '../core/registry_approximation';
import { isSamePoint } from '../core/registry_doors';
import { positionOf, type DecidedPlace, type PlacedUnit } from '../core/registry_lots';
import type { LinkedMoves } from '../core/registry_moves';
import type { Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import { addToMoves, areMovesPerformed, performMoves } from './address_points';
import { isAddressDoor, placeDoor, placesOfDoor } from './registry_links';

/** Approximate points of the property registry units (fork), with the same distance in the tag of their OSM address */

/** Whether units can be approximate: not with an older API, which would not save it */
export const canBeApproximate = (units: PlacedUnit[]): boolean => (
    units.length > 0 && units.every(({ maxErrorM }) => maxErrorM !== undefined)
);

/** Point of a place which can be approximate, with its approximation now: the one of its units, or else of its OSM address.
 * Undefined when it has neither, and when its units cannot be approximate. */
export function approximablePoint({ units, door }: DecidedPlace): (Approximation & { loc: Vec2 }) | undefined {
    if (units.length) return canBeApproximate(units) ? units[0] : undefined;
    return door && { loc: door.loc, ...approximationOf(door.tags) };
}

/** Moves giving this approximation to units, which are then on their door, or as near as it can be known */
const approximationMoves = (units: PlacedUnit[], approximation: Approximation): LinkedMoves => ({
    units: units.map((unit) => ({
        id: unit.id,
        from: positionOf(unit),
        to: { ...positionOf(unit), ...approximation, aligned: true }
    })),
    rqaPoints: []
});

/** Tags of a door with this approximation instead of its own */
const withAccuracy = (tags: Tags, approximation: Approximation): Tags => ({ ...omit(tags, [ACCURACY_TAG]), ...accuracyTags([approximation]) });

/**
 * Tell that the point of a place is approximate, or no longer, as one step of the edits of iD: for units, with the tag of
 * their OSM address when they are on it, and without unit, in this tag only.
 * @param maxErrorM Largest distance to the right point, in metres, null when the point is not approximate
 */
export function setMaxError(context: iD.Context, { units, door: osmAddress }: Pick<DecidedPlace, 'units' | 'door'>, maxErrorM: number | null) {
    const approximation = { approximate: maxErrorM !== null, maxErrorM };
    const annotation = t(`address_validation.approximate.annotation.${approximation.approximate ? 'set' : 'unset'}`);
    if (!units.length) {
        if (osmAddress) context.perform(actionChangeTags(osmAddress.id, withAccuracy(osmAddress.tags, approximation)), annotation);
        return;
    }
    const door = placeDoor(context, units);
    const isOnAddress = door && isSamePoint(door.loc, units[0].loc) && isAddressDoor(context, door);
    const tags = withAccuracy(door?.tags ?? {}, approximation);
    const isTagged = !isOnAddress || door.tags[ACCURACY_TAG] === tags[ACCURACY_TAG];
    performMoves(context, approximationMoves(units, approximation), {
        action: isTagged ? undefined : actionChangeTags(door.id, tags),
        annotation
    });
}

/**
 * Behavior giving to the units on an OSM address the distance typed in its `accuracy:meters` tag (fork), in the same step
 * to undo. Without the tag, they are no longer approximate.
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorFollowAccuracy(context: iD.Context) {
    /** Whether the next change only goes to another step: its moves are replayed with it */
    let _isReplayed = false;

    function follow(difference?: ReturnType<typeof coreDifference>) {
        const isEdit = !_isReplayed && difference && !areMovesPerformed(context);
        _isReplayed = false;
        if (!isEdit) return;
        const changes = Object.values(difference.changes()) as { base?: osmNode; head?: osmNode }[];
        for (const { base, head } of changes) {
            if (!base || !head || base.tags[ACCURACY_TAG] === head.tags[ACCURACY_TAG]) continue;
            if (!isAddressDoor(context, head)) continue;
            const units = placesOfDoor(context, head).flatMap((place) => place.units).filter(({ loc }) => isSamePoint(loc, head.loc));
            if (canBeApproximate(units)) addToMoves(context, approximationMoves(units, approximationOf(head.tags)));
        }
    }

    return () => {
        context.history()
            .on('undone.follow-accuracy', () => { _isReplayed = true; })
            .on('redone.follow-accuracy', () => { _isReplayed = true; })
            .on('change.follow-accuracy', follow);
    };
}
