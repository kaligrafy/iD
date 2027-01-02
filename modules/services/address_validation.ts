import { isEqual, partition, pick, uniqWith } from 'es-toolkit';
import RBush, { type BBox } from 'rbush';

import {
    AddressApiUnreachable,
    createAddressApi,
    type AddressApi,
    type AddressApiStatus
} from '../core/address_api';
import type { Approximation } from '../core/registry_approximation';
import { roundedLoc, sharedCivic } from '../core/registry_doors';
import {
    areNeighboursOfSameOwners,
    areStacked,
    lotExtent,
    lotIntersects,
    positionOf,
    shapeContains,
    type DecidedPlace,
    type LinkedPlace,
    type LotClick,
    type PlacedRqaPoint,
    type PlacedUnit
} from '../core/registry_lots';
import {
    createRegistryMoves,
    type KeptMoves,
    type LinkedMoves,
    type Move,
    type RegistryMoves,
    type RqaPosition,
    type UnitPosition
} from '../core/registry_moves';
import { isSetAside, withoutIgnored } from '../core/registry_postponed';
import { createRegistrySector, type RegistrySector } from '../core/registry_sector';
import { createRegistryToProcess, type RegistryToProcess } from '../core/registry_to_process';
import { createRegistryWarnings, type RegistryWarnings } from '../core/registry_warnings';
import { t } from '../core/localizer';
import { prefs } from '../core/preferences';
import type { AddressDetails, DestroyedAddress, DoorDecision, Lot, RegistryTile, RemovedAddress, SavedDecisions } from '../core/registry_types';
import { geoExtent, geoRawMercator, geoSphericalDistance, geoZoomToScale } from '../geo';
import type { Projection } from '../geo/raw_mercator';
import type { Vec2 } from '../geo/vector';
import { QAItem, type osmNode } from '../osm';
import { utilTiler } from '../util';

/** Zoom of the tiles asked to the API, the one of the tiles of the OSM data (`_tileZoom` in osm.js): about 400 m wide
 * in Quebec. It only sets the size of the requests: the zoom of the map from which the units are loaded and shown is
 * the one of the OSM data (`editableDataEnabled`). */
const TILE_ZOOM = 16;

/** Time before asking again for a tile in error, in milliseconds. Chosen by us: the map asks for its tiles each time it
 * is drawn. */
const TILE_RETRY_MS = 10_000;

/** Time to wait for the details of addresses, in milliseconds, chosen by us: an API older than this module never answers
 * a request it does not know */
const DETAILS_TIMEOUT_MS = 10_000;

/** Farthest RQA point from the units of the lot it declares, in metres, as in the warnings of the API (chosen by us) */
const MAX_DECLARED_DISTANCE_M = 100;

/** Longest second lot of a house, from west to east or from south to north, in metres. Chosen by us: a yard, and not the
 * field of a farm, whose tiles would all have to be loaded before anything is linked in the lot of the house. */
const MAX_SECOND_LOT_M = 100;

/** Units with exactly the same location, or else an RQA point alone, selected in iD like the items of the QA services */
export type RegistryItem = QAItem & { units: PlacedUnit[]; rqaPoint?: PlacedRqaPoint };

/** Preference with whether the history of the RQA is shown: the addresses it removed, and the changes of the others */
const HISTORY_PREF = 'address-validation-rqa-history';

/** Name of the service in the items of iD */
const SERVICE = 'addressValidation';

export interface AddressValidation {
    init(): void;
    status(): AddressApiStatus;
    /** Address of the API in use, null without */
    apiUrl(): string | null;
    /** Whether the stored address of the API is used only once the page is loaded again */
    needsReload(): boolean;
    /** Load the tiles of a map and around it, unless they are already there or asked for */
    loadTiles(projection: Projection): void;
    /** Load the tile of a location and the ones around it */
    loadTilesAround(loc: Vec2): void;
    /** Whether the API has the cadastre, null before its first answer */
    hasLots(): boolean | null;
    /** Year of the owners of the lots */
    formerYear(): number | null;
    /** Message of the last tile in error, null once another one is loaded */
    error(): string | null;
    lots(extent: geoExtent): Lot[];
    /** Units where they are now, moved or not */
    units(extent: geoExtent): PlacedUnit[];
    /** RQA points where they are now, moved or not */
    rqaPoints(extent: geoExtent): PlacedRqaPoint[];
    destroyedAddresses(extent: geoExtent): DestroyedAddress[];
    /** None while the history of the RQA is hidden */
    removedAddresses(extent: geoExtent): RemovedAddress[];
    /** Whether the history of the RQA is shown, hidden by default */
    isHistoryShown(): boolean;
    showHistory(isShown: boolean): void;
    /** RQA points following these units of a place: the ones placed with them. Otherwise the ones of their lot, when it
     * (see `propertyAt`) has units and RQA points at one place each, with the same civic number. An RQA point is of the
     * lot where it is when a unit there has its number, or else of the one it declares. One placed alone is not placed
     * with a unit yet: it follows the one the registry then has. */
    rqaPointsOf(units: PlacedUnit[]): PlacedRqaPoint[];
    /** Whether no unit follows an RQA point nor is followed by it, e.g. for a new building: it is then placed by itself.
     * False while the units of its lot around it are not all loaded. A farther one with its number can be loaded later: the
     * point then follows it. */
    isAlone(point: PlacedRqaPoint): boolean;
    /** Whether an RQA point tells nothing more than the units of its lot: it is the only one there, and they have its address
     * with the RQA among its sources */
    isRepeated(point: PlacedRqaPoint): boolean;
    /** Item of a unit with the others at its place, or of an RQA point, by any of its ids, undefined when it is not loaded.
     * Its name is the one of the other services of iD. */
    getError(id: string): RegistryItem | undefined;
    /** Existing lot of a location, the smallest one when there are several, and the one of the former cadastre whose number
     * no longer exists */
    lotsAt(loc: Vec2): { existing?: Lot; former?: Lot };
    /** Existing lot of a location, as a single one with the others of the same house: the lot of its units, whose number it
     * has, and the ones without units touching it, with the same owners. A lot stays alone when it touches several of
     * these houses, has the RQA point of another number, or is longer than a yard. */
    propertyAt(loc: Vec2): Lot | undefined;
    /** Lot of a location as in `propertyAt` with its units, when all of them are loaded and at the same place. The units put
     * on their door there from another lot are not its units, unless it has no other one. */
    lotPlace(loc: Vec2): { lot: Lot; units: PlacedUnit[] } | undefined;
    /** Units placed by a click at this location, in their lot as in `propertyAt`. Without request, unless this lot is not
     * all loaded: the missing tiles are then asked for. */
    lotClick(loc: Vec2): LotClick;
    /** Moves placing units on their door at this location, with the RQA points following them, or RQA points without units,
     * not applied yet: none for a point already there.
     * @param options.separated Whether the units are separated from their OSM door, as they are by default
     * @param options.door OSM node at this location
     * @param options.approximation Approximation of the units there, theirs by default */
    movesTo(place: LinkedPlace, loc: Vec2, options?: { separated?: boolean; door?: osmNode; approximation?: Approximation }): LinkedMoves;
    /** Put the points where they were after (`to`) or before (`from`) these moves, without saving them */
    replay(moves: LinkedMoves, side: 'from' | 'to'): void;
    /** Those of these moves whose point is still where it was moved */
    inPlace(moves: LinkedMoves): LinkedMoves;
    /** Whether a unit is moved but not saved */
    isPending(unitId: string): boolean;
    /** Number of units and RQA points moved but not saved */
    pendingCount(): number;
    /** Moves of these points, to keep for the next page */
    pendingMoves(): KeptMoves;
    /** Moves kept by another page, not applied yet, from where the points are now: none for a point saved there since.
     * The points can be moved and saved before their tile is loaded. */
    keptMoves(moves: KeptMoves): LinkedMoves;
    isSaving(): boolean;
    /** Save the moved points, after the save already started. Rejects, all of them staying pending, when the API refuses
     * or does not answer. Without any, sends nothing. */
    save(): Promise<void>;
    /**
     * Save a decision on the addresses of loaded units and RQA points: the API tells which of them have it. The moves of
     * units to postpone are saved before: the API compares them with the units as they are then. So are the moves of the RQA
     * points without postal code, whose OSM tags are loaded again at their place. Rejects, nothing being
     * decided, when the API refuses or does not answer.
     * @param text Reason of the decision, or text of the note. null without any: the saved one is kept.
     * @param address Text of the only address of the units to ignore, all of them without it. The units must have
     * `ignoredAddresses`: an older API would ignore all of them.
     */
    decide(place: DecidedPlace, decision: DoorDecision, text: string | null, address?: string): Promise<void>;
    /** Undo a decision on the addresses of loaded units and RQA points: their other ones are kept. Rejects as `decide`. */
    undoDecision(place: DecidedPlace, decision: DoorDecision, address?: string): Promise<void>;
    /** Where a unit is now, undefined when it is not loaded */
    unitLoc(id: string): Vec2 | undefined;
    /** Where an RQA point is now, by the first of its ids, undefined when it is not loaded */
    rqaLoc(id: string): Vec2 | undefined;
    /**
     * What the RQA and the DGEQ know of the addresses of a door. Rejects when the API refuses or does not answer.
     * @param civics Its civic numbers with their suffix, e.g. `12A`: its DGEQ addresses have them, on the streets of these
     * units and RQA addresses
     */
    addressDetails(unitIds: string[], rqaIds: string[], civics: string[]): Promise<AddressDetails>;
    /** Active sector and its units to align */
    sector: RegistrySector;
    /** Addresses to check in the active sector */
    warnings: RegistryWarnings;
    /** Addresses to validate or missing in OSM in a sector, loaded when they are asked for */
    toProcess: RegistryToProcess;
    /** Call the handler each time something above changes */
    onChange(handler: () => void): void;
}

type Tile = { id: string; extent: geoExtent };

/** Item of the trees: its bounding box and what it is */
type Boxed<T> = BBox & { data: T };

function boxed<T>(data: T, extent: geoExtent): Boxed<T> {
    return { ...extent.bbox(), data };
}

const pointBox = <T>(data: T, loc: Vec2) => boxed(data, new geoExtent(loc));

/** Projection of a map at the zoom of the tiles, whose view is an extent */
function projectionOf(extent: geoExtent): Projection {
    const projection = geoRawMercator().scale(geoZoomToScale(TILE_ZOOM)).translate([0, 0]);
    const [left, bottom] = projection(extent[0]);
    const [right, top] = projection(extent[1]);
    return projection.translate([-left, -top]).clipExtent([[0, 0], [right - left, bottom - top]]);
}

function tilesOf(projection: Projection, margin: number): Tile[] {
    return utilTiler().zoomExtent([TILE_ZOOM, TILE_ZOOM]).margin(margin).getTiles(projection);
}

const changed = <P>(moves: Move<P>[]) => moves.filter(({ from, to }) => !isEqual(from, to));

/** These moves from where the points are now: where they were then, when they are not loaded yet */
function fromNow<P extends object>(moves: RegistryMoves<P>, kept: Move<P>[]): Move<P>[] {
    return kept.map(({ id, from, to }) => {
        if (!moves.position(id)) moves.load(id, from);
        const now = moves.position(id)!;
        // Kept by an older page, they can have less than a position now has
        return { id, from: now, to: { ...now, ...to } };
    });
}

/** OSM id of a node, null without node, or before it is sent to OSM */
const sentNodeId = (node: osmNode | undefined) => (node && !node.isNew() ? Number(node.osmId()) : null);

/**
 * Lots of the cadastre, units of the property registry and RQA addresses of the map, given by the address API of this
 * computer and kept in memory only, with the units moved until they are saved. Without `reset`, unlike the other
 * services: iD calls it after each upload, and the moves not saved yet would be lost.
 * @param api Connection to the address API
 */
export function createAddressValidation(api: AddressApi): AddressValidation {
    /** Tiles asked for: loading, loaded, or the time of their error */
    const _tiles = new Map<string, 'loading' | 'loaded' | { failedAt: number }>();
    const _lots = new Map<string, Lot>();
    const _lotTree = new RBush<Boxed<Lot>>();
    const _units = new Map<string, PlacedUnit>();
    /** Addresses of the units as the API has them, the ignored ones included, and their civic number, by id */
    const _unitAddresses = new Map<string, Pick<PlacedUnit, 'addresses' | 'civic'>>();
    const _unitTree = new RBush<Boxed<PlacedUnit>>();
    const _rqaPoints = new Map<string, PlacedRqaPoint>();
    const _rqaTree = new RBush<Boxed<PlacedRqaPoint>>();
    const _destroyedTree = new RBush<Boxed<DestroyedAddress>>();
    const _removedTree = new RBush<Boxed<RemovedAddress>>();
    /** All the ids of each RQA point, by the first one, loaded or not */
    const _rqaIds = new Map<string, string[]>();
    /** First id of each RQA point loaded, by each of its ids */
    const _firstRqaIds = new Map<string, string>();
    const _unitMoves = createRegistryMoves<UnitPosition>();
    const _rqaMoves = createRegistryMoves<RqaPosition>();
    const _sector = createRegistrySector(api, _unitMoves.position, (id) => _units.has(id) && isSetAside(_units.get(id)!));
    const _warnings = createRegistryWarnings(api);
    const _toProcess = createRegistryToProcess(api);
    let _hasLots: boolean | null = null;
    let _formerYear: number | null = null;
    let _error: string | null = null;
    let _savesInProgress = 0;
    /** The last save, in error or not */
    let _lastSave = Promise.resolve();
    const _handlers: (() => void)[] = [];

    function tellChange() {
        for (const handler of _handlers) handler();
    }

    function loadWarnings() {
        const sector = _sector.current();
        if (sector) _warnings.load(sector);
    }

    function onStatus() {
        if (api.status() === 'connected') {
            // The tiles lost with the connection are asked for again at once
            for (const [id, state] of _tiles) {
                if (typeof state === 'object') _tiles.delete(id);
            }
            _error = null;
            if (!_warnings.list()) loadWarnings();
        }
        tellChange();
    }

    /** Put a point where it is now in the points of its kind and their tree */
    function place<T extends { id: string; loc: Vec2 }>(points: Map<string, T>, tree: RBush<Boxed<T>>, point: T) {
        const former = points.get(point.id);
        if (former) tree.remove(pointBox(former, former.loc), (a, b) => a.data.id === b.data.id);
        points.set(point.id, point);
        tree.insert(pointBox(point, point.loc));
    }

    const placeUnit = (unit: Omit<PlacedUnit, keyof UnitPosition>) => {
        const inUse = withoutIgnored(_unitAddresses.get(unit.id)!, unit.ignoredAddresses);
        place(_units, _unitTree, { ...unit, ...inUse, ..._unitMoves.position(unit.id)! });
    };
    const placeRqaPoint = (point: Omit<PlacedRqaPoint, keyof RqaPosition>) => (
        place(_rqaPoints, _rqaTree, { ...point, ..._rqaMoves.position(point.id)! })
    );

    function addTile({ lots, formerYear, units, rqaPoints, destroyedAddresses = [], removedAddresses = [] }: RegistryTile) {
        _hasLots = lots !== null;
        _formerYear = formerYear;
        // A lot over several tiles is in each of them
        const newLots = (lots ?? []).filter(({ number }) => !_lots.has(number));
        for (const lot of newLots) _lots.set(lot.number, lot);
        _lotTree.load(newLots.map((lot) => boxed(lot, lotExtent(lot))));
        // The API can give points placed together with coordinates differing by their last binary digit: rounded, they are
        // at the same place
        for (const { lon, lat, aligned, separated, approximate, maxErrorM, ...unit } of units) {
            _unitMoves.load(unit.id, { loc: roundedLoc([lon, lat]), aligned, separated, approximate, maxErrorM });
            _unitAddresses.set(unit.id, { addresses: unit.addresses, civic: unit.civic });
            placeUnit(unit);
        }
        for (const { lon, lat, link, ...point } of rqaPoints) {
            const [id] = point.ids;
            _rqaIds.set(id, point.ids);
            for (const each of point.ids) _firstRqaIds.set(each, id);
            _rqaMoves.load(id, { loc: roundedLoc([lon, lat]), link });
            placeRqaPoint({ ...point, id });
        }
        _destroyedTree.load(destroyedAddresses.map((address) => pointBox(address, [address.lon, address.lat])));
        _removedTree.load(removedAddresses.map((address) => pointBox(address, [address.lon, address.lat])));
    }

    async function loadTile({ id, extent }: Tile) {
        _tiles.set(id, 'loading');
        try {
            addTile(await api.request<RegistryTile>('propertyRegistry.tile', { bounds: extent.rectangle() }));
            _tiles.set(id, 'loaded');
            _error = null;
        } catch (error) {
            _tiles.set(id, { failedAt: Date.now() });
            _error = (error as Error).message;
        }
        tellChange();
    }

    function requestTiles(tiles: Tile[]) {
        if (api.status() !== 'connected') return;
        for (const tile of tiles) {
            const state = _tiles.get(tile.id);
            const isRequested = typeof state === 'object' ? Date.now() - state.failedAt < TILE_RETRY_MS : state;
            if (!isRequested) loadTile(tile);
        }
    }

    /** Tiles of a lot, or else of a location outside the lots, which are not loaded: all of them, or the ones of an extent */
    function missingTiles(loc: Vec2, lot: Lot | undefined, within = lot ? lotExtent(lot) : new geoExtent(loc)): Tile[] {
        return tilesOf(projectionOf(within), 0)
            .filter(({ id, extent }) => _tiles.get(id) !== 'loaded' && (!lot || lotIntersects(lot, extent)));
    }

    const search = <T>(tree: RBush<Boxed<T>>, extent: geoExtent) => tree.search(extent.bbox()).map(({ data }) => data);

    const isHistoryShown = () => prefs(HISTORY_PREF) === 'true';

    const inExtent: Pick<AddressValidation, 'lots' | 'units' | 'rqaPoints' | 'destroyedAddresses'> = {
        lots: (extent) => search(_lotTree, extent),
        units: (extent) => search(_unitTree, extent),
        rqaPoints: (extent) => search(_rqaTree, extent),
        destroyedAddresses: (extent) => search(_destroyedTree, extent)
    };

    const ofHistory: Pick<AddressValidation, 'removedAddresses' | 'isHistoryShown' | 'showHistory'> = {
        removedAddresses: (extent) => (isHistoryShown() ? search(_removedTree, extent) : []),
        isHistoryShown,
        showHistory(isShown) {
            prefs(HISTORY_PREF, isShown ? 'true' : null);
            tellChange();
        }
    };

    function smallestLotAt(loc: Vec2, isGone: boolean) {
        const lots = search(_lotTree, new geoExtent(loc))
            .filter((lot) => (lot.state === 'gone') === isGone && shapeContains(lot.shape, loc))
            .map((lot) => ({ lot, area: lotExtent(lot).area() }));
        return lots.sort((a, b) => a.area - b.area)[0]?.lot;
    }
    const lotAt = (loc: Vec2) => smallestLotAt(loc, false);

    const inLot = <T extends { loc: Vec2 }>(tree: RBush<Boxed<T>>, lot: Lot) => (
        search(tree, lotExtent(lot)).filter(({ loc }) => shapeContains(lot.shape, loc))
    );

    /** Whether units there were put on a door in this lot from another existing one: the RQA point placed with them keeps
     * the lot they were in */
    const areFromOtherLot = (loc: Vec2, lot: Lot) => search(_rqaTree, new geoExtent(loc)).some(({ link }) => (
        link?.unitId && link.lot && link.lot !== lot.number && (_lots.get(link.lot)?.state ?? 'gone') !== 'gone'
    ));

    /** Units of a lot: without the ones whose house is on two lots, with its door in this one, unless there are only them */
    function unitsOfLot(lot: Lot) {
        const units = inLot(_unitTree, lot);
        const own = units.filter(({ loc }) => !areFromOtherLot(loc, lot));
        return own.length ? own : units;
    }

    /** Lots touching this one, with the same owners */
    const sameOwnersAround = (lot: Lot) => search(_lotTree, lotExtent(lot).padByMeters(1))
        .filter((other) => areNeighboursOfSameOwners(lot, other));

    function propertyAt(loc: Vec2) {
        const lot = lotAt(loc);
        if (!lot) return undefined;
        const hasUnits = (other: Lot) => unitsOfLot(other).length > 0;
        const home = hasUnits(lot) ? lot : sameOwnersAround(lot).find(hasUnits);
        if (!home) return lot;
        const civic = sharedCivic(unitsOfLot(home));
        const lots = [home, ...sameOwnersAround(home).filter((other) => {
            const [southWest, northWest, northEast] = lotExtent(other).polygon();
            return !hasUnits(other)
                && geoSphericalDistance(southWest, northWest) <= MAX_SECOND_LOT_M
                && geoSphericalDistance(northWest, northEast) <= MAX_SECOND_LOT_M
                && inLot(_rqaTree, other).every((point) => point.civic === civic)
                && sameOwnersAround(other).filter(hasUnits).length === 1;
        })];
        return lots.includes(lot) ? { ...home, shape: lots.flatMap(({ shape }) => shape) } : lot;
    }

    function lotPlace(loc: Vec2) {
        const lot = propertyAt(loc);
        if (!lot || missingTiles(loc, lot).length) return undefined;
        const units = unitsOfLot(lot);
        return units.length && areStacked(units) ? { lot, units } : undefined;
    }

    function rqaPointsOf(units: PlacedUnit[]) {
        const [{ loc }] = units;
        const place = lotPlace(loc);
        const extent = (place ? lotExtent(place.lot) : new geoExtent(loc)).padByMeters(MAX_DECLARED_DISTANCE_M);
        const [linked, others] = partition(search(_rqaTree, extent), ({ link }) => Boolean(link?.unitId));
        const own = linked.filter(({ link }) => units.some(({ id }) => id === link!.unitId));
        const civic = place && sharedCivic(place.units);
        if (own.length || !civic) return own;

        const { lot } = place;
        const points = others.filter((point) => {
            if (point.civic !== civic) return false;
            const itsLot = propertyAt(point.loc);
            return itsLot?.number === lot.number || (
                point.declaredLots.includes(lot.number)
                && geoSphericalDistance(point.loc, loc) <= MAX_DECLARED_DISTANCE_M
                && !(itsLot && unitsOfLot(itsLot).some((unit) => unit.civic === civic))
            );
        });
        return points.every((point) => point.loc.join() === points[0].loc.join()) ? points : [];
    }

    function isAlone({ id, loc, civic, link }: PlacedRqaPoint) {
        if (link?.unitId) return false;
        const lot = propertyAt(loc);
        if (missingTiles(loc, lot).length) {
            // The tiles of a lot of several kilometres, e.g. a railway, are never all loaded: only the ones around the point
            // are needed. What follows its units is not known until then (see `lotPlace`).
            if (!lot || missingTiles(loc, lot, new geoExtent(loc).padByMeters(MAX_DECLARED_DISTANCE_M)).length) return false;
            return !inLot(_unitTree, lot).some((unit) => unit.civic === civic);
        }
        const extent = (lot ? lotExtent(lot) : new geoExtent(loc)).padByMeters(MAX_DECLARED_DISTANCE_M);
        return !search(_unitTree, extent).some((unit) => (
            unit.civic === civic && rqaPointsOf([unit]).some((point) => point.id === id)
        ));
    }

    async function sendPending() {
        const saves = [_unitMoves.startSave(), _rqaMoves.startSave()] as const;
        const [{ sent: units }, { sent: rqaPoints }] = saves;
        if (!units.size && !rqaPoints.size) return;
        const points = new Map<string, { ids: string[]; lon: number; lat: number } & Omit<UnitPosition, 'loc'>>();
        for (const [id, { loc: [lon, lat], ...state }] of units) {
            const key = [lon, lat, ...Object.values(pick(state, ['aligned', 'separated', 'approximate', 'maxErrorM']))].join();
            const point = points.get(key);
            if (point) point.ids.push(id);
            else points.set(key, { ids: [id], lon, lat, ...state });
        }
        const isConnected = api.status() === 'connected';
        try {
            await api.request('propertyRegistry.savePoints', {
                points: [...points.values()],
                rqaPoints: [...rqaPoints].map(([id, { loc: [lon, lat], link }]) => ({
                    ids: _rqaIds.get(id)!,
                    moved: link && { lon, lat, link }
                }))
            });
        } catch (error) {
            // With the connection lost before the answer, they can be saved
            if (!isConnected || !(error instanceof AddressApiUnreachable)) saves.forEach(({ refuse }) => refuse());
            throw error;
        }
        saves.forEach(({ accept }) => accept());
    }

    function save() {
        _savesInProgress++;
        tellChange();
        const saving = _lastSave.then(sendPending).finally(() => {
            _savesInProgress--;
            tellChange();
        });
        _lastSave = saving.catch(() => {});
        return saving;
    }

    /** Load again the OSM tags of RQA points at their saved place: a decision can change them */
    async function loadOsmTags(rqaPoints: PlacedRqaPoint[]) {
        const extent = rqaPoints.reduce((sum, { loc }) => sum.extend(loc), new geoExtent()).padByMeters(1);
        const tile = await api.request<RegistryTile>('propertyRegistry.tile', { bounds: extent.rectangle() });
        for (const { ids: [id], osmTags } of tile.rqaPoints) {
            const point = _rqaPoints.get(id);
            if (point) placeRqaPoint({ ...point, osmTags });
        }
    }

    /** Send a decision, then keep what is saved */
    async function sendDecision(
        event: string,
        { units, rqaPoints }: DecidedPlace,
        arg: { decision: DoorDecision; text?: string | null; address?: string }
    ) {
        // An older API would never answer
        if ([...units, ...rqaPoints].some(({ remarks }) => remarks === undefined)) throw new Error(t('address_validation.details.no_answer'));
        const unitIds = units.map(({ id }) => id);
        const isOnPostalCode = arg.decision === 'no_postal_code';
        const isToSave = arg.decision === 'postpone' ? unitIds.some(_unitMoves.isPending)
            : isOnPostalCode && rqaPoints.some(({ id }) => _rqaMoves.isPending(id));
        if (isToSave) await save();
        const rqaIds = rqaPoints.flatMap(({ ids }) => ids);
        const saved = await api.request<SavedDecisions>(event, { unitIds, rqaIds, ...arg });
        for (const id of unitIds) {
            const unit = _units.get(id)!;
            const nothing = { postponed: null, remarks: [], ignoredAddresses: unit.ignoredAddresses && [] };
            placeUnit({ ...unit, ...saved.units[id] ?? nothing });
        }
        for (const { id, ids } of rqaPoints) {
            const remarks = uniqWith(ids.flatMap((rqaId) => saved.rqa[rqaId] ?? []), isEqual);
            const postponed = ids.map((rqaId) => saved.rqa_postponed?.[rqaId]).find(Boolean) ?? null;
            placeRqaPoint({ ..._rqaPoints.get(id)!, postponed, remarks });
        }
        tellChange();
        if (!isOnPostalCode) return;
        // The decision is saved, whatever happens then
        await loadOsmTags(rqaPoints).catch(console.error);
        tellChange();
    }

    const ofSector: Pick<AddressValidation, 'sector' | 'warnings' | 'toProcess'> = {
        sector: _sector,
        warnings: _warnings,
        toProcess: _toProcess
    };

    const deciding: Pick<AddressValidation, 'decide' | 'undoDecision'> = {
        decide: (place, decision, text, address) => sendDecision('propertyRegistry.decide', place, { decision, text, ...(address && { address }) }),
        undoDecision: (place, decision, address) => sendDecision('propertyRegistry.undoDecision', place, { decision, ...(address && { address }) })
    };

    return {
        init() {
            api.onStatus(onStatus);
            _sector.onChange(() => {
                loadWarnings();
                tellChange();
            });
            _warnings.onChange(tellChange);
            _toProcess.onChange(tellChange);
            api.init();
        },

        status: () => api.status(),
        apiUrl: () => api.url(),
        needsReload: () => api.needsReload(),
        loadTiles: (projection) => requestTiles(tilesOf(projection, 1)),
        loadTilesAround: (loc) => requestTiles(tilesOf(projectionOf(new geoExtent(loc)), 1)),
        hasLots: () => _hasLots,
        formerYear: () => _formerYear,
        error: () => _error,
        ...inExtent,
        ...ofHistory,
        ...deciding,
        ...ofSector,
        rqaPointsOf,
        isAlone,

        isRepeated({ loc, address }) {
            const lot = propertyAt(loc);
            if (!lot || inLot(_rqaTree, lot).length > 1) return false;
            return inLot(_unitTree, lot).some(({ addresses }) => (
                addresses.some(({ text, sources }) => text === address.text && sources.includes('RQA'))
            ));
        },

        getError(id) {
            const itemOf = (loc: Vec2, props: Pick<RegistryItem, 'units' | 'rqaPoint'>) => (
                new QAItem(loc, { title: SERVICE }, '', id, props as any) as RegistryItem
            );
            const rqaPoint = _rqaPoints.get(_firstRqaIds.get(id) ?? id);
            if (rqaPoint) return itemOf(rqaPoint.loc, { units: [], rqaPoint });
            const unit = _units.get(id);
            if (!unit) return undefined;
            const units = search(_unitTree, new geoExtent(unit.loc)).sort((a, b) => (a.id < b.id ? -1 : 1));
            return itemOf(unit.loc, { units });
        },

        lotsAt: (loc) => ({ existing: lotAt(loc), former: smallestLotAt(loc, true) }),
        propertyAt,
        lotPlace,

        async addressDetails(unitIds, rqaIds, civics) {
            let timer: number | undefined;
            const timeout = new Promise<never>((_, reject) => {
                timer = window.setTimeout(() => reject(new Error(t('address_validation.details.no_answer'))), DETAILS_TIMEOUT_MS);
            });
            try {
                return await Promise.race([
                    api.request<AddressDetails>('propertyRegistry.addressDetails', { unitIds, rqaIds, civics }),
                    timeout
                ]);
            } finally {
                window.clearTimeout(timer);
            }
        },

        lotClick(loc) {
            const lot = propertyAt(loc);
            const missing = missingTiles(loc, lot);
            if (missing.length) {
                requestTiles(missing);
                return { blocker: 'not_loaded' };
            }
            if (!lot) return { blocker: 'outside_lots' };
            const units = unitsOfLot(lot);
            if (!units.length) return { blocker: 'no_unit' };
            return areStacked(units) ? { units } : { blocker: 'several_places' };
        },

        movesTo({ units, rqaPoints }, location, { separated, door, approximation } = {}) {
            const loc = roundedLoc(location);
            const unitId = units.map(({ id }) => id).sort()[0] ?? null;
            const lot = lotAt([...units, ...rqaPoints][0].loc)?.number ?? null;
            return {
                units: changed(units.map((unit) => {
                    const from = positionOf(unit);
                    // An older API does not save it
                    const taken = unit.maxErrorM === undefined ? undefined : approximation;
                    return { id: unit.id, from, to: { ...from, loc, aligned: true, separated: separated ?? unit.separated, ...taken } };
                })),
                rqaPoints: changed(rqaPoints.map(({ id, link, ...point }) => ({
                    id,
                    from: { loc: point.loc, link },
                    // Not placed with units yet, it follows them because of their lot
                    to: { loc, link: { unitId, lot: link?.unitId ? link.lot : lot, osmNodeId: sentNodeId(door) } }
                })))
            };
        },

        replay({ units, rqaPoints }, side) {
            _unitMoves.replay(units, side);
            // Those not loaded yet are placed once they are
            for (const { id } of units) if (_units.has(id)) placeUnit(_units.get(id)!);
            _rqaMoves.replay(rqaPoints, side);
            for (const { id } of rqaPoints) if (_rqaPoints.has(id)) placeRqaPoint(_rqaPoints.get(id)!);
            tellChange();
        },

        inPlace: ({ units, rqaPoints }) => ({
            units: units.filter(({ id, to }) => isEqual(_unitMoves.position(id), to)),
            rqaPoints: rqaPoints.filter(({ id, to }) => isEqual(_rqaMoves.position(id), to))
        }),

        isPending: _unitMoves.isPending,

        pendingCount: () => _unitMoves.pending().size + _rqaMoves.pending().size,

        pendingMoves: () => ({
            units: changed(_unitMoves.pendingMoves()),
            rqaPoints: changed(_rqaMoves.pendingMoves()).map((move) => ({ ...move, ids: _rqaIds.get(move.id)! }))
        }),

        keptMoves({ units, rqaPoints }) {
            for (const { id, ids } of rqaPoints) _rqaIds.set(id, ids);
            return { units: changed(fromNow(_unitMoves, units)), rqaPoints: changed(fromNow(_rqaMoves, rqaPoints)) };
        },

        isSaving: () => _savesInProgress > 0,

        save,

        unitLoc: (id) => _unitMoves.position(id)?.loc,
        rqaLoc: (id) => _rqaMoves.position(id)?.loc,

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}

export default createAddressValidation(createAddressApi());
