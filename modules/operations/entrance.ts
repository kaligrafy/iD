import { actionChangeTags } from '../actions/change_tags';
import { addressChoices, createAddress } from '../behavior/address_groups';
import { t } from '../core/localizer';
import type { PlacedUnit } from '../core/registry_lots';
import type { osmNode } from '../osm';

/** Values of `entrance` in the menu, with their icon: the ones of their presets */
const ICONS = { home: '#iD-entrance-home', main: '#iD-entrance-main', shop: '#iD-entrance-shop', yes: '#iD-entrance' };
type EntranceValue = keyof typeof ICONS;

/** What gives a value of `entrance` to an address, with its description. Undefined when there is nothing to give it to. */
function conversionOf(context: iD.Context, door: osmNode | undefined, units: PlacedUnit[]) {
    if (door) {
        return {
            description: () => t.append('address_validation.entrance.description'),
            perform(entrance: EntranceValue) {
                const annotation = t('address_validation.entrance.title', { value: entrance });
                context.perform(actionChangeTags(door.id, { ...door.tags, entrance }), annotation);
            }
        };
    }
    const choices = addressChoices(context, [], units);
    if (!choices?.isCreation) return undefined;
    const [address] = choices.missing;
    return {
        description: () => t.append('address_validation.entrance.create_description', { address: address.text }),
        perform(entrance: EntranceValue) {
            createAddress(context, { ...choices, missing: [{ ...address, osmTags: { ...address.osmTags, entrance } }] });
        }
    };
}

/**
 * Operations giving a value of `entrance` to an address (fork), as an edit of iD: to its OSM door, whose other tags are
 * kept, or else to the node made for its units when a single address is missing in OSM there.
 * @param context The iD application context
 * @param door OSM door, undefined when units are selected
 * @param units Units at the same place
 */
export function operationsEntrance(context: iD.Context, door: osmNode | undefined, units: PlacedUnit[]) {
    const conversion = conversionOf(context, door, units);
    if (!conversion) return [];
    const values = (Object.keys(ICONS) as EntranceValue[]).filter((value) => value !== door?.tags.entrance);
    return values.map((value) => {
        const operation = () => { conversion.perform(value); };

        operation.available = () => true;
        operation.disabled = () => false as const;
        operation.tooltip = conversion.description;
        operation.icon = () => ICONS[value];
        operation.id = `entrance_${value}`;
        operation.keys = [] as string[];
        operation.title = t.append('address_validation.entrance.title', { value });
        operation.hasLabel = true;
        operation.group = 'address';

        return operation;
    });
}
