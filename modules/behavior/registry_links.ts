import { unionBy } from 'es-toolkit';

import { civicOf, isDoor, isSamePoint, sharedCivic } from '../core/registry_doors';
import { lotExtent, positionOf, shapeContains, type LinkedPlace, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import type { LinkedMoves } from '../core/registry_moves';
import type { Lot } from '../core/registry_types';
import { geoChooseEdge, geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { QAItem, type osmNode, type OsmEntity } from '../osm';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';

/** Links of the property registry units with the doors of OSM (fork), found again each time from their lot, civic number
 * and location: only the units separated by hand are saved */

/** Margin to search the points at a location, in metres: more than the last decimal of the coordinates of OSM */
const SAME_POINT_MARGIN_M = 0.1;

/** Data of an element of iD taking the mouse: empty, or the OSM node or way there with the ends of its segment. The areas
 * have the OSM element itself, with its type. */
export interface TouchTarget {
    type?: string;
    properties?: { target?: boolean; entity?: OsmEntity; nodes?: osmNode[] };
}

const isNode = (entity: OsmEntity): entity is osmNode => entity.type === 'node';

/** Doors of OSM in an extent, as edited in iD */
export function doorsIn(context: iD.Context, extent: geoExtent): osmNode[] {
    return context.history().intersects(extent)
        .filter((entity: OsmEntity): entity is osmNode => isDoorNode(context, entity));
}

const around = (loc: Vec2) => new geoExtent(loc).padByMeters(SAME_POINT_MARGIN_M);

/** Whether the OSM data of a lot is loaded: its corners and its center, a tile being far larger than a house lot */
export function isOsmLoaded(context: iD.Context, lot: Lot): boolean {
    const extent = lotExtent(lot);
    return [...extent.polygon(), extent.center()].every((loc) => context.connection().isDataLoaded(loc));
}

/** Whether the OSM data of a lot is loaded (see `isOsmLoaded`), or the one at a location of a huge lot, e.g. a golf course,
 * which is seldom all loaded. The data up to this distance, in metres, is then asked for: the map only loads its view. */
export function isOsmLoadedIn(context: iD.Context, lot: Lot, loc: Vec2, meters: number): boolean {
    if (isOsmLoaded(context, lot)) return true;
    const around = new geoExtent(loc).padByMeters(meters);
    const { isDataLoaded } = context.connection();
    if (around.contains(lotExtent(lot)) || !isDataLoaded(loc)) return false;
    for (const corner of around.polygon().slice(1)) if (!isDataLoaded(corner)) context.loadTileAtLoc(corner);
    return true;
}

/** Door at exactly this location */
export function doorAt(context: iD.Context, loc: Vec2): osmNode | undefined {
    return doorsIn(context, around(loc)).find((node) => isSamePoint(node.loc, loc));
}

/** Door of units at the same place: the one at the same point, or else the only one of their lot with an address, when it
 * has their civic number and the lot has no other place of units */
function doorOf(
    context: iD.Context,
    units: PlacedUnit[],
    lotPlace: { lot: Lot; units: PlacedUnit[] } | undefined
): osmNode | undefined {
    if (units.some(({ separated }) => separated)) return undefined;
    const [{ loc }] = units;
    const door = doorAt(context, loc);
    const civic = lotPlace && sharedCivic(lotPlace.units);
    if (door || !civic || !isOsmLoaded(context, lotPlace.lot)) return door;
    const { lot } = lotPlace;
    const [only, ...others] = doorsIn(context, lotExtent(lot))
        .filter((node) => node.tags['addr:housenumber'] && shapeContains(lot.shape, node.loc));
    return only && !others.length && civicOf(only.tags['addr:housenumber']) === civic ? only : undefined;
}

/** Lot of units at the same place, as in `lotPlace`: undefined too when they are on their door in the lot of other units */
export function lotPlaceOf(units: PlacedUnit[]) {
    const lotPlace = services.addressValidation.lotPlace(units[0].loc);
    return lotPlace?.units.some(({ id }) => id === units[0].id) ? lotPlace : undefined;
}

/** Door of the units at the same place in a view of the map, or in the panel */
export function placeDoor(context: iD.Context, units: PlacedUnit[]): osmNode | undefined {
    return doorOf(context, units, lotPlaceOf(units));
}

/** What a click on something of the map selects (fork): the door of the units, instead of them or of the RQA point following
 * them, and anything else as it is */
export function doorInstead<T>(context: iD.Context, datum: T): T | osmNode {
    if (!(datum instanceof QAItem) || datum.service !== 'addressValidation') return datum;
    const { units } = datum as unknown as RegistryItem;
    return (units.length ? placeDoor(context, units) : undefined) ?? datum;
}

/** Units of a place, with the others at less than 1 m in their lot when it has only them, and what follows them */
export function linkedPlace(context: iD.Context, placeUnits: PlacedUnit[]): LinkedPlace {
    const service = services.addressValidation;
    const lotPlace = lotPlaceOf(placeUnits);
    const units = unionBy(placeUnits, lotPlace?.units ?? [], ({ id }) => id);
    return { units, rqaPoints: service.rqaPointsOf(units), door: doorOf(context, units, lotPlace) };
}

/** Whether an OSM element is a door (see `isDoor`) */
export function isDoorNode(context: iD.Context, entity: OsmEntity): entity is osmNode {
    return isNode(entity) && isDoor(context.graph(), entity);
}

/** Whether a node is a door with an address: neither a shop nor the end of an address interpolation line */
export function isAddressDoor(context: iD.Context, entity: OsmEntity): entity is osmNode {
    return Boolean(entity.tags['addr:housenumber']) && isDoorNode(context, entity);
}

/** Places whose door is this node: the one at its point, and the one of its lot */
export function placesOfDoor(context: iD.Context, node: OsmEntity): LinkedPlace[] {
    if (!isDoorNode(context, node)) return [];
    const service = services.addressValidation;
    const here = service.units(around(node.loc)).filter(({ loc }) => isSamePoint(loc, node.loc));
    const inLot = service.lotPlace(node.loc)?.units ?? [];
    const isHere = inLot.some(({ id }) => here.some((unit) => unit.id === id));
    return [here, isHere ? [] : inLot]
        .filter((units) => units.length)
        .map((units) => linkedPlace(context, units))
        .filter(({ door }) => door?.id === node.id);
}

/** RQA points at a door which follow no unit */
export function rqaPointsAloneAt(context: iD.Context, node: OsmEntity): PlacedRqaPoint[] {
    if (!isDoorNode(context, node)) return [];
    const service = services.addressValidation;
    return service.rqaPoints(around(node.loc)).filter((point) => isSamePoint(point.loc, node.loc) && service.isAlone(point));
}

/** Moves separating the units of these places from their door, without moving them */
export function separation(places: LinkedPlace[]): LinkedMoves {
    const units = places.flatMap((place) => place.units).map((unit) => {
        const from = positionOf(unit);
        return { id: unit.id, from, to: { ...from, separated: true } };
    });
    return { units, rqaPoints: [] };
}

/** Door on which iD says the mouse is */
export function doorUnder(context: iD.Context, { properties }: TouchTarget): osmNode | undefined {
    const entity = properties?.target ? properties.entity : undefined;
    return entity && isDoorNode(context, entity) ? entity : undefined;
}

/** Where a point dragged on this target goes, as an OSM node does in iD (`doMove` of `modes/drag_node.js`): to the node or
 * the way under the mouse */
export function snappedLoc(context: iD.Context, { properties }: TouchTarget): Vec2 | undefined {
    if (!properties?.target) return undefined;
    const { entity, nodes } = properties;
    if (entity && isNode(entity)) return entity.loc;
    return nodes && geoChooseEdge(nodes, context.map().mouse(), context.projection)?.loc;
}

/** Whether a door can be moved alone: on a building, it would deform it */
export function isMovable(context: iD.Context, door: osmNode): boolean {
    return !context.graph().parentWays(door).length;
}
