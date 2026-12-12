import type { coreGraph } from './graph';
import { prefs } from './preferences';
import { geoMetersToLat, geoMetersToLon } from '../geo/geo';
import { geoPathHasIntersections, geoPointInPolygon } from '../geo/geom';
import { geoVecEqual } from '../geo/vector';
import type { Vec2 } from '../geo/vector';
import type { OsmEntity } from '../osm';
import { RAILWAY_TRACKS } from './completeness_zones';

/**
 * Regions of the completeness zones (fork): areas copied from OSM (a closed way, a multipolygon
 * or a boundary relation) in which random zones are drawn, to sample mapping tasks without
 * choosing where. Like the zones, they are kept in the browser, never in OSM.
 */

/** Preference holding the regions, as JSON. */
export const COMPLETENESS_REGIONS_PREF = 'completeness-regions';
/** Preferences of the random zones: width (east-west) and height (north-south) in metres, and what they must hold. */
export const RANDOM_ZONE_WIDTH_PREF = 'completeness-random-zone-width';
export const RANDOM_ZONE_HEIGHT_PREF = 'completeness-random-zone-height';
export const RANDOM_ZONE_REQUIREMENT_PREF = 'completeness-random-zone-requirement';
/** Size of a random zone when the preference is not set or not valid, in metres (chosen by us: a few blocks of a city) */
export const DEFAULT_RANDOM_ZONE_SIZE_METERS = 500;
/** Decimals kept for the coordinates of a region: 1e-6 degree is about 0.1 m, and keeps the preference small */
const COORDINATE_DECIMALS = 6;

export type CompletenessRegion = {
    /** OSM id of the feature the region was copied from (`w123`, `r456`) */
    id: string;
    name: string;
    /** closed [lon, lat] rings of the area, outers and inners: a point is in the region when it is in an odd number of them */
    rings: Vec2[][];
};

function isValidRegion(value: any): value is CompletenessRegion {
    return typeof value?.id === 'string' && typeof value.name === 'string' && Array.isArray(value.rings) && value.rings.length > 0;
}

/** The regions stored in the browser, in the order they were added; invalid entries are left out. */
export function getCompletenessRegions(): CompletenessRegion[] {
    try {
        const regions = JSON.parse(prefs(COMPLETENESS_REGIONS_PREF) || '[]');
        return Array.isArray(regions) ? regions.filter(isValidRegion) : [];
    } catch {
        return [];
    }
}

function saveRegions(regions: CompletenessRegion[]) {
    prefs(COMPLETENESS_REGIONS_PREF, JSON.stringify(regions));
}

function roundCoordinate(value: number) {
    return Number(value.toFixed(COORDINATE_DECIMALS));
}

/**
 * Store a region, or replace the region copied from the same feature.
 * @param region - the region; its coordinates are rounded to 6 decimals
 * @returns the region stored
 */
export function addCompletenessRegion(region: CompletenessRegion): CompletenessRegion {
    if (!region.rings.some((ring) => ring.length >= 4)) throw new Error('a region needs a closed ring of at least 3 vertices');
    const stored = {
        ...region,
        rings: region.rings.map((ring) => ring.map(([lon, lat]) => [roundCoordinate(lon), roundCoordinate(lat)] as Vec2))
    };
    saveRegions([...getCompletenessRegions().filter((item) => item.id !== region.id), stored]);
    return stored;
}

/**
 * Closed rings of an area feature, to copy it as a region: the nodes of a closed way, or the
 * outer and inner rings of a relation (multipolygon or boundary), whose members must all be in
 * the graph.
 * @param entity - the feature
 * @param graph - a graph holding its nodes and members
 * @returns the rings, empty when the feature is not an area
 */
export function regionRingsOf(entity: OsmEntity, graph: coreGraph): Vec2[][] {
    if (entity.type === 'way') {
        if (!entity.isClosed() || entity.nodes.length < 4) return [];
        return [entity.nodes.map((id) => graph.entity(id).loc)];
    }
    if (entity.type !== 'relation') return [];
    return entity.multipolygon(graph).flat().filter((ring) => ring.length >= 4 && geoVecEqual(ring[0], ring[ring.length - 1]));
}

/** Delete a region; the zones drawn in it are kept. */
export function removeCompletenessRegion(id: string): void {
    saveRegions(getCompletenessRegions().filter((region) => region.id !== id));
}

/** Whether a [lon, lat] point is in the region (even-odd rule over all its rings). */
export function isInCompletenessRegion(region: CompletenessRegion, point: Vec2): boolean {
    return region.rings.filter((ring) => geoPointInPolygon(point, ring)).length % 2 === 1;
}

/** Size of the random zones, in metres, from the preferences. */
export function randomZoneSizeMeters(): { width: number; height: number } {
    const read = (key: string) => {
        const value = Number(prefs(key));
        return Number.isFinite(value) && value > 0 ? value : DEFAULT_RANDOM_ZONE_SIZE_METERS;
    };
    return { width: read(RANDOM_ZONE_WIDTH_PREF), height: read(RANDOM_ZONE_HEIGHT_PREF) };
}

/**
 * What a random zone must hold: a street, a cycleway, a footway, any highway (road, path or
 * track), a railway, any OSM feature (`any`), or nothing (`none`): a zone completely random,
 * which may be in water or woods.
 */
export const RANDOM_ZONE_REQUIREMENTS = ['street', 'cycleway', 'footway', 'highway', 'railway', 'any', 'none'] as const;
export type RandomZoneRequirement = typeof RANDOM_ZONE_REQUIREMENTS[number];
/** The requirements that features must meet, checked on the data around the zone */
export type RandomZoneFeatureRequirement = Exclude<RandomZoneRequirement, 'none'>;
const DEFAULT_RANDOM_ZONE_REQUIREMENT: RandomZoneRequirement = 'highway';

/**
 * Streets of a neighbourhood and arterials, without motorways and their links, which have
 * neither sidewalks nor entrances; service roads and tracks are not streets either.
 */
const STREET_HIGHWAYS = new Set([
    'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential', 'living_street',
    'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link'
]);
const FOOTWAY_HIGHWAYS = new Set(['footway', 'path', 'steps', 'pedestrian']);

/** Tags of the ways that meet each requirement but `any`, which any node or way meets. */
const REQUIRED_WAY_TAGS: Record<Exclude<RandomZoneFeatureRequirement, 'any'>, (tags: Record<string, string>) => boolean> = {
    street: (tags) => STREET_HIGHWAYS.has(tags.highway),
    cycleway: (tags) => tags.highway === 'cycleway',
    footway: (tags) => FOOTWAY_HIGHWAYS.has(tags.highway),
    highway: (tags) => tags.highway !== undefined,
    railway: (tags) => RAILWAY_TRACKS.has(tags.railway)
};

/** What a random zone must hold, from the preferences; a highway when not set or not valid. */
export function randomZoneRequirement(): RandomZoneRequirement {
    const value = prefs(RANDOM_ZONE_REQUIREMENT_PREF);
    return RANDOM_ZONE_REQUIREMENTS.find((requirement) => requirement === value) ?? DEFAULT_RANDOM_ZONE_REQUIREMENT;
}

/** Draws of a point in the bounding box of a region before giving up, for regions much smaller than their box */
const MAX_POINT_DRAWS = 10000;

/**
 * A random point of the region, uniform over its area: the latitude is drawn uniform in its
 * sine (equal areas of the sphere), the longitude uniform, and points outside the region are
 * drawn again.
 * @param region - the region
 * @param random - source of numbers in [0, 1)
 * @returns the point, or undefined when none was found in the region
 */
export function randomPointInRegion(region: CompletenessRegion, random: () => number = Math.random): Vec2 | undefined {
    const points = region.rings.flat();
    const lons = points.map(([lon]) => lon);
    const lats = points.map(([, lat]) => lat);
    const [west, east] = [Math.min(...lons), Math.max(...lons)];
    const sinSouth = Math.sin(Math.min(...lats) * Math.PI / 180);
    const sinNorth = Math.sin(Math.max(...lats) * Math.PI / 180);
    for (let draw = 0; draw < MAX_POINT_DRAWS; draw++) {
        const lon = west + random() * (east - west);
        const lat = Math.asin(sinSouth + random() * (sinNorth - sinSouth)) * 180 / Math.PI;
        if (isInCompletenessRegion(region, [lon, lat])) return [lon, lat];
    }
    return undefined;
}

/**
 * Rectangle centred on a point, aligned north-south.
 * @param center - [lon, lat]
 * @param widthMeters - east-west size
 * @param heightMeters - north-south size
 * @returns its 4 [lon, lat] vertices, south-west first, counterclockwise, without repeating the first one
 */
export function rectangleAround(center: Vec2, widthMeters: number, heightMeters: number): Vec2[] {
    const [lon, lat] = center;
    const halfWidth = geoMetersToLon(widthMeters / 2, lat);
    const halfHeight = geoMetersToLat(heightMeters / 2);
    return [
        [lon - halfWidth, lat - halfHeight],
        [lon + halfWidth, lat - halfHeight],
        [lon + halfWidth, lat + halfHeight],
        [lon - halfWidth, lat + halfHeight]
    ];
}

/**
 * Whether OSM features meeting a requirement touch or cross a zone: a node inside it, or a way
 * with a node inside it or crossing its edge. A polygon that holds the whole zone does not
 * count, so that a zone in the middle of a lake or a wood holds nothing.
 * @param ring - [lon, lat] vertices of the zone, without repeating the first one
 * @param entities - nodes and ways around the zone, with the nodes of the ways
 * @param requirement - what must be in the zone; only `any` counts the nodes
 */
export function zoneHoldsFeatures(ring: Vec2[], entities: OsmEntity[], requirement: RandomZoneFeatureRequirement): boolean {
    const closedRing = [...ring, ring[0]];
    const locs = new Map<string, Vec2>();
    entities.forEach((entity) => {
        if (entity.type === 'node') locs.set(entity.id, entity.loc);
    });
    const isInside = (loc: Vec2) => geoPointInPolygon(loc, ring);

    return entities.some((entity) => {
        if (entity.type === 'node') return requirement === 'any' && isInside(entity.loc);
        if (entity.type !== 'way') return false;
        if (requirement !== 'any' && !REQUIRED_WAY_TAGS[requirement](entity.tags)) return false;
        const path = entity.nodes.map((id) => locs.get(id)).filter((loc): loc is Vec2 => loc !== undefined);
        return path.some(isInside) || geoPathHasIntersections(path, closedRing);
    });
}
