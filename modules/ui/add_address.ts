import { uniq } from 'es-toolkit';

import { addressAction, addressNotInRqa } from '../behavior/missing_address';
import { placeDoor } from '../behavior/registry_links';
import { t } from '../core/localizer';
import { accuracyTags } from '../core/registry_approximation';
import type { PlacedUnit } from '../core/registry_lots';
import { modeSelect } from '../modes/select';
import { services } from '../services';
import { formattedPostalCode } from './registry_units';

/** Canadian postal code, in any case, with or without its space */
const POSTAL_CODE_PATTERN = '\\s*[A-Za-z]\\d[A-Za-z]\\s?\\d[A-Za-z]\\d\\s*';

/** Write the postal code of the DGEQ in the field, unless one is already typed, or the DGEQ does not have a single one */
async function prefill(input: HTMLInputElement, units: PlacedUnit[], civics: string[]) {
    try {
        const { dgeq } = await services.addressValidation.addressDetails(units.map(({ id }) => id), [], civics);
        const [code, ...others] = uniq(dgeq.flatMap(({ postalCode }) => postalCode ?? []));
        if (code && !others.length && !input.value) input.value = formattedPostalCode(code);
    } catch {
        // Typed by hand, as without any in the DGEQ
    }
}

/**
 * Draw the form adding to OSM the address of units that the RQA does not have, with its postal code (fork). Nothing for
 * another address.
 * @param context The iD application context
 * @param body Selection of the element with the form
 * @param units Units at the same place
 */
export function renderAddAddress(context: iD.Context, body: any, units: PlacedUnit[]) {
    const tags = units.length ? addressNotInRqa(context, units) : undefined;
    const civics = tags?.['addr:housenumber'].split(';') ?? [];
    const address = tags && `${civics.join(', ')} ${tags['addr:street']}`;

    /** On the click of the button, which Enter in the field does too: iD prevents the forms from being submitted */
    function add(event: Event) {
        event.preventDefault();
        const form = (event.currentTarget as HTMLButtonElement).form!;
        if (!form.reportValidity()) return;
        const [{ loc }] = units;
        const added = { ...tags, ...accuracyTags(units), 'addr:postcode': formattedPostalCode(form.querySelector('input')!.value) };
        context.perform(addressAction(added, loc, placeDoor(context, units)), t('address_validation.add_address.annotation'));
        const addedDoor = placeDoor(context, units);
        if (addedDoor) context.enter(modeSelect(context, [addedDoor.id]));
    }

    body.selectAll('form.registry-add-address')
        .data(tags ? [address] : [], (text: string) => text)
        .join((enter: any) => {
            const form = enter.append('form').attr('class', 'registry-add-address');
            form.append('p').text((text: string) => [
                t('address_validation.add_address.description', { address: text }),
                ...(civics.length > 1 ? [t('address_validation.add_address.range')] : [])
            ].join(' '));
            const label = form.append('label');
            label.append('span').text(t('address_validation.details.postal_code'));
            label.append('input')
                .attr('type', 'text')
                .attr('required', '')
                .attr('pattern', POSTAL_CODE_PATTERN)
                .attr('title', t('address_validation.add_address.postal_code_format'))
                .each(function(this: HTMLInputElement) { prefill(this, units, civics); });
            form.append('button').attr('type', 'submit').text(t('address_validation.add_address.title'));
            return form;
        })
        .select('button')
        .on('click', add);
}
