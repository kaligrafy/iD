import { areUnitsShown, performMoves } from '../behavior/address_points';
import { placesOfDoor, separation } from '../behavior/registry_links';
import { t } from '../core/localizer';
import type { EntityId } from '../osm';

/**
 * Operation separating the property registry units of a door (fork): nothing moves, but the door and its units no longer
 * follow each other.
 * @param context The iD application context
 * @param selectedIDs Ids of the selected entities
 */
export function operationSeparateRegistry(context: iD.Context, selectedIDs: EntityId[]) {
    function places() {
        const entity = selectedIDs.length === 1 && context.hasEntity(selectedIDs[0]);
        return entity && areUnitsShown(context) ? placesOfDoor(context, entity) : [];
    }

    const operation = () => {
        performMoves(context, separation(places()), { annotation: operation.annotation() });
    };

    operation.available = () => places().length > 0;
    operation.disabled = () => false as const;
    operation.tooltip = () => t.append('address_validation.separate.description');
    operation.annotation = () => t('address_validation.separate.annotation');
    operation.icon = () => '#iD-operation-disconnect';
    operation.id = 'separate_registry';
    operation.keys = [] as string[];
    operation.title = t.append('address_validation.separate.title');

    return operation;
}
