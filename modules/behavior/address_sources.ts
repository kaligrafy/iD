import { civicOf } from '../core/registry_doors';
import type { RegistryAddress } from '../core/registry_types';
import type { geoExtent } from '../geo';
import type { OsmEntity } from '../osm';
import { utilStripDiacritics } from '../util/util';

/** Sources of the addresses of the property registry and of the RQA (fork): the ones given by the address API, and OSM
 * as it is edited in iD */

/** Largest distance between an address and the OSM one with its number and street, in metres: the one used by the address
 * API, whose RQA points are not all on their door (`MAX_UNMOVED_OSM_DISTANCE_M` of address_integrator) */
const MAX_DISTANCE_M = 150;

/** Name of a street without its section in parentheses, e.g. `1re Rue (Chomedey)`, case, accents nor punctuation */
function streetKey(name: string): string {
    return utilStripDiacritics(name.replace(/\(.*?\)/g, '')).toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
}

const addressKey = (civic: string | null, street: string) => `${civic} ${streetKey(street)}`;

/** Addresses of an OSM element, to compare: none without number or street */
function osmKeys({ 'addr:housenumber': housenumbers, 'addr:street': street }: Tags): string[] {
    return housenumbers && street ? housenumbers.split(';').map((housenumber) => addressKey(civicOf(housenumber), street)) : [];
}

/** Whether all the addresses of an OSM element are among these ones */
export function isAmong(tags: Tags, addresses: RegistryAddress[]): boolean {
    const keys = osmKeys(tags);
    const known = new Set(addresses.flatMap(({ civics, street }) => civics.map((civic) => addressKey(civic, street ?? ''))));
    return keys.length > 0 && keys.every((key) => known.has(key));
}

/** Sources of an address, e.g. `['OSM', 'PR', 'RQA']`, none when its street is not a combined one */
export type SourcesOf = (address: RegistryAddress) => string[];

/**
 * Find the addresses of OSM around places, to give the sources of the addresses there. An address is in OSM when all its
 * civic numbers are, on its street, anywhere around. The ends of an address interpolation line do not count: they are not
 * on the doors.
 * @param context The iD application context
 * @param extent Extent of the places
 */
export function addressSourcesAround(context: iD.Context, extent: geoExtent): SourcesOf {
    const graph = context.graph();
    const osm = new Set<string>();
    for (const entity of context.history().intersects(extent.padByMeters(MAX_DISTANCE_M)) as OsmEntity[]) {
        const keys = osmKeys(entity.tags);
        if (!keys.length || graph.parentWays(entity).some((way) => way.tags['addr:interpolation'])) continue;
        for (const key of keys) osm.add(key);
    }
    return ({ civics, street, sources }) => {
        const isInOsm = street && civics.length && civics.every((civic) => osm.has(addressKey(civic, street)));
        return isInOsm ? ['OSM', ...sources] : sources;
    };
}
