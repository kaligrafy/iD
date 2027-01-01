import { groupBy, uniq } from 'es-toolkit';

import type { DoorAddresses } from '../../behavior/door_addresses';
import { t } from '../../core/localizer';
import type { AddressDetails, DgeqDetails, RqaDetails } from '../../core/registry_types';
import { services } from '../../services';
import { formattedPostalCode, renderRows, type DetailRow } from '../registry_units';
import { uiSection } from '../section';

/** Largest number of values of a row, e.g. the numbers of the units of a tower (chosen by us) */
const MAX_VALUES = 20;

/** Rows of addresses, each value written once: the units of a building share most of them */
function sharedRows<T>(addresses: T[], columns: [key: string, valueOf: (address: T) => string | number | null][]): DetailRow[] {
    return columns.flatMap(([key, valueOf]) => {
        const values = uniq(addresses.map(valueOf).filter((value) => value !== null && value !== ''));
        const others = values.length > MAX_VALUES ? [`+${values.length - MAX_VALUES}`] : [];
        return values.length ? [[key, [...values.slice(0, MAX_VALUES), ...others].join(', ')]] : [];
    });
}

/** `1 234 567, 2 345 678`, as the lots of the cadastre */
const lotNumbers = (lots: string | null) => lots && lots.split(',').map((lot) => lot.replace(/^(\d)(\d{3})(\d{3})$/, '$1 $2 $3')).join(', ');

/** Category of the RQA with its meaning in the user guide of the RQA (MRNF, version 1.2, September 2026), e.g.
 * `TRIN (Transport and infrastructure)`, or its code alone when the guide does not have it */
function rqaCategory(code: string): string {
    const meaning = t(`address_validation.details.rqa_categories.${code}`, { default: '' });
    return meaning ? `${code} (${meaning})` : code;
}

const rqaRows = (addresses: RqaDetails[]) => sharedRows(addresses, [
    ['address', ({ civic, street }) => [civic, street].filter((part) => part).join(' ')],
    ['unit_type', ({ unitType }) => unitType],
    ['unit_number', ({ unitNumber }) => unitNumber],
    ['postal_code', ({ postalCode }) => postalCode && formattedPostalCode(postalCode)],
    ['municipality', ({ municipality }) => municipality],
    ['borough', ({ borough }) => borough],
    ['state', ({ state }) => state],
    ['positioning', ({ positioning }) => positioning],
    ['characteristic', ({ characteristic }) => characteristic],
    ['category', ({ category }) => category && rqaCategory(category)],
    ['use_code', ({ useCode }) => useCode],
    ['unit_count', ({ unitCount }) => unitCount],
    ['lots', ({ lots }) => lotNumbers(lots)],
    ['assessment_id', ({ assessmentId }) => assessmentId],
    ['created_on', ({ createdOn }) => createdOn],
    ['modified_on', ({ modifiedOn }) => modifiedOn],
    ['id', ({ id }) => id]
]);

const dgeqRows = (addresses: DgeqDetails[]) => sharedRows(addresses, [
    ['address', ({ civic }) => civic],
    ['unit_number', ({ unitNumber }) => unitNumber],
    ['postal_code', ({ postalCode }) => postalCode && formattedPostalCode(postalCode)],
    ['category', ({ category, categoryDescription }) => (categoryDescription ? `${categoryDescription} (${category})` : category)],
    ['modified_on', ({ modifiedOn }) => modifiedOn],
    ['id', ({ id }) => id]
]);

/**
 * Sections with what the RQA and the DGEQ know of addresses (fork), collapsed by default. There is none for a source without
 * these addresses. Their details are asked to the API once a section is expanded.
 * @param context The iD application context
 * @param addresses Addresses shown when the sections are drawn
 * @returns The sections, in their order, and what makes them ask again the details the API did not give
 */
export function uiSectionsAddressDetails(context: iD.Context, addresses: () => DoorAddresses) {
    /** Last details asked to the API, with the error instead when it did not give them */
    let _details: { key: string; answer?: AddressDetails; error?: string } | undefined;

    /** Details of the addresses, asked when they are not the last ones */
    function details({ units, rqaPoints, civics }: DoorAddresses) {
        const unitIds = units.map(({ id }) => id).sort();
        const rqaIds = rqaPoints.flatMap(({ ids }) => ids).sort();
        const key = JSON.stringify([unitIds, rqaIds, civics]);
        if (_details?.key === key) return _details;
        const asked: typeof _details = { key };
        _details = asked;
        services.addressValidation.addressDetails(unitIds, rqaIds, civics)
            .then((answer) => { asked.answer = answer; })
            .catch(({ message }: Error) => { asked.error = t('address_validation.load_failed', { error: message }); })
            .finally(() => { sections.forEach((section) => section.reRender()); });
        return asked;
    }

    /** Section of a source whose details are asked once it is expanded, with a table for each address */
    function detailsSection(id: string, title: string, isThere: (addresses: DoorAddresses) => boolean, tables: (answer: AddressDetails) => DetailRow[][]) {
        return (uiSection(id, context) as any)
            .label(() => t.append(title))
            .expandedByDefault(false)
            .shouldDisplay(() => isThere(addresses()))
            .disclosureContent((selection: any) => {
                const { answer, error } = details(addresses());
                const state = error ?? (answer ? null : t('address_validation.details.loading'));
                selection.classed('address-details', true);
                selection.selectAll('.address-details-state').data(state ? [state] : [])
                    .join('div')
                    .attr('class', 'address-details-state')
                    .text((text: string) => text);
                const lines = selection.selectAll('table').data(answer ? tables(answer) : [])
                    .join((enter: any) => {
                        const table = enter.append('table');
                        table.append('tbody');
                        return table;
                    });
                renderRows(lines.select('tbody'), (rows: DetailRow[]) => rows, 'address_validation.details');
            });
    }

    const isInDgeq = ({ units, rqaPoints }: DoorAddresses) => (
        [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)]
            .some(({ sources }) => sources.includes('DGEQ'))
    );

    // uiSection is authored in JS; its fluent setters are not visible to TS
    const sections: any[] = [
        detailsSection('rqa-addresses', 'address_validation.details.rqa', ({ rqaPoints }) => rqaPoints.length > 0, ({ rqa }) => (
            Object.values(groupBy(rqa, ({ civic, street }) => `${civic} ${street}`)).map(rqaRows)
        )),
        detailsSection('dgeq-addresses', 'address_validation.details.dgeq', isInDgeq, ({ dgeq }) => (
            Object.values(groupBy(dgeq, ({ civic }) => civic)).map(dgeqRows)
        ))
    ];

    return {
        sections,
        forgetError() {
            if (_details?.error) _details = undefined;
        }
    };
}
