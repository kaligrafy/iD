import { addressActions, buildingWarnings, type AddressAction, type AddressChoices, type MissingAddress } from '../behavior/address_groups';
import { groupSelectedAddresses, selectedGroups } from '../behavior/selected_addresses';
import { t } from '../core/localizer';

/** What the buttons are about: the addresses missing in OSM, the ones not found around, the units and the nodes to group */
function textOf({ missing, elsewhere, separate, unitDoorCount, group, grouped }: AddressChoices): string {
    const textsOf = (kind: MissingAddress['areaKind']) => missing.filter(({ areaKind }) => areaKind === kind).map(({ text }) => text).join(', ');
    const onNothing = textsOf(undefined);
    const onBuilding = textsOf('building');
    const onArea = textsOf('area');
    const housenumbers = grouped.map(({ tags }) => tags['addr:housenumber'])
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return [
        ...(onNothing ? [t('address_validation.groups.missing', { addresses: onNothing })] : []),
        ...(onBuilding ? [t('address_validation.groups.on_building', { addresses: onBuilding })] : []),
        ...(onArea ? [t('address_validation.groups.on_area', { addresses: onArea })] : []),
        ...(elsewhere.length ? [t('address_validation.groups.elsewhere', { addresses: elsewhere.map(({ text }) => text).join(', ') })] : []),
        ...(separate === 'units' ? [t('address_validation.groups.units', { count: unitDoorCount })] : []),
        ...(group && housenumbers.length > 1 ? [t('address_validation.groups.nodes', { addresses: housenumbers.join(', ') })] : [])
    ].join(' ');
}

/**
 * Draw the buttons creating the OSM address, putting the addresses of a lot on distinct nodes, or on a single one (fork).
 * A warning tells when only a postal code prevents from grouping them, and others what differs on their building. Nothing without choice.
 * @param context The iD application context
 * @param body Selection of the element with the buttons
 * @param choicesOf What can be done, asked again on a click: the map can have changed since the buttons were drawn
 */
export function renderAddressGroups(context: iD.Context, body: any, choicesOf: () => AddressChoices | undefined) {
    const choices = choicesOf();
    const group = body.selectAll('.registry-groups').data(choices ? [choices] : [])
        .join('div')
        .attr('class', 'registry-groups');
    // One paragraph, even empty: more ones drawn later would be under the buttons
    group.selectAll('p').data((drawn: AddressChoices) => [textOf(drawn)]).join('p').text((text: string) => text);
    group.selectAll('.registry-groups-blocker')
        .data((drawn: AddressChoices) => [
            ...buildingWarnings(drawn),
            ...(drawn.hasOtherPostcode ? [t('address_validation.groups.other_postcode')] : [])
        ])
        // Above the buttons already drawn
        .join((enter: any) => enter.insert('div', 'button').attr('class', 'registry-groups-blocker'))
        .text((text: string) => text);
    group.selectAll('button').data(addressActions)
        .join('button')
        .text(({ description }: AddressAction) => description)
        .on('click', (_: Event, { description, perform }: AddressAction) => {
            const current = choicesOf();
            if (current && addressActions(current).some((action) => action.description === description)) perform(context, current);
            else renderAddressGroups(context, body, choicesOf);
        });
}

/**
 * Draw the button grouping at once the addresses close to each other in the selection (fork). Nothing when they are a single
 * group, which has its own button.
 * @param context The iD application context
 * @param body Selection of the element with the button
 */
export function renderSelectedGroups(context: iD.Context, body: any) {
    const { groups, isByDistance } = selectedGroups(context);
    const isShown = groups.length > 0 && isByDistance;
    body.selectAll('.registry-selected-groups').data(isShown ? [groups.length] : [])
        .join('button')
        .attr('class', 'registry-selected-groups')
        .text((count: number) => t('address_validation.groups.selection.button', { count }))
        .on('click', () => { groupSelectedAddresses(context); });
}
