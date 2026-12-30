import { groupBy } from 'es-toolkit';

import { t } from '../core/localizer';
import { roundedLoc } from '../core/registry_doors';
import { joinedMoves, type LinkedMoves } from '../core/registry_moves';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { addressNodesActions, movesToNodes, separatedNodes, type AddressNode } from './address_nodes';
import { performMoves, showMessage } from './address_points';
import { addressSourcesAround } from './address_sources';
import { addressesToAdd, areMissingInOsm } from './missing_address';
import { placeDoor } from './registry_links';

/**
 * Add to OSM, as one step of the edits of iD, the addresses missing there of the units of the view already on their door
 * (fork), e.g. aligned before iD added them. The same ones as when units are put on their door (see `addressesToAdd`),
 * where they are: only the units whose number is not the first one of their place move, to their own node beside. The
 * places with an address that another one has are left out: which one it is for is for the user to tell. A message gives
 * how many are added, and how many places with aligned units are still without address.
 */
export function addAlignedAddresses(context: iD.Context) {
    const service = services.addressValidation;
    const extent = context.map().extent();
    const sourcesOf = addressSourcesAround(context, extent);
    const places = Object.values(groupBy(service.units(extent), ({ loc }) => roundedLoc(loc).join()))
        .filter((units) => units.every(({ aligned }) => aligned) && areMissingInOsm(context, units, sourcesOf));

    const found = places.flatMap((units) => {
        const [{ loc }] = units;
        const added = units.some(({ separated }) => separated) ? [] : addressesToAdd(context, units, loc, sourcesOf);
        const isKnown = added.length && added.every(({ osmTags }) => osmTags);
        return isKnown ? [{ units, loc, addresses: added.map(({ text, osmTags }) => ({ text, tags: osmTags! })) }] : [];
    });
    const byAddress = groupBy(found.flatMap(({ addresses }) => addresses), ({ text }) => text);
    const nodes: AddressNode[] = [];
    const moves: LinkedMoves[] = [];
    let left = places.length;
    for (const { units, loc, addresses } of found) {
        if (addresses.some(({ text }) => byAddress[text].length > 1)) continue;
        const place = { loc, door: placeDoor(context, units), lot: service.propertyAt(loc) };
        const taken: Vec2[] = nodes.map((node) => node.loc);
        const [there, ...beside] = separatedNodes(context, addresses.map(({ tags }) => tags), units, place, taken);
        nodes.push(there, ...beside);
        moves.push(movesToNodes(beside));
        left -= 1;
    }
    if (nodes.length) {
        const actions = addressNodesActions(nodes);
        performMoves(context, joinedMoves(moves), {
            action: (graph) => actions.reduce((edited, action) => action(edited), graph),
            annotation: t('address_validation.add_addresses_annotation')
        });
    }

    showMessage(context, nodes.length
        ? t('address_validation.addresses_added', { count: nodes.length, left })
        : t('address_validation.no_address_to_add', { left }));
}
