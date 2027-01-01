import { geoMetersToLon, geoSphericalDistance } from '../geo';
import { geoVecInterp, type Vec2 } from '../geo/vector';
import type { Lot } from './registry_types';

/** Approximate points of the property registry (fork), e.g. of a building whose door is not visible: each one has the
 * largest distance to the right point, kept in a tag of its OSM address too */

/** OSM tag with the largest distance to the right point, in metres */
export const ACCURACY_TAG = 'accuracy:meters';

/** Largest distance accepted, in metres: the largest one of the property registry */
export const MAX_ERROR_M = 1_000_000;

/** Whether a point is approximate, with the largest distance to the right one */
export interface Approximation {
    approximate: boolean;
    /** In metres, null when it is not known or when the point is not approximate, undefined with an API older than it */
    maxErrorM?: number | null;
}

const DISTANCE = /^\d+(\.\d+)?$/;

/** Approximation of the point of an OSM address: a value which is not a distance does not tell which one it is */
export function approximationOf(tags: Tags): Approximation {
    const value = tags[ACCURACY_TAG]?.trim();
    if (!value) return { approximate: false, maxErrorM: null };
    const meters = DISTANCE.test(value) ? Math.ceil(Number(value)) : 0;
    return { approximate: true, maxErrorM: meters > 0 && meters <= MAX_ERROR_M ? meters : null };
}

/** Tag of the OSM address of points at the same place: none when they are not approximate, or without distance */
export function accuracyTags(points: Approximation[]): Tags {
    const meters = Math.max(...points.map(({ approximate, maxErrorM }) => (approximate && maxErrorM) || 0), 0);
    return meters ? { [ACCURACY_TAG]: String(meters) } : {};
}

/** Distance between two locations in whole metres, rounded up, 1 at least */
export const errorBetween = (from: Vec2, to: Vec2): number => Math.max(1, Math.ceil(geoSphericalDistance(from, to)));

/** Location at this distance from another one, in the direction of a third one: to the east when they are the same */
export function locAtDistance(from: Vec2, towards: Vec2, meters: number): Vec2 {
    const distance = geoSphericalDistance(from, towards);
    return distance ? geoVecInterp(from, towards, meters / distance) : [from[0] + geoMetersToLon(meters, from[1]), from[1]];
}

/** Point of the outline of a lot which is the farthest from a location: always one of its corners */
export function farthestCorner(lot: Lot, loc: Vec2): Vec2 {
    return lot.shape.flatMap(([outline]) => outline).reduce((farthest, corner) => (
        geoSphericalDistance(loc, corner) > geoSphericalDistance(loc, farthest) ? corner : farthest
    ));
}
