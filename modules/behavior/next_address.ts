import { t } from '../core/localizer';
import type { PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import { isSetAside } from '../core/registry_postponed';
import type { AddressToProcess, RegistryAddress, Sector } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { goToItem, isAligning, savePoints, showMessage, whenSectorLoaded } from './address_points';
import { addressSourcesAround, hasOneOf, MAX_DISTANCE_M } from './address_sources';
import { decidedPlace, savedRemarks } from './decisions';
import { addressesToComplete } from './incomplete_address';
import { rqaAddressesOf } from './missing_address';
import { doorAt, doorsIn, placeDoor } from './registry_links';
import { elementsStillInOsm } from './removed_address';
import { warnedLoc, warningsLeft } from './registry_warnings';

/** Next places whose data is loaded in advance, so that the ones settled since the list was made are passed over without
 * waiting for it (chosen by us) */
const PRELOADED_COUNT = 5;

/** Something left to do in the sector */
interface Candidate {
    /** Unit, or else RQA address, to select */
    id: string;
    loc: Vec2;
    /** Undefined for a unit to align and for a warning, whose state is always known */
    address?: AddressToProcess;
}

/** Last place reached, with its sector: another one starts from the south */
const _lastByContext = new WeakMap<iD.Context, { sector: Sector; loc: Vec2 }>();

const fromSouth = ([lonA, latA]: Vec2, [lonB, latB]: Vec2) => latA - latB || lonA - lonB;

/** RQA point having an address, undefined when it is not loaded where the API has it */
function rqaPointOf({ rqaId, lon, lat }: AddressToProcess): PlacedRqaPoint | undefined {
    const { getError, rqaPoints } = services.addressValidation;
    if (!rqaId) return undefined;
    return getError(rqaId)?.rqaPoint
        ?? rqaPoints(new geoExtent([lon, lat]).padByMeters(1)).find(({ ids }) => ids.includes(rqaId));
}

/**
 * Whether the addresses of a place are in OSM. The ones without number, e.g. the other street of a corner lot, are not
 * expected there. An end of a range can be missing when the RQA does not have it either: all the
 * ones it has there are in OSM.
 * @param units Units of the place, none for an RQA point alone
 * @param addresses Addresses of the units, or of the RQA point
 */
function areInOsm(context: iD.Context, units: PlacedUnit[], addresses: RegistryAddress[], loc: Vec2): boolean {
    const sourcesOf = addressSourcesAround(context, new geoExtent(loc));
    const withNumber = addresses.filter(({ civics }) => civics.length);
    return withNumber.length > 0
        && withNumber.every((address) => address.civics.some((civic) => sourcesOf({ ...address, civics: [civic] }).includes('OSM')))
        && (!units.length || rqaAddressesOf(units, sourcesOf).every(({ isInOsm }) => isInOsm));
}

/** Whether nothing is left to do for an address since the API made its list: with the decisions taken and the OSM data as
 * edited in iD. False when it is not known, before its place is loaded.
 * An address to validate is settled once it is in OSM with its tags, even if the web interface still has it to validate. One to
 * correct is settled once it is only in OSM on the door of its place. */
function isSettled(context: iD.Context, address: AddressToProcess): boolean {
    const { unitId, problem } = address;
    const units = (unitId && services.addressValidation.getError(unitId)?.units) || [];
    const point = units.length ? undefined : rqaPointOf(address);
    if (!units.length && !point) return false;

    if (problem === 'to_remove') {
        return context.connection().isDataLoaded((point ?? units[0]).loc)
            && !elementsStillInOsm(context, { units, rqaPoints: point ? [point] : [] }).length;
    }
    if (units.some(isSetAside) || (point && isSetAside(point))) return true;
    const points = point ? [point] : services.addressValidation.rqaPointsOf(units);
    // An address without postal code is still to add or to complete
    const remarks = savedRemarks(decidedPlace(units, points)).filter(({ kind }) => kind !== 'no_postal_code');
    if (remarks.some(({ kind }) => kind !== 'note' || problem === 'not_in_osm')) return true;

    const { loc } = point ?? units[0];
    if (!context.connection().isDataLoaded(loc)) return false;
    const addresses = point ? [point.address] : units.flatMap((unit) => unit.addresses);
    const nodes = doorsIn(context, new geoExtent(loc).padByMeters(MAX_DISTANCE_M)).filter(({ tags }) => hasOneOf(tags, addresses));
    const isComplete = !addressesToComplete(nodes).length;
    if (problem === 'to_complete') return nodes.length > 0 && isComplete;
    if (problem === 'to_correct_in_osm') {
        const door = units.length ? placeDoor(context, units) : doorAt(context, loc);
        return nodes.length === 1 && nodes[0].id === door?.id && isComplete;
    }
    return areInOsm(context, units, addresses, loc) && (problem !== 'to_validate' || isComplete);
}

/** What is left to do in a sector, from the place after the last one reached to the north, then from the south again */
function candidatesFrom(context: iD.Context, sector: Sector, last: Vec2 | undefined): Candidate[] {
    const service = services.addressValidation;
    const candidates: Candidate[] = [
        ...service.sector.left(),
        ...(warningsLeft(context) ?? []).map((warning) => ({ id: warning.unitId, loc: warnedLoc(context, warning)! })),
        ...(service.toProcess.list(sector) ?? []).flatMap((address) => {
            const id = address.unitId ?? address.rqaId;
            return id ? [{ id, loc: [address.lon, address.lat] as Vec2, address }] : [];
        })
    ].sort((a, b) => fromSouth(a.loc, b.loc));
    const start = last ? candidates.findIndex(({ loc }) => fromSouth(loc, last) > 0) : 0;
    return start > 0 ? [...candidates.slice(start), ...candidates.slice(0, start)] : candidates;
}

/** The first of these candidates not settled, then one at each of the places after it, up to a number of places */
function firstLeft(context: iD.Context, candidates: Candidate[], count: number): Candidate[] {
    const found: Candidate[] = [];
    for (const candidate of candidates) {
        if (found.length === count) break;
        const { loc, address } = candidate;
        if (found.length && !fromSouth(found.at(-1)!.loc, loc)) continue;
        if (!address || !isSettled(context, address)) found.push(candidate);
    }
    return found;
}

/** Tell why there is no address to go to */
function tellNone(context: iD.Context, { name: sector }: Sector, isComplete: boolean) {
    const key = !isComplete ? 'next_address_loading' : warningsLeft(context) ? 'next_address_done' : 'checks_loading';
    showMessage(context, t(`address_validation.${key}`, { sector }));
}

function goToNext(context: iD.Context) {
    const service = services.addressValidation;
    const { toProcess } = service;
    const sector = service.sector.current();
    if (!sector) {
        showMessage(context, t('address_validation.no_sector'));
        return;
    }
    const error = toProcess.error();
    const isToLoad = (!toProcess.list(sector) || Boolean(error)) && !toProcess.isLoading(sector);
    if (isToLoad) toProcess.load(sector);
    if (!service.warnings.list()) service.warnings.load(sector);

    const last = _lastByContext.get(context);
    const candidates = candidatesFrom(context, sector, last?.sector === sector ? last.loc : undefined);
    const [next, ...upcoming] = firstLeft(context, candidates, 1 + PRELOADED_COUNT);
    if (next) {
        _lastByContext.set(context, { sector, loc: next.loc });
        const { address } = next;
        // By its first id, the one it is selected with
        const id = (address && !address.unitId && rqaPointOf(address)?.id) || next.id;
        goToItem(context, (address && (service.unitLoc(id) ?? service.rqaLoc(id))) ?? next.loc, id);
        for (const place of upcoming) {
            service.loadTilesAround(place.loc);
            context.loadTileAtLoc(place.loc);
        }
    }
    if (isToLoad && error) showMessage(context, t('address_validation.load_failed', { error: error.message }));
    else if (isToLoad || !next) tellNone(context, sector, !toProcess.isLoading(sector));
    else if (next.address?.problem === 'to_validate' || next.address?.problem === 'to_correct_in_osm') {
        showMessage(context, t(`address_validation.next_address_${next.address.problem}`));
    }
}

/**
 * Save the pending points and, without waiting for it, go to the next address to process of the sector of the map, from
 * south to north, and select it (fork): a unit to align, a warning, an address missing in OSM and not reported, one without
 * some tags in OSM, a postponed one still in OSM, one to correct there, or one to validate. The last five are loaded by the first call in a sector, which
 * does not wait for them.
 * @returns false when the gestures on the units do not apply
 */
export function goToNextAddress(context: iD.Context): boolean {
    if (!isAligning(context)) return false;
    savePoints(context);
    whenSectorLoaded(context, services.addressValidation.sector.follow(context.map().center()), () => goToNext(context));
    return true;
}
