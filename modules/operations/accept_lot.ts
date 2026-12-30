import { checkWarning } from '../behavior/address_points';
import { t } from '../core/localizer';
import type { Warning } from '../core/registry_types';

/**
 * Operation keeping addresses in a lot other than the one of their property registry unit (fork): they are no longer to
 * check, as with the button of the panel.
 * @param context The iD application context
 * @param warnings What is to check about these addresses
 */
export function operationAcceptLot(context: iD.Context, warnings: Warning[]) {
    const operation = () => {
        for (const warning of warnings) checkWarning(context, warning);
    };

    operation.available = () => warnings.length > 0;
    operation.disabled = () => false as const;
    operation.tooltip = () => t.append('address_validation.accept_lot.description');
    operation.icon = () => '#iD-icon-apply';
    operation.id = 'accept_lot';
    operation.keys = [] as string[];
    operation.title = t.append('address_validation.accept_lot.title');
    operation.hasLabel = true;
    operation.group = 'accept_lot';

    return operation;
}
