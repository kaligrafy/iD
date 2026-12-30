import { addressChoices } from '../../behavior/address_groups';
import type { EntityId } from '../../osm';
import { services } from '../../services';
import { renderAddressGroups } from '../address_groups';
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
        return addressChoices(context, entities.filter((entity) => entity.type === 'node'));
    }

    // uiSection is authored in JS; its fluent setters are not visible to TS
    const section: any = uiSection('registry-groups', context);
    section
        .shouldDisplay(() => choices() !== undefined)
        .content((selection: any) => {
            renderAddressGroups(context, selection.classed('address-details', true), choices);
        });
    section.entityIDs = (ids: EntityId[]) => {
        _entityIDs = ids;
        return section;
    };
    services.addressValidation?.onChange(() => { section.reRender(); });
    return section;
}
