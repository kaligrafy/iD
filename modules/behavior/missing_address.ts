import { unionBy, uniqBy } from 'es-toolkit';

import { actionAddEntity } from '../actions/add_entity';
import { actionChangeTags } from '../actions/change_tags';
import type { Action } from '../core/history';
import { isInterpolationEnd, roundedLoc } from '../core/registry_doors';
import { lotExtent, shapeContains, type LinkedPlace, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import { isPostponed } from '../core/registry_postponed';
import type { Lot } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { osmNode, type OsmEntity } from '../osm';
import { services } from '../services';
import { addressSourcesAround, MAX_DISTANCE_M, type SourcesOf } from './address_sources';
import { isOsmLoaded, linkedPlace } from './registry_links';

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
 * in their lot is taken as theirs. False when it is not known: without civic number, or before the OSM data is loaded; and
 * when they are postponed.
 * @param context The iD application context
 * @param units Units at the same place
 * @param sourcesOf Sources of the addresses around
 */
export function areMissingInOsm(context: iD.Context, units: PlacedUnit[], sourcesOf: SourcesOf): boolean {
    const [{ loc }] = units;
    const addresses = units.filter((unit) => !isPostponed(unit))
        .flatMap((unit) => unit.addresses).filter(({ civics }) => civics.length);
    if (!addresses.length || !context.connection().isDataLoaded(loc)) return false;
    if (addresses.some((address) => sourcesOf(address).includes('OSM'))) return false;
    if (addresses.every(({ street }) => street)) return true;
    const lot = services.addressValidation.propertyAt(loc);
    return lot !== undefined && !hasOsmAddress(context, lot);
}

/**
 * RQA address to add to OSM where a unit is put in its lot (fork), when OSM has none there, nor this one around. Only for
 * a lot with one unit, not postponed, and one RQA point: with more, which one goes where is for the user to tell.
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
    if (!lot || units.length > 1 || isPostponed(units[0]) || !rqaPoints.length || !shapeContains(lot.shape, loc) || !isOsmLoaded(context, lot)) return undefined;
    const inLot = service.rqaPoints(lotExtent(lot)).filter((point) => shapeContains(lot.shape, point.loc));
    const [point, ...others] = unionBy(rqaPoints, inLot, ({ id }) => id);
    if (others.length || hasOsmAddress(context, lot)) return undefined;
    return sourcesOf(point.address).includes('OSM') ? undefined : point;
}

/** Tags of an address which are the same for its neighbours */
const PLACE_TAGS = ['addr:city', 'addr:suburb', 'addr:borough'];

/** The place tags that all the RQA addresses of a street around a location share */
function placeTagsAround(loc: Vec2, street: string): Tags {
    const neighbours = services.addressValidation.rqaPoints(new geoExtent(loc).padByMeters(MAX_DISTANCE_M))
        .flatMap(({ address, osmTags }) => (address.street === street && osmTags ? [osmTags] : []));
    return Object.fromEntries(PLACE_TAGS.flatMap((tag) => {
        const [value, ...others] = new Set(neighbours.map((tags) => tags[tag]));
        return value && !others.length ? [[tag, value]] : [];
    }));
}

/**
 * Tags of the address of units on their door which neither the RQA nor OSM has (fork), to add to OSM with its postal
 * code, which is not known here. Undefined when it is postponed, and when it is not the only address of its lot, or not
 * known: what the lot has is then for the user to tell.
 * @param context The iD application context
 * @param placeUnits Units at the same place
 */
export function addressNotInRqa(context: iD.Context, placeUnits: PlacedUnit[]): Tags | undefined {
    const service = services.addressValidation;
    const [{ loc }] = placeUnits;
    const lot = service.lotPlace(loc)?.lot;
    if (!lot || !isOsmLoaded(context, lot) || hasOsmAddress(context, lot)) return undefined;
    const { units, rqaPoints } = linkedPlace(context, placeUnits);
    if (!units.every((unit) => unit.aligned && !unit.separated && !isPostponed(unit))) return undefined;
    if (rqaPoints.length || service.rqaPoints(lotExtent(lot)).some((point) => shapeContains(lot.shape, point.loc))) return undefined;

    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    const [address, ...others] = uniqBy(withNumber, ({ civics, street }) => `${civics} ${street}`);
    if (!address?.street || others.length || address.civics.length > 1) return undefined;
    const sources = addressSourcesAround(context, new geoExtent(loc))(address);
    if (sources.includes('RQA') || sources.includes('OSM')) return undefined;
    return {
        'addr:housenumber': address.civics[0],
        // Without its section, e.g. `1re Rue (Chomedey)`
        'addr:street': address.street.split(' (')[0],
        ...placeTagsAround(loc, address.street)
    };
}

/** Edit of OSM adding an address: to a door, or else as a node at a location */
export function addressAction(tags: Tags, loc: Vec2, door: osmNode | undefined): Action {
    return door
        ? actionChangeTags(door.id, { ...door.tags, ...tags })
        : actionAddEntity(new osmNode({ loc: roundedLoc(loc), tags }));
}
