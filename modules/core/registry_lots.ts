import { isEqual } from 'es-toolkit';

import { geoExtent, geoPointInPolygon, geoPolygonIntersectsPolygon, geoSphericalDistance } from '../geo';
import { geoVecProject, type Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import type { RqaPosition, UnitPosition } from './registry_moves';
import type { Lot, RegistryUnit, RqaPoint } from './registry_types';

/** Largest distance between units at the same place, in metres (chosen by us) */
export const STACKED_DISTANCE_M = 1;

/** Largest gap between two lots with a common limit, in degrees: about 30 cm. The API takes 1e-6 between the lots of the
 * cadastre, and gives each one with a shape simplified by up to as much. */
const MAX_LIMIT_GAP = 3e-6;

/** Unit where it is now, moved or not */
export type PlacedUnit = Omit<RegistryUnit, 'lon' | 'lat' | keyof UnitPosition> & UnitPosition;

/** Point of a unit, without what does not move with it */
export const positionOf = ({ loc, aligned, separated, approximate, maxErrorM }: UnitPosition): UnitPosition => (
    { loc, aligned, separated, approximate, maxErrorM }
);

/** RQA point where it is now, moved or not, whose id is the first of the ones of its addresses */
export type PlacedRqaPoint = Omit<RqaPoint, 'lon' | 'lat' | keyof RqaPosition> & RqaPosition & { id: string };

/** Units at the same place and what follows them, as they are before a gesture */
export interface LinkedPlace {
    units: PlacedUnit[];
    rqaPoints: PlacedRqaPoint[];
    /** Their OSM door, there or elsewhere in their lot */
    door?: osmNode;
}

/** What a decision by hand is taken on: units at the same place and RQA points, with their OSM address when there is no
 * unit, e.g. for a station the property registry does not have */
export type DecidedPlace = Pick<LinkedPlace, 'units' | 'rqaPoints' | 'door'>;

/** Units to place with a click in a lot, or why none is: the lots or the units there are not loaded yet, the click is
 * in no lot, the lot has no unit, or its units are not all at the same place */
export type LotClick =
    | { units: PlacedUnit[] }
    | { blocker: 'not_loaded' | 'outside_lots' | 'no_unit' | 'several_places' };

export const lotExtent = (lot: Lot) => lot.shape.reduce(
    (extent, [outline]) => outline.reduce((sum, loc) => sum.extend(loc), extent),
    new geoExtent()
);

/** Whether a location is in a shape (coordinates of a GeoJSON MultiPolygon), not in one of its holes */
export function shapeContains(shape: Vec2[][][], loc: Vec2): boolean {
    return shape.some(([outline, ...holes]) => (
        geoPointInPolygon(loc, outline) && !holes.some((hole) => geoPointInPolygon(loc, hole))
    ));
}

/** Whether a part of a lot is in an extent, its holes included */
export function lotIntersects(lot: Lot, extent: geoExtent): boolean {
    const corners = extent.polygon();
    return lot.shape.some(([outline]) => (
        extent.contains(outline[0]) || geoPolygonIntersectsPolygon(outline, corners, true)
    ));
}

/** Whether a corner of a lot is on the outline of another one */
const hasCornerOn = (lot: Lot, other: Lot) => lot.shape.some(([outline]) => outline.some((corner) => (
    other.shape.some(([otherOutline]) => geoVecProject(corner, otherOutline)!.distance <= MAX_LIMIT_GAP)
)));

/** Whether two existing lots have a common limit and the same owners, all of them */
export function areNeighboursOfSameOwners(lot: Lot, other: Lot): boolean {
    return lot.number !== other.number && lot.state !== 'gone' && other.state !== 'gone'
        && lot.owners.length > 0 && isEqual([...lot.owners].sort(), [...other.owners].sort())
        && (hasCornerOn(lot, other) || hasCornerOn(other, lot));
}

/** Whether units are at the same place (see `STACKED_DISTANCE_M`) */
export function areStacked([first, ...others]: PlacedUnit[]): boolean {
    return others.every(({ loc }) => geoSphericalDistance(first.loc, loc) <= STACKED_DISTANCE_M);
}
