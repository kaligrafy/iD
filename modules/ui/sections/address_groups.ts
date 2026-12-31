import { addressChoices } from '../../behavior/address_groups';
import { selectedPlaces } from '../../behavior/selected_units';
import { selectedGroups } from '../../behavior/selected_addresses';
import type { EntityId } from '../../osm';
import { services } from '../../services';
import { renderAddressGroups, renderSelectedGroups } from '../address_groups';
import { uiSection } from '../section';

/**
 * Section of the panel of OSM nodes with the buttons separating or grouping their addresses, or creating the missing one
 * (fork). It is hidden when there is nothing to do.
 * @param context The iD application context
 */
export function uiSectionAddressGroups(context: iD.Context) {
    let _entityIDs: EntityId[] = [];

    function choices() {
        if (!services.addressValidation) return undefined;
        const entities = _entityIDs.flatMap((id) => context.hasEntity(id) ?? []);
        const nodes = entities.filter((entity) => entity.type === 'node');
        // With a lasso, only the addresses close to each other are grouped: they have their own button
        return nodes.length > 1 && selectedPlaces(context) ? undefined : addressChoices(context, nodes);
    }

    const hasSelectedGroups = () => Boolean(services.addressValidation) && selectedGroups(context).groups.length > 0;

    // uiSection is authored in JS; its fluent setters are not visible to TS
    const section: any = uiSection('registry-groups', context);
    section
        .shouldDisplay(() => choices() !== undefined || hasSelectedGroups())
        .content((selection: any) => {
            renderSelectedGroups(context, selection.classed('address-details', true));
            renderAddressGroups(context, selection, choices);
        });
    section.entityIDs = (ids: EntityId[]) => {
        _entityIDs = ids;
        return section;
    };
    services.addressValidation?.onChange(() => { section.reRender(); });
    return section;
}
