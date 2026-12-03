import { geoArea as d3_geoArea } from 'd3-geo';

import type { coreGraph } from './graph';
import { prefs } from './preferences';
import { geoExtent } from '../geo/extent';
import { geoPointInPolygon } from '../geo/geom';
import type { Vec2 } from '../geo/vector';
import type { EntityId, OsmEntity } from '../osm';

/**
 * Completeness zones (fork): polygons drawn by the user, in which each mapping task (align
 * the roads, draw the sidewalks, ...) is certified complete on its own. Inside a zone certified
 * for a task, what is not mapped for that task does not exist: the zones give exhaustive labels
 * to train and evaluate models. Zones are never OSM data: they are kept in the browser and
 * exported as a GeoJSON file.
 */

/** Preference holding the zones, as JSON. */
export const COMPLETENESS_ZONES_PREF = 'completeness-zones';
/** Preference holding the id of the selected zone. */
export const SELECTED_COMPLETENESS_ZONE_PREF = 'completeness-zone-selected';

/**
 * Mapping tasks certified separately, in display order; they are also the categories of the
 * action timer. Tasks can be added anywhere in the list, but a slug is stored with the
 * certifications: it never changes once used.
 */
export const COMPLETENESS_TASKS = [
    'sidewalks_crossings_bus_stops',
    'cycleways',
    'align_roads',
    'stop_signs_traffic_signals',
    'highway_attributes',
    'maxspeeds',
    'entrances_non_residential',
    'access_roads_non_residential',
    'access_footways_non_residential',
    'entrances_residential_4_plus',
    'entrances_residential_3_or_less',
    'access_roads_residential_4_plus',
    'access_roads_residential_3_or_less',
    'access_footways_residential_4_plus',
    'access_footways_residential_3_or_less',
    'tracks',
    'pois',
    'buildings_areas',
    'building_parts',
    'building_attributes',
    'parking_areas',
    'parking_capacities',
    'street_parking',
    'landuse',
    'natural',
    'trees',
    'streetlights',
    'post_boxes',
    'benches_picnic_tables',
    'fences',
    'align_railways'
] as const;
export type CompletenessTask = typeof COMPLETENESS_TASKS[number];

const ROAD_HIGHWAYS = new Set([
    'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'motorway_link',
    'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link', 'living_street', 'service', 'pedestrian', 'busway', 'road'
]);
/** Service roads inside a property, the "access roads" tasks */
const DRIVEWAY_SERVICES = new Set(['driveway', 'parking_aisle', 'drive-through']);
const PATH_TAG_KEYS = ['footway', 'cycleway', 'path'];
/** Signs and signals that control traffic at a node of a street */
const TRAFFIC_CONTROL_HIGHWAYS = new Set(['stop', 'give_way', 'traffic_signals']);
/** Keys of a point of interest; `amenity` too, except the values that other tasks hold */
const POI_KEYS = ['shop', 'office', 'craft', 'tourism', 'healthcare'];
const NON_POI_AMENITIES = new Set(['bench', 'post_box', 'parking', 'parking_space', 'parking_entrance', 'waste_basket']);
/** Values of `parking` of an outdoor parking lot; a lot without `parking` is a surface lot */
const OUTDOOR_PARKINGS = new Set(['surface', 'lane', 'street_side']);
/** Railways whose track geometry is aligned; abandoned, razed and platform features are not tracks */
export const RAILWAY_TRACKS = new Set(['rail', 'light_rail', 'subway', 'tram', 'narrow_gauge', 'monorail', 'funicular', 'preserved', 'disused']);

function isWay(entity: OsmEntity) {
    return entity.type === 'way';
}

/** Way or relation, the features that can be areas */
function isLineOrArea(entity: OsmEntity) {
    return entity.type !== 'node';
}

function isRoad(entity: OsmEntity) {
    return isWay(entity) && ROAD_HIGHWAYS.has(entity.tags.highway) && !isDriveway(entity);
}

function isDriveway(entity: OsmEntity) {
    return isWay(entity) && entity.tags.highway === 'service' && DRIVEWAY_SERVICES.has(entity.tags.service);
}

function isSidewalkOrCrossing(entity: OsmEntity) {
    return PATH_TAG_KEYS.some((key) => entity.tags[key] === 'sidewalk' || entity.tags[key] === 'crossing');
}

/**
 * Crossing for pedestrians (`footway`) or bicycles (`cycleway`): a crossing way tagged with that
 * key or `path=crossing`, or a crossing node, whose tags do not tell who crosses.
 */
function isCrossing(entity: OsmEntity, key: 'footway' | 'cycleway') {
    if (entity.type === 'node') return entity.tags.highway === 'crossing';
    return isWay(entity) && (entity.tags[key] === 'crossing' || entity.tags.path === 'crossing');
}

function isBusStop(entity: OsmEntity) {
    return entity.type === 'node' && (entity.tags.highway === 'bus_stop' ||
        (entity.tags.public_transport === 'platform' && entity.tags.bus === 'yes'));
}

/** Footway, path or steps that is neither a sidewalk nor a crossing. */
function isPedestrianPath(entity: OsmEntity) {
    return isWay(entity) && ['footway', 'path', 'steps'].includes(entity.tags.highway) && !isSidewalkOrCrossing(entity);
}

function isEntrance(entity: OsmEntity) {
    return entity.type === 'node' && entity.tags.entrance !== undefined;
}

function isBuilding(entity: OsmEntity) {
    return isLineOrArea(entity) && entity.tags.building !== undefined && entity.tags.building !== 'no';
}

function isPoi(entity: OsmEntity) {
    return POI_KEYS.some((key) => entity.tags[key] !== undefined) ||
        (entity.tags.amenity !== undefined && !NON_POI_AMENITIES.has(entity.tags.amenity));
}

function isOutdoorParking(entity: OsmEntity) {
    return isLineOrArea(entity) && entity.tags.amenity === 'parking' &&
        (entity.tags.parking === undefined || OUTDOOR_PARKINGS.has(entity.tags.parking));
}

/**
 * Whether an entity belongs to a task: what the snapshot of a certification holds. Tags do not
 * tell which kind of site (non-residential, residential of 4 dwellings or more, of 3 or fewer)
 * an entrance, an access road or an access footway serves: the tasks of each kind hold all of
 * them, and the certification tells which ones the user completed. The street tasks (alignment,
 * attributes, maxspeeds, street parking) hold the same roads for the same reason.
 */
const TASK_MEMBERSHIP: Record<CompletenessTask, (entity: OsmEntity) => boolean> = {
    sidewalks_crossings_bus_stops: (entity) => (isWay(entity) && (entity.tags.footway === 'sidewalk' || entity.tags.path === 'sidewalk')) ||
        isCrossing(entity, 'footway') || isBusStop(entity),
    cycleways: (entity) => (isWay(entity) && !isSidewalkOrCrossing(entity) && (entity.tags.highway === 'cycleway' ||
        (isRoad(entity) && Object.keys(entity.tags).some((key) => key.startsWith('cycleway'))))) || isCrossing(entity, 'cycleway'),
    align_roads: isRoad,
    stop_signs_traffic_signals: (entity) => entity.type === 'node' && TRAFFIC_CONTROL_HIGHWAYS.has(entity.tags.highway),
    highway_attributes: isRoad,
    maxspeeds: isRoad,
    entrances_non_residential: isEntrance,
    access_roads_non_residential: isDriveway,
    access_footways_non_residential: isPedestrianPath,
    entrances_residential_4_plus: isEntrance,
    entrances_residential_3_or_less: isEntrance,
    access_roads_residential_4_plus: isDriveway,
    access_roads_residential_3_or_less: isDriveway,
    access_footways_residential_4_plus: isPedestrianPath,
    access_footways_residential_3_or_less: isPedestrianPath,
    tracks: (entity) => isWay(entity) && entity.tags.highway === 'track',
    pois: isPoi,
    // Building footprints, and areas of leisure: pitches, playgrounds, parks, ...
    buildings_areas: (entity) => isBuilding(entity) || (isLineOrArea(entity) && entity.tags.leisure !== undefined),
    building_parts: (entity) => isLineOrArea(entity) && entity.tags['building:part'] !== undefined && entity.tags['building:part'] !== 'no',
    building_attributes: isBuilding,
    parking_areas: isOutdoorParking,
    parking_capacities: isOutdoorParking,
    street_parking: isRoad,
    landuse: (entity) => isLineOrArea(entity) && entity.tags.landuse !== undefined,
    natural: (entity) => isLineOrArea(entity) && entity.tags.natural !== undefined && entity.tags.natural !== 'tree_row',
    trees: (entity) => entity.tags.natural === 'tree' || (isWay(entity) && entity.tags.natural === 'tree_row'),
    streetlights: (entity) => entity.type === 'node' && entity.tags.highway === 'street_lamp',
    post_boxes: (entity) => entity.tags.amenity === 'post_box',
    benches_picnic_tables: (entity) => entity.tags.amenity === 'bench' || entity.tags.leisure === 'picnic_table',
    fences: (entity) => isWay(entity) && entity.tags.barrier === 'fence',
    align_railways: (entity) => isWay(entity) && RAILWAY_TRACKS.has(entity.tags.railway)
};

/** Certification of one task of a zone. */
export type TaskCompletion = {
    /** ISO date of the certification */
    completed_at: string;
    /** background shown at the certification, and the offset (metres east, north) the user set on it */
    imagery: { id: string; name: string; offset_meters: Vec2 };
    /** OSM version and changeset of each feature of the task in the zone at the certification */
    entities: { id: EntityId; version: number; changeset: string }[];
};

export type CompletenessZone = {
    id: string;
    /** ISO date of the drawing */
    created_at: string;
    /** [lon, lat] vertices of the polygon, without repeating the first one */
    ring: Vec2[];
    tasks: Partial<Record<CompletenessTask, TaskCompletion>>;
    /**
     * Seconds spent on each task in the zone, the sum of the sessions recorded with the action
     * timer; kept apart from the certifications, since a task can be timed before it is complete
     */
    times?: Partial<Record<CompletenessTask, number>>;
};

/** Why a task cannot be certified, or `ok`. */
export type CompletionResult = 'ok' | 'unsaved' | 'not_loaded';

function isValidZone(value: any): value is CompletenessZone {
    return typeof value?.id === 'string' && Array.isArray(value.ring) && value.ring.length >= 3 &&
        typeof value.tasks === 'object' && value.tasks !== null;
}

/** The zones stored in the browser, in drawing order; invalid entries are left out. */
export function getCompletenessZones(): CompletenessZone[] {
    try {
        const zones = JSON.parse(prefs(COMPLETENESS_ZONES_PREF) || '[]');
        return Array.isArray(zones) ? zones.filter(isValidZone) : [];
    } catch {
        return [];
    }
}

function saveZones(zones: CompletenessZone[]) {
    prefs(COMPLETENESS_ZONES_PREF, JSON.stringify(zones));
}

/** The selected zone, or undefined. */
export function getSelectedCompletenessZone(): CompletenessZone | undefined {
    const id = prefs(SELECTED_COMPLETENESS_ZONE_PREF);
    return getCompletenessZones().find((zone) => zone.id === id);
}

/** Select a zone by id, or none with null. */
export function setSelectedCompletenessZone(id: string | null): void {
    prefs(SELECTED_COMPLETENESS_ZONE_PREF, id);
}

/**
 * Store a new zone and select it.
 * @param ring - [lon, lat] vertices of the polygon, at least 3, without repeating the first one
 * @param now - date of the drawing
 * @returns the zone
 */
export function addCompletenessZone(ring: Vec2[], now = new Date()): CompletenessZone {
    if (ring.length < 3) throw new Error('a completeness zone needs at least 3 vertices');
    const zone: CompletenessZone = {
        id: `zone-${now.getTime().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
        created_at: now.toISOString(),
        ring: ring.map(([lon, lat]) => [lon, lat] as Vec2),
        tasks: {}
    };
    saveZones([...getCompletenessZones(), zone]);
    setSelectedCompletenessZone(zone.id);
    return zone;
}

/** Delete a zone and its certifications. */
export function removeCompletenessZone(id: string): void {
    saveZones(getCompletenessZones().filter((zone) => zone.id !== id));
    if (prefs(SELECTED_COMPLETENESS_ZONE_PREF) === id) setSelectedCompletenessZone(null);
}

/** [west, south, east, north] of a zone. */
export function completenessZoneBbox(zone: CompletenessZone): [number, number, number, number] {
    const lons = zone.ring.map(([lon]) => lon);
    const lats = zone.ring.map(([, lat]) => lat);
    return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Surface of the Earth in square metres, to convert a solid angle (http://gis.stackexchange.com/a/124857/40446) */
const EARTH_SURFACE_SQUARE_METERS = 510065621724000;

/** Decimals of the area of a zone shown in square kilometres: 0.001 km² = 1000 m², enough for small zones */
export const COMPLETENESS_ZONE_AREA_DECIMALS = 3;

/**
 * Area of a zone in square kilometres, whatever the winding order of its ring. Same computation
 * as `osmWay.area` and the measurement panel, which work on ways of the graph: a zone is not one.
 */
export function completenessZoneAreaSquareKm(zone: CompletenessZone): number {
    const ring = [...zone.ring, zone.ring[0]];
    let steradians = d3_geoArea({ type: 'Polygon', coordinates: [ring] });
    // d3 takes a counterclockwise ring as the rest of the sphere (zones never span a hemisphere)
    if (steradians > 2 * Math.PI) steradians = d3_geoArea({ type: 'Polygon', coordinates: [ring.reverse()] });
    return steradians / (4 * Math.PI) * EARTH_SURFACE_SQUARE_METERS / 1e6;
}

/** Extent of a zone, for spatial queries of the editor. */
export function completenessZoneExtent(zone: CompletenessZone) {
    const [west, south, east, north] = completenessZoneBbox(zone);
    return geoExtent([west, south], [east, north]);
}

/** Whether an entity has a node in the zone (a way or relation crossing its edge counts). */
function isInZone(entity: OsmEntity, zone: CompletenessZone, graph: coreGraph, depth = 0): boolean {
    if (entity.type === 'node') return geoPointInPolygon(entity.loc, zone.ring);
    if (entity.type === 'way') return entity.nodes.some((id) => geoPointInPolygon(graph.entity(id).loc, zone.ring));
    return depth === 0 && entity.members.some((member) => {
        const child = graph.hasEntity(member.id);
        return child !== undefined && isInZone(child, zone, graph, depth + 1);
    });
}

/**
 * The features of a task in a zone.
 * @param zone - the zone
 * @param task - the task
 * @param candidates - entities of the zone's extent (`history.intersects`)
 * @param graph - the graph of the candidates
 */
export function completenessTaskEntities(zone: CompletenessZone, task: CompletenessTask, candidates: OsmEntity[], graph: coreGraph): OsmEntity[] {
    return candidates.filter((entity) => TASK_MEMBERSHIP[task](entity) && isInZone(entity, zone, graph));
}

/**
 * Certify a task of a zone complete, with a snapshot of its features.
 * A certification records uploaded data only: it is refused while the task has unsaved
 * changes in the zone, and while the data of the zone is not entirely loaded.
 * @param args.zoneId - the zone
 * @param args.task - the task
 * @param args.candidates - entities of the zone's extent in the current graph
 * @param args.graph - the current graph
 * @param args.changed - entities created, modified or deleted since the last upload, each with the
 *   graph where it is (the current graph, or the base graph for a deleted one)
 * @param args.isLoaded - whether the OSM data at a location is loaded
 * @param args.imagery - the background shown and its offset
 * @param args.now - date of the certification
 * @returns `ok`, or why the task was not certified
 */
export function completeCompletenessTask(args: {
    zoneId: string;
    task: CompletenessTask;
    candidates: OsmEntity[];
    graph: coreGraph;
    changed: { entity: OsmEntity; graph: coreGraph }[];
    isLoaded: (loc: Vec2) => boolean;
    imagery: TaskCompletion['imagery'];
    now?: Date;
}): CompletionResult {
    const { zoneId, task, candidates, graph, changed, isLoaded, imagery, now = new Date() } = args;
    const zones = getCompletenessZones();
    const zone = zones.find((item) => item.id === zoneId);
    if (!zone) throw new Error(`unknown completeness zone ${zoneId}`);
    if (!zone.ring.every(isLoaded)) return 'not_loaded';
    if (changed.some((change) => TASK_MEMBERSHIP[task](change.entity) && isInZone(change.entity, zone, change.graph))) {
        return 'unsaved';
    }
    const entities = completenessTaskEntities(zone, task, candidates, graph);
    if (entities.some((entity) => entity.version === undefined)) return 'unsaved';
    zone.tasks[task] = {
        completed_at: now.toISOString(),
        imagery,
        entities: entities.map((entity) => ({ id: entity.id, version: Number(entity.version), changeset: String(entity.changeset) }))
    };
    saveZones(zones);
    return 'ok';
}

/** Withdraw the certification of a task of a zone. */
export function reopenCompletenessTask(zoneId: string, task: CompletenessTask): void {
    const zones = getCompletenessZones();
    const zone = zones.find((item) => item.id === zoneId);
    if (!zone) return;
    delete zone.tasks[task];
    saveZones(zones);
}

/**
 * Add a session timed by hand to the time spent on a task of a zone.
 * @param zoneId - the zone
 * @param task - the task
 * @param seconds - duration of the session, a positive whole number of seconds
 */
export function addCompletenessTaskTime(zoneId: string, task: CompletenessTask, seconds: number): void {
    if (!Number.isInteger(seconds) || seconds <= 0) throw new Error(`invalid duration ${seconds}`);
    const zones = getCompletenessZones();
    const zone = zones.find((item) => item.id === zoneId);
    if (!zone) throw new Error(`unknown completeness zone ${zoneId}`);
    zone.times = { ...zone.times, [task]: (zone.times?.[task] ?? 0) + seconds };
    saveZones(zones);
}

/**
 * The tasks of a zone for the export: the certification of each certified task, and the time
 * spent on each timed task as `time_seconds`.
 */
function exportedTasks(zone: CompletenessZone) {
    const tasks: Partial<Record<CompletenessTask, Partial<TaskCompletion> & { time_seconds?: number }>> = {};
    COMPLETENESS_TASKS.forEach((task) => {
        const completion = zone.tasks[task];
        const seconds = zone.times?.[task];
        if (!completion && seconds === undefined) return;
        tasks[task] = { ...completion, ...(seconds === undefined ? {} : { time_seconds: seconds }) };
    });
    return tasks;
}

/** The zones as a GeoJSON FeatureCollection of polygons, their certifications and times in the properties. */
export function completenessZonesGeoJSON(zones: CompletenessZone[]) {
    return {
        type: 'FeatureCollection',
        features: zones.map((zone) => ({
            type: 'Feature',
            id: zone.id,
            geometry: { type: 'Polygon', coordinates: [[...zone.ring, zone.ring[0]]] },
            properties: { id: zone.id, created_at: zone.created_at, tasks: exportedTasks(zone) }
        }))
    };
}
