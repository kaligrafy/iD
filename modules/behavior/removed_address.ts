import { actionChangeTags } from '../actions/change_tags';
import { actionDeleteNode } from '../actions/delete_node';
import type { Action } from '../core/history';
import { t } from '../core/localizer';
import { isInterpolationEnd } from '../core/registry_doors';
import type { DecidedPlace } from '../core/registry_lots';
import { geoExtent } from '../geo';
import { modeBrowse } from '../modes/browse';
import type { OsmEntity } from '../osm';
import { staysWithoutAddress, withoutAddress } from './address_groups';
import { showMessage } from './address_points';
import { isAmong, MAX_DISTANCE_M } from './address_sources';
import { isAddressDoor } from './registry_links';

/**
 * Remove from OSM the addresses of a place which are ignored or postponed (fork), in one step to undo, and tell it. Only their numbers
 * are removed from an element with other ones. A node with nothing else is deleted; an entrance, a building, a shop, etc.
 * only loses its `addr:*` tags.
 * @param context The iD application context
 * @param place Units and RQA points with these addresses
 */
export function removeFromOsm(context: iD.Context, { units, rqaPoints }: DecidedPlace) {
    const addresses = [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)]
        .filter(({ street }) => street);
    const graph = context.graph();
    const extent = [...units, ...rqaPoints].reduce((sum, { loc }) => sum.extend(loc), new geoExtent());

    const actions = (context.history().intersects(extent.padByMeters(MAX_DISTANCE_M)) as OsmEntity[]).flatMap((entity): Action[] => {
        const { tags } = entity;
        const numbers = (tags['addr:housenumber'] ?? '').split(';');
        const left = numbers.filter((number) => !isAmong({ ...tags, 'addr:housenumber': number }, addresses));
        if (left.length === numbers.length || isInterpolationEnd(graph, entity)) return [];
        if (left.length) return [actionChangeTags(entity.id, { ...tags, 'addr:housenumber': left.join(';') })];
        return isAddressDoor(context, entity) && !staysWithoutAddress(context, entity)
            ? [actionDeleteNode(entity.id)]
            : [actionChangeTags(entity.id, withoutAddress(tags))];
    });
    if (!actions.length) return;

    // In one function: iD would animate a single action, with several steps
    context.perform((edited: iD.Graph) => actions.reduce((sum, action) => action(sum), edited), t('address_validation.decisions.removed_annotation'));
    if (context.selectedIDs().some((id) => !context.hasEntity(id))) context.enter(modeBrowse(context));
    showMessage(context, t('address_validation.decisions.removed'));
}
