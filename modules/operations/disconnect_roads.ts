import { t } from '../core/localizer';
import { actionDisconnectRoads, actionDisconnectRoadsNodeIds } from '../actions/disconnect_roads';
import { behaviorOperation } from '../behavior/operation';
import { geoRawMercator, geoZoomToScale } from '../geo';
import { uiCmd } from '../ui/cmd';
import { utilArrayUniq, utilTiler } from '../util/index';
import type { coreGraph } from '../core';
import type { CreateOperation, Operation } from '../core/history';
import type { Vec2 } from '../geo/vector';
import type { EntityId, OsmEntity, osmWay } from '../osm';

/**
 * Most data tiles of the OSM service loaded for the selected areas: about 3.4 km by 3.4 km at the
 * latitude of Québec, at most as many requests to the API (chosen by us, so that a river or a
 * forest is not downloaded whole).
 */
const MAX_LOADED_TILES = 64;

/** A data tile of the OSM service, as `utilTiler` gives it */
type DataTile = { id: string; extent: { center(): Vec2 } };

/** Members of the OSM service used to download the data around the areas; the service is authored in JS */
type DataService = {
    tileZoom(): number;
    isDataLoaded(loc: Vec2): boolean;
    loadTile(tile: DataTile, callback: (err: unknown, result?: { data: OsmEntity[] }) => void): void;
    on(type: string, listener: (() => void) | null): void;
};

/** Setters of the flash of the footer used here; the flash is authored in JS */
type Flash = {
    (): void;
    iconName(name: string): Flash;
    iconClass(name: string): Flash;
    label(label: unknown): Flash;
};

/**
 * Outline ways of an area this operation may detach from roads: the way itself
 * for an area drawn as a closed way, the downloaded member ways for a multipolygon.
 * Buildings are left out (a building keeps its entrances connected to paths),
 * and so are road and railway areas (a pedestrian square must stay connected to
 * the streets).
 * @param entity - a selected entity, `undefined` when it is not in the graph
 * @param graph - the graph holding the entity
 * @returns the outline ways, or `undefined` when the entity is not such an area
 */
function outlineWays(entity: OsmEntity | undefined, graph: coreGraph): osmWay[] | undefined {
    if (!entity || entity.geometry(graph) !== 'area') return undefined;
    const tags = entity.tags;
    if (tags.building || tags['building:part'] || tags.highway || tags.railway) return undefined;
    if (entity.type === 'way') return [entity];
    if (entity.type !== 'relation') return undefined;
    return entity.members
        .map((member) => graph.hasEntity(member.id))
        .filter((member): member is osmWay => member?.type === 'way');
}

/**
 * Data tiles of the OSM service that cover the bounding box of each way, each one once. Same
 * computation as `loadTileAtLoc` of the service, over the box instead of a point.
 * @param ways - the outline ways, with their nodes in the graph
 * @param graph - the graph holding the ways
 * @param tileZoom - zoom of the data tiles of the service
 */
function dataTilesCovering(ways: osmWay[], graph: coreGraph, tileZoom: number): DataTile[] {
    const tiles = new Map<string, DataTile>();
    const k = geoZoomToScale(tileZoom + 1);
    for (const way of ways) {
        const extent = way.extent(graph);
        const [left, top] = geoRawMercator().scale(k)([extent[0][0], extent[1][1]]);
        const [right, bottom] = geoRawMercator().scale(k)([extent[1][0], extent[0][1]]);
        const projection = geoRawMercator()
            .transform({ k, x: -left, y: -top })
            .clipExtent([[0, 0], [right - left, bottom - top]]);
        for (const tile of utilTiler().zoomExtent([tileZoom, tileZoom]).getTiles(projection)) {
            tiles.set(tile.id, tile);
        }
    }
    return [...tiles.values()];
}

/**
 * Operation that detaches the selected areas (landuse, grass, flowerbed...)
 * from the road and railway lines glued to their outlines. The areas stay connected to
 * every other feature, and their new nodes do not get the tags of the road nodes.
 *
 * Available when every selected feature is an area other than a building or a
 * road, and at least one of their nodes is on a road or railway line, or the data
 * around them is not all downloaded: the roads glued to them may not be known yet.
 * The operation then downloads the data tiles that cover the areas, up to
 * `MAX_LOADED_TILES`, and detaches the areas from every road found.
 *
 * @param context - the iD application context
 * @param selectedIDs - currently selected entity ids
 * @returns the operation function, with the usual operation metadata attached
 */
export const operationDisconnectRoads: CreateOperation = (context, selectedIDs) => {
    const multi = selectedIDs.length === 1 ? 'single' : 'multiple';
    const graph: coreGraph = context.graph();
    const outlines = selectedIDs.map((id: EntityId) => outlineWays(graph.hasEntity(id), graph));
    // nothing is detached unless every selected feature is a detachable area
    const ways = outlines.every((outline) => outline !== undefined) ? utilArrayUniq(outlines.flat()) : [];
    const nodeIds = utilArrayUniq(ways.flatMap((way) => actionDisconnectRoadsNodeIds(graph, way.id)));
    const osm = context.connection() as unknown as DataService | undefined;
    const tiles = osm && !context.inIntro() ? dataTilesCovering(ways, graph, osm.tileZoom()) : [];
    const missingTiles = () => tiles.filter((tile) => !osm!.isDataLoaded(tile.extent.center()));


    const operation: Operation = function() {
        const missing = missingTiles();
        if (!missing.length) {
            disconnect();
            return;
        }

        flash()
            .iconName('#iD-icon-load')
            .iconClass('')
            .label(t.append('operations.disconnect_roads.loading', { n: missing.length }))();
        // The service calls back each tile it loads, but not a tile that the map is already
        // loading, and the map aborts the tiles out of its view when it moves: once no request
        // is left, the missing tiles are requested again until all of them are loaded.
        const whenLoaded = () => {
            const stillMissing = missingTiles();
            if (stillMissing.length) {
                stillMissing.forEach(loadTile);
                return;
            }
            osm!.on('loaded.disconnect-roads', null);
            disconnect();
        };
        osm!.on('loaded.disconnect-roads', whenLoaded);
        missing.forEach(loadTile);
    };


    function flash() {
        return context.ui().flash as unknown as Flash;
    }


    function loadTile(tile: DataTile) {
        osm!.loadTile(tile, (err, result) => {
            if (!err && result) context.history().merge(result.data);
        });
    }


    /** Detach the areas from the roads of the current graph, which may hold newly loaded ones. */
    function disconnect() {
        const graph: coreGraph = context.graph();
        const loadedWays = utilArrayUniq(selectedIDs.flatMap((id: EntityId) => outlineWays(graph.hasEntity(id), graph) ?? []));
        const refusal = selectedIDs.some(context.hasHiddenConnections) ? 'connected_to_hidden' :
            loadedWays.every((way) => !actionDisconnectRoadsNodeIds(graph, way.id).length) ? 'no_roads' : undefined;
        if (refusal) {
            flash()
                .iconName('#iD-icon-no')
                .iconClass('operation disabled')
                .label(t.append('operations.disconnect_roads.' + refusal + '.' + multi))();
            return;
        }
        context.perform(
            (graph) => loadedWays.reduce((graph, way) => actionDisconnectRoads(way.id)(graph), graph),
            operation.annotation()
        );

        context.validator().validate();
    }


    operation.relatedEntityIds = function() {
        return nodeIds;
    };


    operation.available = function() {
        return ways.length > 0 && (nodeIds.length > 0 || missingTiles().length > 0);
    };


    operation.disabled = function() {
        // no limit on the visible share: a landuse glued to roads is usually larger than the view;
        // the data around the areas is downloaded when the operation runs
        if (tiles.length > MAX_LOADED_TILES) {
            return 'too_large';
        } else if (incompleteRelationIds().length) {
            return 'not_downloaded';
        } else if (selectedIDs.some(context.hasHiddenConnections)) {
            return 'connected_to_hidden';
        }

        return false;


        /** Multipolygons with member ways not downloaded, which are then downloaded */
        function incompleteRelationIds() {
            if (!osm || context.inIntro()) return [];
            const incomplete = selectedIDs.filter((id: EntityId) => {
                const entity = graph.hasEntity(id);
                return entity?.type === 'relation' && entity.members.some((member) => !graph.hasEntity(member.id));
            });
            incomplete.forEach((id: EntityId) => context.loadEntity(id, () => {}));
            return incomplete;
        }
    };


    operation.tooltip = function() {
        const disable = operation.disabled();
        return disable ?
            t.append('operations.disconnect_roads.' + disable + '.' + multi) :
            t.append('operations.disconnect_roads.description.' + multi);
    };


    operation.annotation = function() {
        return t('operations.disconnect_roads.annotation', { n: selectedIDs.length });
    };


    // drawn with the icon of the plain disconnect operation
    operation.icon = function() {
        return '#iD-operation-disconnect';
    };


    operation.id = 'disconnect_roads';
    operation.keys = [uiCmd('⇧' + t('operations.disconnect.key'))];
    operation.title = t.append('operations.disconnect_roads.title');
    operation.behavior = behaviorOperation(context).which(operation);

    return operation;
};
