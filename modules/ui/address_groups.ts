import { createAddress, groupAddresses, separateAddresses, type AddressChoices } from '../behavior/address_groups';
import { t } from '../core/localizer';

/** Buttons making these choices, with their text */
function buttonsOf({ isCreation, separate, group }: AddressChoices): { text: string; perform: typeof createAddress }[] {
    return [
        ...(isCreation ? [{ text: t('address_validation.groups.create.title'), perform: createAddress }] : []),
        ...(separate ? [{ text: t(`address_validation.groups.separate.title.${separate}`), perform: separateAddresses }] : []),
        ...(group ? [{ text: t(`address_validation.groups.group.title.${group}`), perform: groupAddresses }] : [])
    ];
}

/** What the buttons are about: the addresses missing in OSM, the units and the nodes to group */
function textOf({ missing, separate, unitDoorCount, group, grouped }: AddressChoices): string {
    const addresses = missing.map(({ text }) => text).join(', ');
    const housenumbers = grouped.map(({ tags }) => tags['addr:housenumber'])
        .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    return [
        ...(addresses ? [t('address_validation.groups.missing', { addresses })] : []),
        ...(separate === 'units' ? [t('address_validation.groups.units', { count: unitDoorCount })] : []),
        ...(group && housenumbers.length > 1 ? [t('address_validation.groups.nodes', { addresses: housenumbers.join(', ') })] : [])
    ].join(' ');
}

/**
 * Draw the buttons creating the OSM address, putting the addresses of a lot on distinct nodes, or on a single one (fork).
 * Nothing without choice.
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
    group.selectAll('button').data(buttonsOf)
        .join('button')
        .text(({ text }: { text: string }) => text)
        .on('click', (_: Event, { text, perform }: ReturnType<typeof buttonsOf>[number]) => {
            const current = choicesOf();
            if (current && buttonsOf(current).some((button) => button.text === text)) perform(context, current);
            else renderAddressGroups(context, body, choicesOf);
        });
}
