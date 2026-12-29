import RBush, { type BBox } from 'rbush';

import {
    AddressApiUnreachable,
    createAddressApi,
    type AddressApi,
    type AddressApiStatus
} from '../core/address_api';
import {
    areStacked,
    lotIntersects,
    shapeContains,
    type LotClick,
    type PlacedUnit
} from '../core/registry_lots';
import { createRegistryMoves, type UnitMove, type UnitPosition } from '../core/registry_moves';
import { createRegistrySector, type RegistrySector } from '../core/registry_sector';
import type { Lot, RegistryTile, RqaPoint } from '../core/registry_types';
import { geoExtent, geoRawMercator, geoZoomToScale } from '../geo';
import type { Projection } from '../geo/raw_mercator';
import type { Vec2 } from '../geo/vector';
import { QAItem } from '../osm';
import { utilTiler } from '../util';

/** Zoom of the tiles asked to the API, the one of the tiles of the OSM data (`_tileZoom` in osm.js): about 400 m wide
 * in Quebec. It only sets the size of the requests: the zoom of the map from which the units are loaded and shown is
 * the one of the OSM data (`editableDataEnabled`). */
const TILE_ZOOM = 16;

/** Time before asking again for a tile in error, in milliseconds. Chosen by us: the map asks for its tiles each time it
 * is drawn. */
const TILE_RETRY_MS = 10_000;

/** Decimals of the coordinates of OSM: a unit and an OSM node placed by the same click are at the same place */
const COORDINATE_DECIMALS = 7;

/** Units with exactly the same location, selected in iD like the items of the QA services */
export type RegistryItem = QAItem & { units: PlacedUnit[] };

/** Name of the service in the items of iD */
const SERVICE = 'addressValidation';

export interface AddressValidation {
    init(): void;
    status(): AddressApiStatus;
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
    rqaPoints(extent: geoExtent): RqaPoint[];
    /** Item of a unit with the others at its place, by id, undefined when it is not loaded. Its name is the one of the
     * other services of iD. */
    getError(id: string): RegistryItem | undefined;
    /** Existing lot of a location, the smallest one when there are several */
    lotAt(loc: Vec2): Lot | undefined;
    /** Units placed by a click at this location. Without request, unless its lot is not all loaded: the missing tiles
     * are then asked for. */
    lotClick(loc: Vec2): LotClick;
    /** Moves placing these units on their door at this location, not applied yet: none for a unit already there */
    movesTo(units: PlacedUnit[], loc: Vec2): UnitMove[];
    /** Put the units where they were after (`to`) or before (`from`) these moves, without saving them */
    replay(moves: UnitMove[], side: 'from' | 'to'): void;
    /** Number of units moved but not saved */
    pendingCount(): number;
    isSaving(): boolean;
    /** Save the moved units, after the save already started. Rejects, all of them staying pending, when the API refuses
     * or does not answer. Without any, sends nothing. */
    save(): Promise<void>;
    /** Active sector and its units to align */
    sector: RegistrySector;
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

const lotExtent = (lot: Lot) => lot.shape.reduce(
    (extent, [outline]) => outline.reduce((sum, loc) => sum.extend(loc), extent),
    new geoExtent()
);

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

const rounded = (degrees: number) => Number(degrees.toFixed(COORDINATE_DECIMALS));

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
    const _unitTree = new RBush<Boxed<PlacedUnit>>();
    const _rqaTree = new RBush<Boxed<RqaPoint>>();
    const _moves = createRegistryMoves();
    const _sector = createRegistrySector(api, _moves.position);
    let _hasLots: boolean | null = null;
    let _formerYear: number | null = null;
    let _error: string | null = null;
    let _savesInProgress = 0;
    /** The last save, in error or not */
    let _lastSave = Promise.resolve();
    const _handlers: (() => void)[] = [];

    function changed() {
        for (const handler of _handlers) handler();
    }

    function onStatus() {
        if (api.status() === 'connected') {
            // The tiles lost with the connection are asked for again at once
            for (const [id, state] of _tiles) {
                if (typeof state === 'object') _tiles.delete(id);
            }
            _error = null;
        }
        changed();
    }

    /** Put a unit where it is now */
    function placeUnit(id: string, unit: Omit<PlacedUnit, keyof UnitPosition>) {
        const former = _units.get(id);
        if (former) _unitTree.remove(pointBox(former, former.loc), (a, b) => a.data.id === b.data.id);
        const placed = { ...unit, ..._moves.position(id)! };
        _units.set(id, placed);
        _unitTree.insert(pointBox(placed, placed.loc));
    }

    function addTile({ lots, formerYear, units, rqaPoints }: RegistryTile) {
        _hasLots = lots !== null;
        _formerYear = formerYear;
        // A lot over several tiles is in each of them
        const newLots = (lots ?? []).filter(({ number }) => !_lots.has(number));
        for (const lot of newLots) _lots.set(lot.number, lot);
        _lotTree.load(newLots.map((lot) => boxed(lot, lotExtent(lot))));
        for (const { lon, lat, aligned, ...unit } of units) {
            _moves.load(unit.id, { loc: [lon, lat], aligned });
            placeUnit(unit.id, unit);
        }
        _rqaTree.load(rqaPoints.map((point) => pointBox(point, [point.lon, point.lat])));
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
        changed();
    }

    function requestTiles(tiles: Tile[]) {
        if (api.status() !== 'connected') return;
        for (const tile of tiles) {
            const state = _tiles.get(tile.id);
            const isRequested = typeof state === 'object' ? Date.now() - state.failedAt < TILE_RETRY_MS : state;
            if (!isRequested) loadTile(tile);
        }
    }

    const missingOf = (tiles: Tile[]) => tiles.filter(({ id }) => _tiles.get(id) !== 'loaded');

    const search = <T>(tree: RBush<Boxed<T>>, extent: geoExtent) => tree.search(extent.bbox()).map(({ data }) => data);

    function lotAt(loc: Vec2) {
        const lots = search(_lotTree, new geoExtent(loc))
            .filter((lot) => lot.state !== 'gone' && shapeContains(lot.shape, loc))
            .map((lot) => ({ lot, area: lotExtent(lot).area() }));
        return lots.sort((a, b) => a.area - b.area)[0]?.lot;
    }

    async function sendPending() {
        const { sent, accept, refuse } = _moves.startSave();
        if (!sent.size) return;
        const points = new Map<string, { ids: string[]; lon: number; lat: number; aligned: boolean | null }>();
        for (const [id, { loc: [lon, lat], aligned }] of sent) {
            const key = [lon, lat, aligned].join();
            const point = points.get(key);
            if (point) point.ids.push(id);
            else points.set(key, { ids: [id], lon, lat, aligned });
        }
        const isConnected = api.status() === 'connected';
        try {
            await api.request('propertyRegistry.savePoints', { points: [...points.values()] });
        } catch (error) {
            // With the connection lost before the answer, they can be saved
            if (!isConnected || !(error instanceof AddressApiUnreachable)) refuse();
            throw error;
        }
        accept();
    }

    return {
        init() {
            api.onStatus(onStatus);
            _sector.onChange(changed);
            api.init();
        },

        status: () => api.status(),
        needsReload: () => api.needsReload(),
        loadTiles: (projection) => requestTiles(tilesOf(projection, 1)),
        loadTilesAround: (loc) => requestTiles(tilesOf(projectionOf(new geoExtent(loc)), 1)),
        hasLots: () => _hasLots,
        formerYear: () => _formerYear,
        error: () => _error,
        lots: (extent) => search(_lotTree, extent),
        units: (extent) => search(_unitTree, extent),
        rqaPoints: (extent) => search(_rqaTree, extent),

        getError(id) {
            const unit = _units.get(id);
            if (!unit) return undefined;
            const units = search(_unitTree, new geoExtent(unit.loc)).sort((a, b) => (a.id < b.id ? -1 : 1));
            return new QAItem(unit.loc, { title: SERVICE }, '', id, { units } as any) as RegistryItem;
        },

        lotAt,

        lotClick(loc) {
            const lot = lotAt(loc);
            const extent = lot ? lotExtent(lot) : new geoExtent(loc);
            const missing = missingOf(tilesOf(projectionOf(extent), 0))
                .filter((tile) => !lot || lotIntersects(lot, tile.extent));
            if (missing.length) {
                requestTiles(missing);
                return { blocker: 'not_loaded' };
            }
            if (!lot) return { blocker: 'outside_lots' };
            const units = search(_unitTree, extent).filter((unit) => shapeContains(lot.shape, unit.loc));
            if (!units.length) return { blocker: 'no_unit' };
            return areStacked(units) ? { units } : { blocker: 'several_places' };
        },

        movesTo(units, loc) {
            const to: UnitPosition = { loc: [rounded(loc[0]), rounded(loc[1])], aligned: true };
            return units
                .map(({ id }) => ({ id, from: _moves.position(id)!, to }))
                .filter(({ from }) => !from.aligned || from.loc.join() !== to.loc.join());
        },

        replay(moves, side) {
            _moves.replay(moves, side);
            for (const { id } of moves) placeUnit(id, _units.get(id)!);
            changed();
        },

        pendingCount: () => _moves.pending().size,
        isSaving: () => _savesInProgress > 0,

        save() {
            _savesInProgress++;
            changed();
            const save = _lastSave.then(sendPending).finally(() => {
                _savesInProgress--;
                changed();
            });
            _lastSave = save.catch(() => {});
            return save;
        },

        sector: _sector,

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}

export default createAddressValidation(createAddressApi());
