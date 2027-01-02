import type { coreGraph } from '../core/graph';
import { civicOf, isDoor, isInterpolationEnd } from '../core/registry_doors';
import type { RegistryAddress } from '../core/registry_types';
import type { geoExtent } from '../geo';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { utilStripDiacritics } from '../util/util';

/** Sources of the addresses of the property registry and of the RQA (fork): the ones given by the address API, and OSM
 * as it is edited in iD */

/** Largest distance between an address and the OSM one with its number and street, in metres: the one used by the address
 * API, whose RQA points are not all on their door (`MAX_UNMOVED_OSM_DISTANCE_M` of address_integrator) */
export const MAX_DISTANCE_M = 150;

/** Whether an OSM element with an address is a node which is not a door, e.g. a shop */
const isPoi = (graph: coreGraph, entity: OsmEntity) => entity.type === 'node' && !isDoor(graph, entity);

/** Name of a street without its section in parentheses, e.g. `1re Rue (Chomedey)`, case, accents nor punctuation */
function streetKey(name: string): string {
    return utilStripDiacritics(name.replace(/\(.*?\)/g, '')).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const addressKey = (civic: string | null, street: string) => `${civic} ${streetKey(street)}`;

/** Addresses of an OSM element, to compare: none without number or street */
export function osmKeys({ 'addr:housenumber': housenumbers, 'addr:street': street }: Tags): string[] {
    return housenumbers && street ? housenumbers.split(';').map((housenumber) => addressKey(civicOf(housenumber), street)) : [];
}

/** Whether all the addresses of an OSM element are among these ones */
export function isAmong(tags: Tags, addresses: RegistryAddress[]): boolean {
    const keys = osmKeys(tags);
    const known = new Set(addresses.flatMap(({ civics, street }) => civics.map((civic) => addressKey(civic, street ?? ''))));
    return keys.length > 0 && keys.every((key) => known.has(key));
}

/** Whether one of the addresses of an OSM element, e.g. with `12;14`, is among these ones */
export function hasOneOf(tags: Tags, addresses: RegistryAddress[]): boolean {
    return (tags['addr:housenumber'] ?? '').split(';').some((number) => isAmong({ ...tags, 'addr:housenumber': number }, addresses));
}

/** Points of interest around a place with one of these addresses, e.g. a shop: none of them is on a door */
export function poisWith(context: iD.Context, place: geoExtent, addresses: RegistryAddress[]): OsmEntity[] {
    const graph = context.graph();
    return context.history().intersects(place.padByMeters(MAX_DISTANCE_M)).filter((entity: OsmEntity) => (
        hasOneOf(entity.tags, addresses) && isPoi(graph, entity) && !isInterpolationEnd(graph, entity)
    ));
}

/** Sources of an address, e.g. `['OSM', 'PR', 'RQA']`, none when its street is not a combined one */
export type SourcesOf = (address: RegistryAddress) => string[];

/**
 * Find the addresses of OSM around places, to give the sources of the addresses there. An address is in OSM when all its
 * civic numbers are, on its street, anywhere around. The ends of an address interpolation line do not count: they are not
 * on the doors.
 * @param context The iD application context
 * @param extent Extent of the places
 * @param options `withPois`: whether an address only on a point of interest, e.g. a shop, is in OSM. `withAreas`: whether one only
 * on a way or a relation, e.g. a park, is.
 */
export function addressSourcesAround(context: iD.Context, extent: geoExtent, { withPois = true, withAreas = true } = {}): SourcesOf {
    const graph = context.graph();
    const osm = new Set<string>();
    for (const entity of context.history().intersects(extent.padByMeters(MAX_DISTANCE_M)) as OsmEntity[]) {
        const keys = osmKeys(entity.tags);
        if (!keys.length || isInterpolationEnd(graph, entity) || (!withPois && isPoi(graph, entity))) continue;
        if (!withAreas && entity.type !== 'node') continue;
        for (const key of keys) osm.add(key);
    }
    return ({ civics, street, sources }) => {
        const isInOsm = street && civics.length && civics.every((civic) => osm.has(addressKey(civic, street)));
        return isInOsm ? ['OSM', ...sources] : sources;
    };
}

/** Sources given by the address API, in the order in which they are written */
const API_SOURCES = ['PR', 'RQA', 'DGEQ'];

/**
 * Find the addresses of the property registry and of the RQA around places, to give the sources of the OSM addresses
 * there. A source has the address of an OSM element when it has all its civic numbers, on its street, anywhere around.
 * @param extent Extent of the places
 * @returns Sources of the address of an OSM element with these tags, e.g. `['OSM', 'PR', 'RQA']`
 */
export function osmAddressSourcesAround(extent: geoExtent): (tags: Tags) => string[] {
    const service = services.addressValidation;
    const around = extent.padByMeters(MAX_DISTANCE_M);
    const known = new Set([
        ...service.units(around).flatMap(({ addresses }) => addresses),
        ...service.rqaPoints(around).map(({ address }) => address)
    ].flatMap(({ civics, street, sources }) => (
        street ? civics.flatMap((civic) => sources.map((source) => `${source} ${addressKey(civic, street)}`)) : []
    )));
    return (tags) => {
        const keys = osmKeys(tags);
        return ['OSM', ...API_SOURCES.filter((source) => keys.length && keys.every((key) => known.has(`${source} ${key}`)))];
    };
}

/** Values of the `source` tag of a changeset for the sources of the addresses, by their name in the address API: the data
 * and the ministry giving it. The DGEQ is not one: its addresses are only shown. */
const CHANGESET_SOURCES = [
    ['RQA', ['RQA', 'MRNF']],
    ['PR', ['MAMH', 'Rôle d\'évaluation foncière']]
] as const;

/**
 * Sources having at least one of the addresses added to OSM by the edits of iD, or whose number or street they changed,
 * and the RQA when they added other tags of its addresses, e.g. `addr:city`. Only the addresses loaded with the map are
 * searched.
 * @returns Values for the `source` tag of the changeset
 */
export function addedAddressSources(context: iD.Context): string[] {
    const service = services.addressValidation;
    if (!service) return [];
    const history = context.history();
    const { created, modified } = history.changes();
    const sources = new Set<string>();
    for (const entity of [...created, ...modified] as OsmEntity[]) {
        const formerTags = history.base().hasEntity(entity.id)?.tags ?? {};
        const former = osmKeys(formerTags);
        const keys = osmKeys(entity.tags);
        const added = keys.filter((key) => !former.includes(key));
        if (!keys.length) continue;
        const extent = entity.extent(context.graph()).padByMeters(MAX_DISTANCE_M);
        const rqaPoints = service.rqaPoints(extent);
        const isCompleted = rqaPoints.some(({ osmTags }) => (
            osmTags && osmKeys(osmTags).some((key) => keys.includes(key))
            && Object.entries(osmTags).some(([tag, value]) => !(tag in formerTags) && entity.tags[tag] === value)
        ));
        if (isCompleted) sources.add('RQA');
        const around = [
            ...service.units(extent).flatMap(({ addresses }) => addresses),
            ...rqaPoints.map(({ address }) => address)
        ];
        for (const address of around) {
            const { civics, street } = address;
            if (!street || !civics.some((civic) => added.includes(addressKey(civic, street)))) continue;
            for (const source of address.sources) sources.add(source);
        }
    }
    return CHANGESET_SOURCES.flatMap(([source, values]) => (sources.has(source) ? values : []));
}

/** The `source` tag of the changeset without the sources of the addresses it adds: the next ones can have no address */
export function withoutAddressSources(context: iD.Context, source: string): string {
    const added = addedAddressSources(context);
    return source.split(';').filter((value) => !added.includes(value.trim())).join(';');
}
