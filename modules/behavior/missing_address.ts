import { groupBy, isEqual, sumBy, uniqBy } from 'es-toolkit';

import { actionAddEntity } from '../actions/add_entity';
import { actionChangeTags } from '../actions/change_tags';
import type { Action } from '../core/history';
import { isInterpolationEnd, roundedLoc } from '../core/registry_doors';
import { lotExtent, shapeContains, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import { isSetAside } from '../core/registry_postponed';
import type { Lot, RegistryAddress } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { osmNode, type OsmEntity } from '../osm';
import { services } from '../services';
import { addressSourcesAround, isAmong, MAX_DISTANCE_M, type SourcesOf } from './address_sources';
import { isOsmLoaded, linkedPlace, lotPlaceOf } from './registry_links';

/** Whether a lot has an OSM element with an address other than the known ones: a node, or a building with its center or a
 * corner there */
function hasOsmAddress(context: iD.Context, lot: Lot, known: RegistryAddress[] = []): boolean {
    const graph = context.graph();
    return context.history().intersects(lotExtent(lot)).some((entity: OsmEntity) => {
        if (!entity.tags['addr:housenumber'] || isInterpolationEnd(graph, entity) || isAmong(entity.tags, known)) return false;
        const corners = entity.type === 'way' ? graph.childNodes(entity).map(({ loc }) => loc) : [];
        return [entity.extent(graph).center(), ...corners].some((loc) => shapeContains(lot.shape, loc));
    });
}

/** Whether OSM has a civic number of an address, e.g. one end of a range */
export const hasCivicInOsm = (address: RegistryAddress, sourcesOf: SourcesOf): boolean => (
    address.civics.some((civic) => sourcesOf({ ...address, civics: [civic] }).includes('OSM'))
);

/**
 * Whether none of the addresses of units at the same place is in OSM. A range with only some of its numbers there is in OSM
 * when the other ones that the RQA has are there too: an end of a range can be missing in the RQA. When their street is not
 * a combined one, any address in their lot is taken as theirs. False when it is not known: without civic number, or before
 * the OSM data is loaded; and when they are postponed or ignored.
 * @param context The iD application context
 * @param units Units at the same place
 * @param sourcesOf Sources of the addresses around
 */
export function areMissingInOsm(context: iD.Context, units: PlacedUnit[], sourcesOf: SourcesOf): boolean {
    const [{ loc }] = units;
    const addresses = units.filter((unit) => !isSetAside(unit))
        .flatMap((unit) => unit.addresses).filter(({ civics }) => civics.length);
    if (!addresses.length || !context.connection().isDataLoaded(loc)) return false;
    if (addresses.some((address) => sourcesOf(address).includes('OSM'))) return false;
    if (addresses.some((address) => hasCivicInOsm(address, sourcesOf))) {
        return rqaAddressesOf(units, sourcesOf).some(({ isInOsm }) => !isInOsm);
    }
    if (addresses.every(({ street }) => street)) return true;
    const lot = services.addressValidation.propertyAt(loc);
    return lot !== undefined && !hasOsmAddress(context, lot);
}

/** Address of the RQA, whatever the number of its points */
export interface RqaAddress {
    civic: string;
    street: string | null;
    text: string;
    /** As the ones of an RQA point, null too when its points have different ones */
    osmTags?: Tags | null;
    /** Number of its doors when each unit has its own: 2 for an address with a single unit, the other one being the address
     * without unit. 1 without unit, or with an API not giving their number. */
    unitDoorCount: number;
    isInOsm: boolean;
}

/** See `RqaAddress.unitDoorCount` */
function unitDoorCountOf(points: PlacedRqaPoint[]): number {
    const unitCount = sumBy(points, (point) => point.unitCount ?? 0);
    const hasOther = sumBy(points, ({ ids }) => ids.length) > unitCount;
    return Math.max(unitCount === 1 && hasOther ? 2 : unitCount, 1);
}

/** Category of the RQA addresses of vacant lots */
const VACANT_LOT = 'TEVA';

/** Whether a civic number is one of an address: the ones of a range are on the same side of the street as its first one */
function hasCivic({ civics }: RegistryAddress, civic: string): boolean {
    if (civics.length < 2) return civics[0] === civic;
    const [first, last, number] = [...civics, civic].map((text) => Number.parseInt(text, 10));
    return number >= first && number <= last && (number - first) % 2 === 0;
}

/**
 * RQA addresses of units at the same place (fork): the ones of their civic numbers, or of their range, then the others of
 * their lot on their street, e.g. `12A` for the unit of 12. An address of the units of another place is not one of theirs,
 * nor the one of a vacant lot, nor a postponed or ignored one. When their lot has units at several places, only the suffixes of their numbers are theirs.
 * @param units Units at the same place
 * @param sourcesOf Sources of the addresses around
 */
export function rqaAddressesOf(units: PlacedUnit[], sourcesOf: SourcesOf): RqaAddress[] {
    const service = services.addressValidation;
    const [{ loc }] = units;
    const lot = service.propertyAt(loc);
    const isOnlyPlace = lotPlaceOf(units) !== undefined;
    const extent = new geoExtent(loc).padByMeters(MAX_DISTANCE_M);
    const own = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    const ofOthers = service.units(extent).filter(({ id }) => units.every((unit) => unit.id !== id))
        .flatMap(({ addresses }) => addresses);

    const isOwn = ({ civic, street }: { civic: string; street: string | null }) => (
        own.some((address) => address.street === street && address.civics.length === 1 && address.civics[0] === civic)
    );
    const isTheirs = (rqaPoint: PlacedRqaPoint) => {
        const { civic, loc: point, category, address: { street } } = rqaPoint;
        if (!civic || isSetAside(rqaPoint)) return false;
        const isInLot = lot !== undefined && shapeContains(lot.shape, point);
        // The street is not a combined one: which one it is around is not known
        if (!street) return isInLot && isOwn({ civic, street });
        if (isOwn({ civic, street })) return true;
        const onStreet = own.filter((address) => address.street === street);
        const isAlike = onStreet.some(({ civics }) => Number.parseInt(civics[0], 10) === Number.parseInt(civic, 10));
        return category !== VACANT_LOT
            && !ofOthers.some((address) => address.street === street && hasCivic(address, civic))
            && (onStreet.some((address) => address.civics.length > 1 && hasCivic(address, civic))
                || (isInLot && (isOnlyPlace ? onStreet.length > 0 : isAlike)));
    };
    const byAddress = groupBy(service.rqaPoints(extent).filter(isTheirs), ({ address: { text } }) => text);
    const addresses = Object.values(byAddress).map((points): RqaAddress => {
        const [{ civic, address, osmTags }, ...others] = points;
        return {
            civic: civic!,
            street: address.street,
            text: address.text,
            osmTags: others.every((other) => isEqual(other.osmTags, osmTags)) ? osmTags : null,
            unitDoorCount: unitDoorCountOf(points),
            isInOsm: sourcesOf(address).includes('OSM')
        };
    });
    return addresses.sort((a, b) => (
        Number(isOwn(b)) - Number(isOwn(a)) || a.text.localeCompare(b.text, undefined, { numeric: true })
    ));
}

/**
 * RQA addresses to add to OSM where units are put (fork), even out of their lot, e.g. when their house is on two lots: none
 * when OSM already has one of them, which is kept as it is, or an address in their lot that the registry and the RQA do
 * not have there; nor for postponed or ignored units.
 * @param context The iD application context
 * @param units Units at the same place, before they are moved
 * @param loc Where they are put, in their lot or not
 * @param sourcesOf Sources of the addresses around
 */
export function addressesToAdd(
    context: iD.Context,
    units: PlacedUnit[],
    loc: Vec2,
    sourcesOf: SourcesOf = addressSourcesAround(context, new geoExtent(loc))
): RqaAddress[] {
    const service = services.addressValidation;
    const lot = service.propertyAt(units[0].loc);
    if (!lot || units.some(isSetAside) || !isOsmLoaded(context, lot)) return [];
    const addresses = rqaAddressesOf(units, sourcesOf);
    const inLot = [
        ...service.units(lotExtent(lot)).flatMap((unit) => unit.addresses.map((address) => ({ loc: unit.loc, address }))),
        ...service.rqaPoints(lotExtent(lot))
    ].filter((place) => shapeContains(lot.shape, place.loc)).map(({ address }) => address);
    return addresses.some(({ isInOsm }) => isInOsm) || hasOsmAddress(context, lot, inLot) ? [] : addresses;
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

/** Tags of an address with its number, or both ends of its range, without its postal code, which is not known here */
function tagsOfAddress({ civics, street }: RegistryAddress & { street: string }, loc: Vec2): Tags {
    return {
        'addr:housenumber': civics.join(';'),
        // Without its section, e.g. `1re Rue (Chomedey)`
        'addr:street': street.split(' (')[0],
        ...placeTagsAround(loc, street)
    };
}

/**
 * Addresses of units having several ones which neither the RQA nor OSM has around (fork), e.g. the other entrance of a golf
 * course. Neither the ranges, whose numbers are the ones of the RQA, nor the addresses without number or ignored.
 * @param units Units at the same place
 * @param sourcesOf Sources of the addresses around
 * @returns Their text and their tags, without postal code
 */
export function addressesElsewhere(units: PlacedUnit[], sourcesOf: SourcesOf): { text: string; osmTags: Tags }[] {
    const [{ loc }] = units;
    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    const addresses = uniqBy(withNumber, ({ text }) => text);
    if (addresses.length < 2) return [];
    const around = services.addressValidation.rqaPoints(new geoExtent(loc).padByMeters(MAX_DISTANCE_M));
    return addresses
        .filter((address): address is RegistryAddress & { street: string } => (
            Boolean(address.street) && address.civics.length === 1 && !sourcesOf(address).includes('OSM')
            && !around.some(({ civic, address: { street } }) => civic === address.civics[0] && street === address.street)
        ))
        .map((address) => ({ text: address.text, osmTags: tagsOfAddress(address, loc) }));
}

/**
 * Tags of the address of units on their door which neither the RQA nor OSM has (fork), to add to OSM with its postal
 * code, which is not known here. A range has its two ends, e.g. `12;12A`: the registry does not tell the numbers between
 * them. Undefined when it is postponed or ignored, when the RQA or OSM has one of its ends, and when it is not the only
 * address of its lot, or not known: what the lot has is then for the user to tell.
 * @param context The iD application context
 * @param placeUnits Units at the same place
 */
export function addressNotInRqa(context: iD.Context, placeUnits: PlacedUnit[]): Tags | undefined {
    const service = services.addressValidation;
    const [{ loc }] = placeUnits;
    const lot = service.lotPlace(loc)?.lot;
    if (!lot || !isOsmLoaded(context, lot) || hasOsmAddress(context, lot)) return undefined;
    const { units, rqaPoints } = linkedPlace(context, placeUnits);
    if (!units.every((unit) => unit.aligned && !unit.separated && !isSetAside(unit))) return undefined;
    if (rqaPoints.length || service.rqaPoints(lotExtent(lot)).some((point) => shapeContains(lot.shape, point.loc))) return undefined;

    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    const [address, ...others] = uniqBy(withNumber, ({ civics, street }) => `${civics} ${street}`);
    if (!address?.street || others.length || address.sources.includes('RQA')) return undefined;
    const { civics, street } = address;
    const sourcesOf = addressSourcesAround(context, new geoExtent(loc));
    const ofRqa = service.rqaPoints(new geoExtent(loc).padByMeters(MAX_DISTANCE_M)).filter((point) => point.address.street === street);
    const isKnown = (civic: string) => (
        sourcesOf({ ...address, civics: [civic] }).includes('OSM') || ofRqa.some((point) => point.civic === civic)
    );
    if (civics.some(isKnown)) return undefined;
    return tagsOfAddress({ ...address, street }, loc);
}

/** Edit of OSM adding an address: to a door, or else as a node at a location */
export function addressAction(tags: Tags, loc: Vec2, door: osmNode | undefined): Action {
    return door
        ? actionChangeTags(door.id, { ...door.tags, ...tags })
        : actionAddEntity(new osmNode({ loc: roundedLoc(loc), tags }));
}
