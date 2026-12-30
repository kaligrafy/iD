import { groupBy } from 'es-toolkit';

import { actionChangeTags } from '../actions/change_tags';
import { geoExtent, geoSphericalDistance } from '../geo';
import type { osmNode } from '../osm';
import { services } from '../services';
import { MAX_DISTANCE_M, osmKeys } from './address_sources';

/** OSM address without some of the tags the RQA gives it */
export interface IncompleteAddress {
    node: osmNode;
    /** Tags to add, e.g. `addr:city` */
    missing: Tags;
}

/**
 * Find the OSM addresses without some of the tags of their RQA address (fork). A value is given only when it is certain:
 * all the RQA addresses near the node with one of its numbers on its street have this one, and each of its numbers has one
 * of them. A tag which has another value in OSM is not missing.
 * @param nodes OSM nodes, with an address or not
 */
export function incompleteAddresses(nodes: osmNode[]): IncompleteAddress[] {
    const extent = nodes.reduce((extent, { loc }) => extent.extend(loc), new geoExtent());
    const addresses = services.addressValidation.rqaPoints(extent.padByMeters(MAX_DISTANCE_M)).flatMap(({ loc, osmTags }) => (
        osmTags ? osmKeys(osmTags).map((key) => ({ key, loc, osmTags })) : []
    ));
    const byKey = groupBy(addresses, ({ key }) => key);
    return nodes.flatMap((node) => {
        const found = osmKeys(node.tags).map((key) => (
            (byKey[key] ?? []).filter(({ loc }) => geoSphericalDistance(loc, node.loc) <= MAX_DISTANCE_M)
        ));
        if (!found.length || found.some(({ length }) => !length)) return [];
        const [first, ...others] = found.flat().map(({ osmTags }) => osmTags);
        const missing = Object.entries(first).filter(([tag, value]) => (
            !(tag in node.tags) && others.every((other) => other[tag] === value)
        ));
        return missing.length ? [{ node, missing: Object.fromEntries(missing) }] : [];
    });
}

/** Add their missing tags to OSM addresses, as one step of the edits of iD */
export function addMissingTags(context: iD.Context, addresses: IncompleteAddress[], annotation: string) {
    const actions = addresses.map(({ node, missing }) => actionChangeTags(node.id, { ...node.tags, ...missing }));
    context.perform((graph) => actions.reduce((edited, action) => action(edited), graph), annotation);
}
