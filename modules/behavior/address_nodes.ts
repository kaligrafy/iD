import { partition } from 'es-toolkit';

import type { Action } from '../core/history';
import { accuracyTags } from '../core/registry_approximation';
import { roundedLoc } from '../core/registry_doors';
import { lotExtent, shapeContains, STACKED_DISTANCE_M, type PlacedUnit } from '../core/registry_lots';
import { joinedMoves, type LinkedMoves } from '../core/registry_moves';
import type { Lot } from '../core/registry_types';
import { geoMetersToLat, geoMetersToLon, geoSphericalDistance } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import { services } from '../services';
import { addressAction } from './missing_address';
import { doorsIn } from './registry_links';

/** OSM nodes of the addresses of a same place, each one on its own (fork) */

/** Distance between the nodes made for the addresses of a same place, in metres: a little more than the one under which
 * units are at the same place, each one following its own node */
const SPACING_M = STACKED_DISTANCE_M + 0.1;

/** Largest number of nodes on each side of a place, in a row or in a column (chosen by us) */
const MAX_BESIDE = 10;

/** 1, -1, 2, -2, etc. up to `MAX_BESIDE` */
const STEPS = Array.from({ length: MAX_BESIDE }, (_, i) => [i + 1, -i - 1]).flat();

/** Address on its node: an existing one, or else a new one */
export interface AddressNode {
    tags: Tags;
    loc: Vec2;
    door?: osmNode;
    /** Units of this address */
    units: PlacedUnit[];
}

/** Where the nodes of the addresses of a place go */
export interface AddressPlace {
    loc: Vec2;
    /** Existing node there, for the first address */
    door?: osmNode;
    lot?: Lot;
}

/** Free locations beside a place, in its lot as far as possible: in its column, to the south then to the north, then in
 * the next columns */
function locsBeside(context: iD.Context, { loc, lot }: AddressPlace, count: number, taken: Vec2[]): Vec2[] {
    const [lon, lat] = loc;
    const occupied = [loc, ...taken, ...(lot ? doorsIn(context, lotExtent(lot)).map((node) => node.loc) : [])];
    const southFirst = STEPS.toSorted((a, b) => Number(a > 0) - Number(b > 0));
    const beside = [0, ...STEPS].flatMap((column) => (column ? [0, ...southFirst] : southFirst).map((row): Vec2 => roundedLoc([
        lon + geoMetersToLon(column * SPACING_M, lat),
        lat + geoMetersToLat(row * SPACING_M)
    ]))).filter((place) => occupied.every((other) => geoSphericalDistance(place, other) > STACKED_DISTANCE_M));
    return partition(beside, (place) => !lot || shapeContains(lot.shape, place)).flat().slice(0, count);
}

/**
 * Put each address of a place on its own node: the first one there, the others beside it. The units go with the node of
 * their number, one on each node when several ones have it, and the ones of another number stay there. Each node has the
 * accuracy of its units, or else of all of them.
 * @param context The iD application context
 * @param addresses Tags of the addresses
 * @param units Units at this place
 * @param place Where they go
 * @param taken Locations of other nodes made by the same edit
 */
export function separatedNodes(
    context: iD.Context,
    addresses: Tags[],
    units: PlacedUnit[],
    place: AddressPlace,
    taken: Vec2[] = []
): AddressNode[] {
    const locs = [place.loc, ...locsBeside(context, place, addresses.length - 1, taken)];
    const nodes = addresses.map((tags, i): AddressNode => ({ tags, loc: locs[i], door: i ? undefined : place.door, units: [] }));
    for (const unit of units) {
        const own = nodes.filter(({ tags }) => unit.civic !== null && unit.civic === tags['addr:housenumber']);
        const [node = nodes[0]] = own.toSorted((a, b) => a.units.length - b.units.length);
        node.units.push(unit);
    }
    return nodes.map((node) => (
        { ...node, tags: { ...node.tags, ...accuracyTags(node.units.length ? node.units : units) } }
    ));
}

/** Edits of OSM making these nodes, or adding the address to an existing one */
export const addressNodesActions = (nodes: AddressNode[]): Action[] => (
    nodes.map(({ tags, loc, door }) => addressAction(tags, loc, door))
);

/** Moves of the units to these nodes */
export function movesToNodes(nodes: AddressNode[]): LinkedMoves {
    const moves = nodes.filter(({ units }) => units.length)
        .map(({ units, loc }) => services.addressValidation.movesTo({ units, rqaPoints: [] }, loc, { separated: false }));
    return joinedMoves(moves);
}
