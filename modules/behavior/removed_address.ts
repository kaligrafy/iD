import { uniq } from 'es-toolkit';

import { actionChangeTags } from '../actions/change_tags';
import { actionDeleteNode } from '../actions/delete_node';
import type { Action } from '../core/history';
import { t } from '../core/localizer';
import { isInterpolationEnd } from '../core/registry_doors';
import type { DecidedPlace } from '../core/registry_lots';
import { isPostponed, isSetAside } from '../core/registry_postponed';
import type { RegistryAddress } from '../core/registry_types';
import { geoExtent } from '../geo';
import { modeBrowse } from '../modes/browse';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { staysWithoutAddress, withoutAddress } from './address_groups';
import { showMessage } from './address_points';
import { hasOneOf, isAmong, MAX_DISTANCE_M } from './address_sources';
import { isAddressDoor } from './registry_links';

/** Addresses of a place, without the ones on no known street: they cannot be compared with OSM */
const addressesOf = ({ units, rqaPoints }: DecidedPlace) => (
    [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)].filter(({ street }) => street)
);

/** OSM elements with some of these addresses around a place */
function elementsWith(context: iD.Context, { units, rqaPoints }: DecidedPlace, addresses: RegistryAddress[]): OsmEntity[] {
    const graph = context.graph();
    const extent = [...units, ...rqaPoints].reduce((sum, { loc }) => sum.extend(loc), new geoExtent());
    return (context.history().intersects(extent.padByMeters(MAX_DISTANCE_M)) as OsmEntity[]).filter((entity) => (
        hasOneOf(entity.tags, addresses)
        && !isInterpolationEnd(graph, entity)
    ));
}

/** The postponed part of a place, without what is to validate again */
export function postponedPart({ units, rqaPoints }: DecidedPlace): DecidedPlace {
    return { units: units.filter(isPostponed), rqaPoints: rqaPoints.filter(isPostponed) };
}

/**
 * OSM elements which still have a postponed address (fork): it was there before addresses were removed once postponed, or
 * was added since. An address that other units around have too, neither postponed nor ignored, is theirs.
 * @param context The iD application context
 * @param place Units and RQA points, postponed or not
 */
export function elementsStillInOsm(context: iD.Context, place: DecidedPlace): OsmEntity[] {
    const { units, rqaPoints } = postponedPart(place);
    const elements = [...units.map((unit) => ({ units: [unit], rqaPoints: [] })), ...rqaPoints.map((point) => ({ units: [], rqaPoints: [point] }))]
        .flatMap((postponed: DecidedPlace) => {
            const [{ loc }] = [...postponed.units, ...postponed.rqaPoints];
            const inUse = services.addressValidation.units(new geoExtent(loc).padByMeters(MAX_DISTANCE_M))
                .filter((unit) => !isSetAside(unit))
                .flatMap(({ addresses }) => addresses);
            const addresses = addressesOf(postponed).filter(({ civics, street }) => (
                !isAmong({ 'addr:housenumber': civics.join(';'), 'addr:street': street! }, inUse)
            ));
            return addresses.length ? elementsWith(context, postponed, addresses) : [];
        });
    return uniq(elements);
}

/**
 * Remove from OSM the addresses of a place which are ignored or postponed (fork), in one step to undo, and tell it. Only their numbers
 * are removed from an element with other ones. A node with nothing else is deleted; an entrance, a building, a shop, etc.
 * only loses its `addr:*` tags.
 * @param context The iD application context
 * @param place Units and RQA points with these addresses
 */
export function removeFromOsm(context: iD.Context, place: DecidedPlace) {
    const addresses = addressesOf(place);
    const actions = elementsWith(context, place, addresses).map((entity): Action => {
        const { tags } = entity;
        const left = tags['addr:housenumber'].split(';').filter((number) => !isAmong({ ...tags, 'addr:housenumber': number }, addresses));
        if (left.length) return actionChangeTags(entity.id, { ...tags, 'addr:housenumber': left.join(';') });
        return isAddressDoor(context, entity) && !staysWithoutAddress(context, entity)
            ? actionDeleteNode(entity.id)
            : actionChangeTags(entity.id, withoutAddress(tags));
    });
    if (!actions.length) return;

    // In one function: iD would animate a single action, with several steps
    context.perform((edited: iD.Graph) => actions.reduce((sum, action) => action(sum), edited), t('address_validation.decisions.removed_annotation'));
    if (context.selectedIDs().some((id) => !context.hasEntity(id))) context.enter(modeBrowse(context));
    showMessage(context, t('address_validation.decisions.removed'));
}
