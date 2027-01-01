import type { Vec2 } from '../geo/vector';
import { osmIsInterestingTag, type OsmEntity, type osmNode } from '../osm';
import type { coreGraph } from './graph';

/** Doors of OSM, and civic numbers of OSM and of the property registry, to link its units with their door (fork) */

/** Decimals of the coordinates of OSM: a point and an OSM node placed by the same click are at the same place */
const COORDINATE_DECIMALS = 7;

/** Keys of what is not a door, even with an entrance or an address */
const POI_KEYS = [
    'amenity', 'club', 'craft', 'emergency', 'healthcare', 'historic', 'leisure', 'man_made', 'office',
    'public_transport', 'railway', 'shop', 'tourism'
];

/** Keys, besides the uninteresting ones for iD, about the data of an address and not about what is there */
const ADDRESS_NOTE_KEYS = /^(addr:.+|note|fixme|check_date(:.+)?|accuracy:meters)$/;

/** One civic number with its suffix, as in OSM: `12`, `12A`, `12-a` */
const CIVIC = /^(\d+)[- ]?([a-z]?)$/i;

/**
 * Civic number written as the address API does, e.g. `12A`.
 * @param housenumber Value of `addr:housenumber`
 * @returns null for several numbers, a unit, or none
 */
export function civicOf(housenumber: string | undefined): string | null {
    const [, number, suffix] = CIVIC.exec(housenumber?.trim() ?? '') ?? [];
    return number ? number + suffix.toUpperCase() : null;
}

/** Civic number of all these units, null when they differ or when one has none, or several */
export function sharedCivic(units: { civic: string | null }[]): string | null {
    const [first] = units;
    return units.every(({ civic }) => civic === first.civic) ? first.civic : null;
}

/** Coordinates of a location with the decimals of OSM */
export function roundedLoc([lon, lat]: Vec2): Vec2 {
    return [Number(lon.toFixed(COORDINATE_DECIMALS)), Number(lat.toFixed(COORDINATE_DECIMALS))];
}

/** Whether two locations are the same with the decimals of OSM */
export function isSamePoint(a: Vec2, b: Vec2): boolean {
    return roundedLoc(a).join() === roundedLoc(b).join();
}

/** Whether an OSM element is on an address interpolation line, whose ends are not on the doors */
export function isInterpolationEnd(graph: coreGraph, entity: OsmEntity): boolean {
    return graph.parentWays(entity).some((way) => way.tags['addr:interpolation']);
}

/** Whether a node is a door: an entrance, or an address with nothing else, which is not a shop or another point of
 * interest, nor the end of an address interpolation line */
export function isDoor(graph: coreGraph, node: osmNode): boolean {
    const { tags } = node;
    const isEntrance = Boolean(tags.entrance || tags['routing:entrance']);
    const isAddress = () => Boolean(tags['addr:housenumber'])
        && Object.keys(tags).every((key) => ADDRESS_NOTE_KEYS.test(key) || !osmIsInterestingTag(key));
    return (isEntrance ? !POI_KEYS.some((key) => tags[key]) : isAddress())
        && !isInterpolationEnd(graph, node);
}
