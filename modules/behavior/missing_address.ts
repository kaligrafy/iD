import { unionBy } from 'es-toolkit';

import { actionAddEntity } from '../actions/add_entity';
import { actionChangeTags } from '../actions/change_tags';
import type { Action } from '../core/history';
import { isInterpolationEnd, roundedLoc } from '../core/registry_doors';
import { lotExtent, shapeContains, type LinkedPlace, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import type { Lot } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { osmNode, type OsmEntity } from '../osm';
import { services } from '../services';
import { addressSourcesAround, type SourcesOf } from './address_sources';
import { isOsmLoaded } from './registry_links';

/** Whether a lot has an OSM element with an address: a node, or a building with its center or a corner there */
function hasOsmAddress(context: iD.Context, lot: Lot): boolean {
    const graph = context.graph();
    return context.history().intersects(lotExtent(lot)).some((entity: OsmEntity) => {
        if (!entity.tags['addr:housenumber'] || isInterpolationEnd(graph, entity)) return false;
        const corners = entity.type === 'way' ? graph.childNodes(entity).map(({ loc }) => loc) : [];
        return [entity.extent(graph).center(), ...corners].some((loc) => shapeContains(lot.shape, loc));
    });
}

/**
 * Whether none of the addresses of units at the same place is in OSM. When their street is not a combined one, any address
 * in their lot is taken as theirs. False when it is not known: without civic number, or before the OSM data is loaded.
 * @param context The iD application context
 * @param units Units at the same place
 * @param sourcesOf Sources of the addresses around
 */
export function areMissingInOsm(context: iD.Context, units: PlacedUnit[], sourcesOf: SourcesOf): boolean {
    const [{ loc }] = units;
    const addresses = units.flatMap((unit) => unit.addresses).filter(({ civics }) => civics.length);
    if (!addresses.length || !context.connection().isDataLoaded(loc)) return false;
    if (addresses.some((address) => sourcesOf(address).includes('OSM'))) return false;
    if (addresses.every(({ street }) => street)) return true;
    const lot = services.addressValidation.propertyAt(loc);
    return lot !== undefined && !hasOsmAddress(context, lot);
}

/**
 * RQA address to add to OSM where a unit is put in its lot (fork), when OSM has none there, nor this one around. Only for
 * a lot with one unit and one RQA point: with more, which one goes where is for the user to tell.
 * @param context The iD application context
 * @param place Units, before they are moved, with their RQA points
 * @param loc Where they are put
 * @param sourcesOf Sources of the addresses around
 */
export function missingAddress(
    context: iD.Context,
    { units, rqaPoints }: LinkedPlace,
    loc: Vec2,
    sourcesOf: SourcesOf = addressSourcesAround(context, new geoExtent(loc))
): PlacedRqaPoint | undefined {
    const service = services.addressValidation;
    const lot = service.lotPlace(units[0].loc)?.lot;
    if (!lot || units.length > 1 || !rqaPoints.length || !shapeContains(lot.shape, loc) || !isOsmLoaded(context, lot)) return undefined;
    const inLot = service.rqaPoints(lotExtent(lot)).filter((point) => shapeContains(lot.shape, point.loc));
    const [point, ...others] = unionBy(rqaPoints, inLot, ({ id }) => id);
    if (others.length || hasOsmAddress(context, lot)) return undefined;
    return sourcesOf(point.address).includes('OSM') ? undefined : point;
}

/** Edit of OSM adding an address: to a door, or else as a node at a location */
export function addressAction(tags: Tags, loc: Vec2, door: osmNode | undefined): Action {
    return door
        ? actionChangeTags(door.id, { ...door.tags, ...tags })
        : actionAddEntity(new osmNode({ loc: roundedLoc(loc), tags }));
}
