import { takeDecision } from '../behavior/decisions';
import { isOsmPlaceToConfirm } from '../behavior/next_address';
import { t } from '../core/localizer';
import type { DecidedPlace } from '../core/registry_lots';

/**
 * Operation confirming the place of the OSM nodes of addresses which are to correct in OSM (fork), e.g. far from the point of
 * their unit: they are no longer to correct. It is a decision saved by the API, not an edit of iD.
 * @param context The iD application context
 * @param place What the decision is on
 */
export function operationConfirmOsmPlace(context: iD.Context, place: DecidedPlace) {
    const operation = () => { takeDecision(context, place, 'confirm_osm_place'); };

    operation.available = () => isOsmPlaceToConfirm(context, place);
    operation.disabled = () => false as const;
    operation.tooltip = () => t.append('address_validation.confirm_osm_place.description');
    operation.icon = () => '#iD-icon-apply';
    operation.id = 'confirm_osm_place';
    operation.keys = [] as string[];
    operation.title = t.append('address_validation.decisions.choices.confirm_osm_place');
    operation.hasLabel = true;
    operation.group = 'address';

    return operation;
}
