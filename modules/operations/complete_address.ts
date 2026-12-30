import { addMissingTags, incompleteAddresses } from '../behavior/incomplete_address';
import { t } from '../core/localizer';
import type { osmNode } from '../osm';

/**
 * Operation adding to an OSM address the tags the RQA gives it (fork), e.g. `addr:city`, as an edit of iD.
 * @param context The iD application context
 * @param node OSM node, with an address or not
 */
export function operationCompleteAddress(context: iD.Context, node: osmNode) {
    const addresses = incompleteAddresses([node]);
    const tags = addresses.flatMap(({ missing }) => Object.entries(missing)).map(([tag, value]) => `${tag}=${value}`);

    const operation = () => {
        addMissingTags(context, addresses, t('address_validation.complete_address.annotation'));
    };

    operation.available = () => addresses.length > 0;
    operation.disabled = () => false as const;
    operation.tooltip = () => t.append('address_validation.complete_address.description', { tags: tags.join(', ') });
    operation.icon = () => '#iD-icon-plus';
    operation.id = 'complete_address';
    operation.keys = [] as string[];
    operation.title = t.append('address_validation.complete_address.title');
    operation.hasLabel = true;
    operation.group = 'address';

    return operation;
}
