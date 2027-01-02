import { addressActions, addressChoices, buildingWarnings, rqaPointChoices, type AddressActionId } from '../behavior/address_groups';
import { createSelectedAddresses, groupSelectedAddresses, selectedCreations, selectedGroups } from '../behavior/selected_addresses';
import { t } from '../core/localizer';
import type { PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import type { osmNode } from '../osm';

/** Icons in the menu */
const ICONS: Record<AddressActionId, string> = {
    create: '#iD-icon-point',
    separate: '#iD-operation-disconnect',
    group: '#iD-operation-merge'
};

/** Operation of the edit menu with its name beside its icon */
function addressOperation(id: AddressActionId, title: string, description: string, perform: () => void) {
    const operation = () => { perform(); };

    operation.available = () => true;
    operation.disabled = () => false as const;
    operation.tooltip = () => (selection: d3.Selection) => { selection.text(description); };
    operation.icon = () => ICONS[id];
    operation.id = `${id}_addresses`;
    operation.keys = [] as string[];
    operation.title = (selection: d3.Selection) => { selection.text(title); };
    operation.hasLabel = true;
    operation.group = 'address';

    return operation;
}

/**
 * Operations creating the OSM address of a place, separating its addresses or grouping them (fork), as the buttons of its
 * panel.
 * @param context The iD application context
 * @param door OSM door, undefined when units are selected
 * @param units Units at the same place
 * @param rqaPoint RQA point selected, which follows no unit
 */
export function operationsAddressGroups(context: iD.Context, door: osmNode | undefined, units: PlacedUnit[], rqaPoint?: PlacedRqaPoint) {
    const choices = !door && rqaPoint ? rqaPointChoices(context, rqaPoint) : addressChoices(context, door ? [door] : [], door ? [] : units);
    if (!choices) return [];
    return addressActions(choices).map(({ id, name, description, perform }) => (
        addressOperation(id, name, [description, ...buildingWarnings(choices)].join(' '), () => { perform(context, choices); })
    ));
}

/** Operations creating the OSM addresses of several selected places, or grouping them as the shortcut does (fork): only the
 * ones with something to do */
export function operationsSelectedAddresses(context: iD.Context) {
    const createCount = selectedCreations(context).creations.length;
    const groupCount = selectedGroups(context).groups.length;
    return [
        ...(createCount ? [addressOperation(
            'create',
            t('address_validation.groups.selection.create', { count: createCount }),
            t('address_validation.groups.selection.create_description'),
            () => { createSelectedAddresses(context); }
        )] : []),
        ...(groupCount ? [addressOperation(
            'group',
            t('address_validation.groups.selection.title'),
            t('address_validation.groups.selection.button', { count: groupCount }),
            () => { groupSelectedAddresses(context); }
        )] : [])
    ];
}
