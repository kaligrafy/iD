import { delay, partition, uniq } from 'es-toolkit';

import { t } from '../core/localizer';
import { shapeContains, type DecidedPlace, type PlacedRqaPoint } from '../core/registry_lots';
import { isSetAside } from '../core/registry_postponed';
import type { AddressToProcess, Sector } from '../core/registry_types';
import { geoExtent, geoSphericalDistance } from '../geo';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from '../modes/browse';
import { modeSelect } from '../modes/select';
import type { osmNode } from '../osm';
import { services } from '../services';
import { utilDisplayLabel } from '../util/utilDisplayLabel';
import { centerOn, goToItem, isAligning, savePoints, showMessage, whenSectorLoaded } from './address_points';
import { acceptedArea } from './address_areas';
import { addressSourcesAround, hasOneOf, MAX_DISTANCE_M, poisWith } from './address_sources';
import { decidedPlace, isOsmPlaceConfirmed, savedRemarks } from './decisions';
import { addressesToComplete } from './incomplete_address';
import { hasCivicInOsm, rqaAddressesOf } from './missing_address';
import { doorAt, doorsIn, placeDoor, placesOfDoor } from './registry_links';
import { elementsStillInOsm } from './removed_address';
import { warnedLoc, warningsLeft } from './registry_warnings';

/** Next places whose data is loaded in advance, so that the ones settled since the list was made are passed over without
 * waiting for it (chosen by us) */
const PRELOADED_COUNT = 5;

/** While the next place is looked for, the data of this number of areas further is loaded at the same time, each at least at
 * this distance from the others, in metres: about the width of a tile of OSM data in Quebec (chosen by us). Most places are
 * settled when the OSM data of the API is old. */
const SEARCHED_AREAS_COUNT = 5;
const SEARCHED_AREA_M = 400;

/** How long the data of the next place is waited for before going there without knowing whether it is settled, and how often
 * it is looked at, in milliseconds (chosen by us) */
const MAX_WAIT_MS = 5000;
const WAIT_STEP_MS = 100;

/** How long it is then waited for there, in milliseconds (chosen by us): OSM can be slow to answer */
const MAX_WAIT_THERE_MS = 60_000;

/** Something left to do in the sector */
interface Candidate {
    /** Unit, or else RQA address, to select */
    id: string;
    loc: Vec2;
    /** Undefined for a unit to align and for a warning, whose state is always known */
    address?: AddressToProcess;
}

/** What is not to go to again in a sector before all the rest: the places reached, by their location and the id of their
 * unit or RQA address, and the addresses found settled (see `keyOf`), not looked at again at each call, nor when the list is
 * received again. Another sector starts from nothing. */
type Passed = Set<string>;

/** Same address in two lists of the API */
const keyOf = ({ unitId, rqaId, problem, lon, lat }: AddressToProcess) => [unitId, rqaId, problem, lon, lat].join();

/** Where the last call went in a sector: it is gone to again until nothing is left to do there */
type Reached = Pick<Candidate, 'id' | 'loc'>;

const _walkByContext = new WeakMap<iD.Context, { sector: Sector; passed: Passed; reached?: Reached }>();

const fromSouth = ([lonA, latA]: Vec2, [lonB, latB]: Vec2) => latA - latB || lonA - lonB;

/** RQA point having an address, undefined when it is not loaded. It can be far from where the API has the address, once
 * moved on its door. */
function rqaPointOf({ rqaId }: AddressToProcess): PlacedRqaPoint | undefined {
    return rqaId ? services.addressValidation.getError(rqaId)?.rqaPoint : undefined;
}

/** Whether the OSM node of an address to complete is far from the point of its unit: its place was confirmed by hand */
const isFarFrom = ({ problem, lon, lat }: AddressToProcess, loc: Vec2) => (
    problem === 'to_complete' && geoSphericalDistance([lon, lat], loc) > MAX_DISTANCE_M
);

/** Remarks which settle neither an address missing in OSM nor one to complete */
const PARTIAL_REMARKS = ['no_postal_code', 'confirm_osm_place'];

/** Where an address to process is, undefined before its place is loaded */
function placeOf(address: AddressToProcess) {
    const { unitId } = address;
    const units = (unitId && services.addressValidation.getError(unitId)?.units) || [];
    const point = units.length ? undefined : rqaPointOf(address);
    const itsLoc = (point ?? units[0])?.loc;
    if (!itsLoc) return undefined;
    const loc: Vec2 = isFarFrom(address, itsLoc) ? [address.lon, address.lat] : itsLoc;
    return { units, point, loc, addresses: point ? [point.address] : units.flatMap((unit) => unit.addresses) };
}

type Place = NonNullable<ReturnType<typeof placeOf>>;

/** Addresses of a place missing in OSM. The ones without number, e.g. the other street of a corner lot, are not expected
 * there when another one has a number. An end of a range can be missing when the RQA does not have it either: all the ones
 * it has there are in OSM. */
function missingInOsm(context: iD.Context, { units, addresses, loc }: Place): string[] {
    const sourcesOf = addressSourcesAround(context, new geoExtent(loc));
    const withNumber = addresses.filter(({ civics }) => civics.length);
    if (!withNumber.length) return addresses.map(({ text }) => text);
    const ofRqa = units.length ? rqaAddressesOf(units, sourcesOf).filter((address) => !address.isInOsm) : [];
    return uniq([...withNumber.filter((address) => !hasCivicInOsm(address, sourcesOf)), ...ofRqa].map(({ text }) => text));
}

/** Doors around a place with one of its addresses */
function doorsWithAddress(context: iD.Context, { loc, addresses }: Place) {
    return doorsIn(context, new geoExtent(loc).padByMeters(MAX_DISTANCE_M)).filter(({ tags }) => hasOneOf(tags, addresses));
}

/** Door of a place */
function doorOfPlace(context: iD.Context, { units, loc }: Place) {
    return units.length ? placeDoor(context, units) : doorAt(context, loc);
}

/** Whether two OSM nodes with the same address are told apart by their unit or their flats */
const haveOtherUnits = ({ tags: a }: osmNode, { tags: b }: osmNode) => (
    ['addr:unit', 'addr:flats'].some((key) => a[key] && b[key] && a[key] !== b[key])
);

/** Places whose OSM node has the same address as the one on the door of a place, when each of these nodes is on the door of
 * its own units, e.g. a church and the cell tower beside it: none when the address is elsewhere too, or not on its door */
function placesWithSameAddress(context: iD.Context, { units, rqaPoints }: DecidedPlace): DecidedPlace[] {
    const [first] = [...units, ...rqaPoints];
    if (!first) return [];
    const addresses = units.length ? units.flatMap((unit) => unit.addresses) : rqaPoints.map(({ address }) => address);
    const place = { units, point: undefined, loc: first.loc, addresses };
    const doorId = doorOfPlace(context, place)?.id;
    const [[own], others] = partition(doorsWithAddress(context, place), ({ id }) => id === doorId);
    if (!own) return [];
    const places = others.filter((node) => !haveOtherUnits(own, node)).map((node) => (
        placesOfDoor(context, node).filter((other) => other.units.some((unit) => hasOneOf(node.tags, unit.addresses)))
    ));
    return places.every((ofNode) => ofNode.length) ? places.flat() : [];
}

/**
 * Whether the address of a place is on several OSM nodes, each on the door of its own units (fork). It can be right, or one
 * of them can be a duplicate: only the user can tell.
 * @param context The iD application context
 * @param place The place, whose door has one of these nodes
 */
export const hasPossibleDuplicate = (context: iD.Context, place: DecidedPlace): boolean => (
    placesWithSameAddress(context, place).length > 0
);

/** Whether an address on several OSM nodes (see `hasPossibleDuplicate`) is still to confirm: neither confirmed at one of them,
 * nor postponed or ignored */
function isDuplicateToConfirm(context: iD.Context, place: DecidedPlace): boolean {
    if ([...place.units, ...place.rqaPoints].some(isSetAside)) return false;
    const others = placesWithSameAddress(context, place);
    return others.length > 0 && ![place, ...others].some(isOsmPlaceConfirmed);
}

/** Whether the OSM nodes of a place are where they must be: a single one, on its door, or anywhere once confirmed by hand, at
 * this place or at another one with the same address */
function areNodesInPlace(context: iD.Context, place: Place): boolean {
    const { units, point } = place;
    const rqaPoints = point ? [point] : services.addressValidation.rqaPointsOf(units);
    const decided = decidedPlace(units, rqaPoints);
    if ([decided, ...placesWithSameAddress(context, decided)].some(isOsmPlaceConfirmed)) return true;
    const [node, ...others] = doorsWithAddress(context, place);
    return node !== undefined && !others.length && node.id === doorOfPlace(context, place)?.id;
}

/** Whether nothing is left to do for an address since the API made its list: with the decisions taken and the OSM data as
 * edited in iD. Undefined when it is not known, before its place or the OSM data there is loaded.
 * An address missing in OSM or to validate is settled once it is in OSM with its tags, even if the web interface still has it
 * to validate. One to complete is settled too once it is accepted on an area, without node. One to correct is settled once it
 * is only in OSM on the door of its place, or once its place is confirmed. */
function isSettled(context: iD.Context, address: AddressToProcess): boolean | undefined {
    const { problem } = address;
    const place = placeOf(address);
    if (!place) return undefined;
    const { units, point, loc, addresses } = place;
    const isOsmKnown = context.connection().isDataLoaded(loc);

    if (problem === 'to_remove') {
        return isOsmKnown ? !elementsStillInOsm(context, { units, rqaPoints: point ? [point] : [] }).length : undefined;
    }
    if (units.some(isSetAside) || (point && isSetAside(point))) return true;
    const points = point ? [point] : services.addressValidation.rqaPointsOf(units);
    const remarks = savedRemarks(decidedPlace(units, points)).filter(({ kind }) => !PARTIAL_REMARKS.includes(kind));
    if (remarks.some(({ kind }) => kind !== 'note' || problem === 'not_in_osm')) return true;

    if (!isOsmKnown) return undefined;
    const nodes = doorsWithAddress(context, place);
    const isComplete = !addressesToComplete(nodes).length;
    if (problem === 'to_complete') {
        return nodes.length ? isComplete : acceptedArea(context, decidedPlace(units, points)) !== undefined;
    }
    if (problem === 'to_correct_in_osm') return isComplete && areNodesInPlace(context, place);
    return addresses.length > 0 && !missingInOsm(context, place).length && isComplete;
}

/** Wait for the place of an address and its OSM data to be loaded, for a limited time and as long as it is useful */
async function whenKnown(
    context: iD.Context,
    address: AddressToProcess,
    { maxWait, isUseful = () => true }: { maxWait: number; isUseful?: () => boolean }
): Promise<void> {
    const end = Date.now() + maxWait;
    while (isUseful() && isSettled(context, address) === undefined && Date.now() < end) {
        await delay(WAIT_STEP_MS);
    }
}

/** What is to do for an address to correct in OSM: to add it on its door when only a point of interest has it, and to
 * complete it when it is only on its door, or when its place is confirmed, or else to check a possible duplicate */
function correctionOf(context: iD.Context, place: Place, addresses: string): string {
    const isMissing = !doorsWithAddress(context, place).length;
    const [poi] = isMissing ? poisWith(context, new geoExtent(place.loc), place.addresses) : [];
    if (poi) {
        return t('address_validation.next_address_only_on_poi', { addresses, poi: utilDisplayLabel(poi, context.graph()) });
    }
    if (areNodesInPlace(context, place)) return t('address_validation.next_address_to_complete', { addresses });
    const decided = { units: place.units, rqaPoints: place.point ? [place.point] : [] };
    if (hasPossibleDuplicate(context, decided)) return duplicateText(decided);
    return t('address_validation.next_address_to_correct_in_osm', { addresses });
}

/** What is to do for an address */
function reasonOf(context: iD.Context, address: AddressToProcess): string {
    const place = placeOf(address);
    if (!place || isSettled(context, address) === undefined) return t('address_validation.next_address_not_loaded');
    const ofPlace = place.addresses.filter(({ civics }) => civics.length).map(({ text }) => text);
    const missing = address.problem === 'not_in_osm' ? missingInOsm(context, place) : [];
    const text = (missing.length ? missing : uniq(ofPlace)).join(', ');
    if (address.problem === 'to_correct_in_osm') return correctionOf(context, place, text);
    // Added to OSM since the list was made
    const problem = address.problem === 'not_in_osm' && !missing.length ? 'to_complete' : address.problem;
    return t(`address_validation.next_address_${problem}`, { addresses: text });
}

/** Load the addresses to process of the active sector, unless they were already asked for: see `leftToDo` */
export function loadLeftToDo() {
    const { sector, toProcess } = services.addressValidation;
    const current = sector.current();
    if (current && !toProcess.isAsked(current)) toProcess.load(current);
}

/** Whether an address is the one of an OSM door without unit, far from its place */
function isOfDoor(address: AddressToProcess, door: osmNode): boolean {
    if (geoSphericalDistance([address.lon, address.lat], door.loc) > MAX_DISTANCE_M) return false;
    return hasOneOf(door.tags, placeOf(address)?.addresses ?? []);
}

/** Addresses of a place in the list of the sector, settled or not */
function listedOf({ units, rqaPoints, door }: DecidedPlace): AddressToProcess[] {
    const { sector, toProcess } = services.addressValidation;
    const current = sector.current();
    const ids = new Set([...units.map(({ id }) => id), ...rqaPoints.flatMap((point) => point.ids)]);
    const listed = (current && toProcess.list(current)) ?? [];
    return listed.filter((address) => ids.has((address.unitId ?? address.rqaId)!) || (door && isOfDoor(address, door)));
}

/** Addresses of a place in the list of the sector which are not settled, once its data is loaded */
const leftOf = (context: iD.Context, place: DecidedPlace) => (
    listedOf(place).filter((address) => isSettled(context, address) === false)
);

/** Addresses of a place, as in the texts telling what is to do: the ones without number only when there is no other */
function textOfPlace({ units, rqaPoints }: DecidedPlace): string {
    const addresses = units.length ? units.flatMap((unit) => unit.addresses) : rqaPoints.map(({ address }) => address);
    const withNumber = addresses.filter(({ civics }) => civics.length);
    return uniq((withNumber.length ? withNumber : addresses).map(({ text }) => text)).join(', ');
}

const duplicateText = (place: DecidedPlace) => (
    t('address_validation.next_address_possible_duplicate', { addresses: textOfPlace(place) })
);

/** What is left to do for the addresses of a place, each reason once: everything Next address goes to, besides the warnings
 * (see `warningsAbout`). The units to align and the possible duplicates are known without the list of the sector, the others
 * once it is received (see `loadLeftToDo`). */
export function leftToDo(context: iD.Context, place: DecidedPlace): string[] {
    const toAlign = new Set(services.addressValidation.sector.left().map(({ id }) => id));
    const isToAlign = place.units.some(({ id }) => toAlign.has(id));
    return uniq([
        ...(isToAlign ? [t('address_validation.next_address_to_align', { addresses: textOfPlace(place) })] : []),
        ...leftOf(context, place).map((address) => reasonOf(context, address)),
        ...(isDuplicateToConfirm(context, place) ? [duplicateText(place)] : [])
    ]);
}

/**
 * Why nothing is told by `leftToDo` for a place (fork), so that the panels always tell its state: it is not known yet, or
 * nothing is left, e.g. for an address added to OSM since the API made its list, which Next address can reach before the data
 * there is loaded.
 * @param context The iD application context
 * @param place The place
 */
export function nothingToDoText(context: iD.Context, place: DecidedPlace): string {
    const { sector, toProcess } = services.addressValidation;
    const current = sector.current();
    const [first] = [...place.units, ...place.rqaPoints];
    if (!current || !first) return t('address_validation.next_address_not_loaded');
    const { name } = current;
    if (!shapeContains(current.area, first.loc)) return t('address_validation.to_do.other_sector', { sector: name });
    if (!toProcess.list(current)) {
        const error = toProcess.error();
        return error
            ? t('address_validation.load_failed', { error: error.message })
            : t('address_validation.to_do.loading', { sector: name });
    }
    const isKnown = listedOf(place).every((address) => isSettled(context, address) !== undefined);
    return t(`address_validation.${isKnown ? 'to_do.nothing' : 'next_address_not_loaded'}`);
}

/** Whether the OSM nodes of the addresses of a place are to correct, or a possible duplicate, unless their place is confirmed
 * (see `DoorDecision`) */
export function isOsmPlaceToConfirm(context: iD.Context, place: DecidedPlace): boolean {
    return isDuplicateToConfirm(context, place) || leftOf(context, place).some((address) => (
        address.problem === 'to_correct_in_osm' && !areNodesInPlace(context, placeOf(address)!)
    ));
}

/** What is left to do in a sector, from south to north */
function candidatesOf(context: iD.Context, sector: Sector): Candidate[] {
    const service = services.addressValidation;
    return [
        ...service.sector.left(),
        ...(warningsLeft(context) ?? []).map((warning) => ({ id: warning.unitId, loc: warnedLoc(context, warning)! })),
        ...(service.toProcess.list(sector) ?? []).flatMap((address) => {
            const id = address.unitId ?? address.rqaId;
            return id ? [{ id, loc: [address.lon, address.lat] as Vec2, address }] : [];
        })
    ].sort((a, b) => fromSouth(a.loc, b.loc));
}

/** The first of these candidates neither passed nor settled, then one at each of the places after it, up to a number of
 * places. The settled ones are then passed. */
function firstLeft(context: iD.Context, candidates: Candidate[], passed: Passed, count: number): Candidate[] {
    const found: Candidate[] = [];
    for (const candidate of candidates) {
        if (found.length === count) break;
        const { id, loc, address } = candidate;
        if (passed.has(loc.join()) || (address && (passed.has(id) || passed.has(keyOf(address))))) continue;
        if (found.length && !fromSouth(found.at(-1)!.loc, loc)) continue;
        if (address && isSettled(context, address)) passed.add(keyOf(address));
        else found.push(candidate);
    }
    return found;
}

/** What is still to do at the place reached by the last call, the same unit or RQA address at first. An address whose place is
 * known is still to do until the OSM data there is loaded. */
function stillLeft(context: iD.Context, candidates: Candidate[], { id, loc }: Reached): Candidate | undefined {
    const isLeft = ({ address }: Candidate) => !address || (placeOf(address) !== undefined && !isSettled(context, address));
    return candidates.find((candidate) => candidate.id === id && isLeft(candidate))
        ?? candidates.find((candidate) => candidate.loc.join() === loc.join() && isLeft(candidate));
}

/** First areas having addresses not passed, where the OSM data is not loaded: one location in each */
function areasToSearch(context: iD.Context, candidates: Candidate[], passed: Passed): Vec2[] {
    const { isDataLoaded } = context.connection();
    const found: Vec2[] = [];
    for (const { loc, address } of candidates) {
        if (found.length === SEARCHED_AREAS_COUNT) break;
        if (!address || passed.has(keyOf(address)) || isDataLoaded(loc)) continue;
        if (found.every((other) => geoSphericalDistance(other, loc) >= SEARCHED_AREA_M)) found.push(loc);
    }
    return found;
}

/** Tell why there is no address to go to */
function tellNone(context: iD.Context, { name: sector }: Sector, isComplete: boolean) {
    const key = !isComplete ? 'next_address_loading' : warningsLeft(context) ? 'next_address_done' : 'checks_loading';
    showMessage(context, t(`address_validation.${key}`, { sector }));
}

/** Center the map on an address whose unit is far, and select its OSM node */
function goToNode(context: iD.Context, address: AddressToProcess) {
    const place = placeOf(address);
    const [node] = place ? doorsWithAddress(context, place) : [];
    context.enter(modeBrowse(context) as any);
    centerOn(context, [address.lon, address.lat]);
    if (node) context.enter(modeSelect(context, [node.id]));
}

/** Once the data of the address reached is loaded, go on when it is already settled, or else tell what is to do for it.
 * Nothing when the map was moved or something else selected meanwhile. */
function goOnOnceKnown(context: iD.Context, address: AddressToProcess, id: string) {
    const center = context.map().center().join();
    const isThere = () => {
        const selected = context.selectedErrorID();
        return context.map().center().join() === center && (selected ? selected === id : context.mode()!.id === 'browse');
    };
    const known = whenKnown(context, address, { maxWait: MAX_WAIT_THERE_MS, isUseful: isThere });
    whenSectorLoaded(context, known, () => {
        const isDone = isSettled(context, address);
        if (isDone === undefined || !isThere() || !isAligning(context)) return;
        if (isDone) goToNext(context);
        else showMessage(context, reasonOf(context, address));
    });
}

/**
 * Go to the next place of the sector of the map, or to the last one again as long as something is left to do there. When the
 * data to know whether it is settled is not loaded, wait for it first, unless the mode of iD changes or another place is
 * asked for meanwhile. So is the list saved by the API when there is nowhere to go without it.
 * @param waited Address already waited for, not to wait again
 */
function goToNext(context: iD.Context, waited?: AddressToProcess) {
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

    if (_walkByContext.get(context)?.sector !== sector) _walkByContext.set(context, { sector, passed: new Set() });
    const walk = _walkByContext.get(context)!;
    const { passed, reached } = walk;
    const candidates = candidatesOf(context, sector);
    const same = reached && stillLeft(context, candidates, reached);
    let places = [...(same ? [same] : []), ...firstLeft(context, candidates, passed, 1 + PRELOADED_COUNT)];
    if (!places.length && passed.size) {
        // All were reached: the ones still to do are gone to again
        passed.clear();
        places = firstLeft(context, candidates, passed, 1 + PRELOADED_COUNT);
    }
    const [next, ...upcoming] = places;
    const isSearching = next?.address !== undefined && isSettled(context, next.address) === undefined;
    const areas = isSearching ? areasToSearch(context, candidates, passed) : [];
    for (const loc of [...[next, ...upcoming].flatMap((place) => (place ? [place.loc] : [])), ...areas]) {
        service.loadTilesAround(loc);
        context.loadTileAtLoc(loc);
    }
    if (next?.address && next.address !== waited && isSearching) {
        const { address } = next;
        const mode = context.mode();
        showMessage(context, t('address_validation.next_address_searching', { sector: sector.name }), MAX_WAIT_MS);
        whenSectorLoaded(context, whenKnown(context, address, { maxWait: MAX_WAIT_MS }), () => {
            if (context.mode() === mode && isAligning(context)) goToNext(context, address);
        });
        return;
    }
    if (next) {
        walk.reached = { id: next.id, loc: next.loc };
        passed.add(next.loc.join());
        const { address } = next;
        if (address) passed.add(next.id);
        // By its first id, the one it is selected with
        const id = (address && !address.unitId && rqaPointOf(address)?.id) || next.id;
        const itsLoc = address && (service.unitLoc(id) ?? service.rqaLoc(id));
        if (itsLoc && isFarFrom(address, itsLoc)) goToNode(context, address);
        else goToItem(context, itsLoc ?? next.loc, id);
        if (address && isSettled(context, address) === undefined) goOnOnceKnown(context, address, id);
    }
    if (isToLoad && error) showMessage(context, t('address_validation.load_failed', { error: error.message }));
    else if (isToLoad || !next) tellNone(context, sector, !toProcess.isLoading(sector));
    else if (next.address) showMessage(context, reasonOf(context, next.address));

    if (!next && !toProcess.list(sector)) {
        const mode = context.mode();
        whenSectorLoaded(context, toProcess.whenSaved(), () => {
            if (toProcess.list(sector) && context.mode() === mode && isAligning(context)) goToNext(context);
        });
    }
}

/**
 * Save the pending points and, without waiting for it, go to the next address to process of the sector of the map, the
 * southernmost one not reached yet, and select it (fork): a unit to align, a warning, an address missing in OSM and not
 * reported, one without some tags in OSM, a postponed one still in OSM, one to correct there, or one to validate. The last
 * five are loaded by the first call in a sector, which only waits for the ones saved by the API, when nothing else is left.
 * A message tells what is to do for them. The place reached is gone to again until nothing is left to do there: an address
 * is postponed to go on without it.
 * @returns false when the gestures on the units do not apply
 */
export function goToNextAddress(context: iD.Context): boolean {
    if (!isAligning(context)) return false;
    savePoints(context);
    whenSectorLoaded(context, services.addressValidation.sector.follow(context.map().center()), () => goToNext(context));
    return true;
}
