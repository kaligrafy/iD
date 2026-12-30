import { postponeDecisions, takeDecision, undoDecision } from '../behavior/decisions';
import { t } from '../core/localizer';
import type { PlacedUnit } from '../core/registry_lots';

const ICONS = { postpone: '#iD-icon-forward', probably_demolished: '#iD-icon-no', undo_postpone: '#iD-icon-undo' };

/**
 * Operations postponing the addresses of units, or no longer (fork), as with the menu of the panel.
 * @param context The iD application context
 * @param units Units at the same place
 */
export function operationsPostpone(context: iD.Context, units: PlacedUnit[]) {
    const place = { units, rqaPoints: [] };
    return postponeDecisions(units).map((decision) => {
        const operation = () => {
            if (decision === 'undo_postpone') undoDecision(context, place, 'postpone');
            else takeDecision(context, place, decision);
        };

        operation.available = () => true;
        operation.disabled = () => false as const;
        operation.tooltip = () => t.append(`address_validation.postpone.${decision}.description`);
        operation.icon = () => ICONS[decision];
        operation.id = decision;
        operation.keys = [] as string[];
        operation.title = t.append(`address_validation.postpone.${decision}.title`);
        operation.hasLabel = true;
        operation.group = 'address';

        return operation;
    });
}
