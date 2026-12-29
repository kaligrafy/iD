import { geoExtent, geoPointInPolygon, geoPolygonIntersectsPolygon, geoSphericalDistance } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import type { RqaPosition, UnitPosition } from './registry_moves';
import type { Lot, RegistryUnit, RqaPoint } from './registry_types';

/** Largest distance between units at the same place, in metres (chosen by us) */
const STACKED_DISTANCE_M = 1;

/** Unit where it is now, moved or not */
export type PlacedUnit = Omit<RegistryUnit, 'lon' | 'lat' | keyof UnitPosition> & UnitPosition;

/** RQA point where it is now, moved or not, whose id is the first of the ones of its addresses */
export type PlacedRqaPoint = Omit<RqaPoint, 'lon' | 'lat' | keyof RqaPosition> & RqaPosition & { id: string };

/** Units at the same place and what follows them, as they are before a gesture */
export interface LinkedPlace {
    units: PlacedUnit[];
    rqaPoints: PlacedRqaPoint[];
    /** Their OSM door, there or elsewhere in their lot */
    door?: osmNode;
}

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

/** Whether units are at the same place (see `STACKED_DISTANCE_M`) */
export function areStacked([first, ...others]: PlacedUnit[]): boolean {
    return others.every(({ loc }) => geoSphericalDistance(first.loc, loc) <= STACKED_DISTANCE_M);
}
