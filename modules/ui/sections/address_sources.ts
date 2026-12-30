import { uniq } from 'es-toolkit';

import { decidedPlace, decisionChoices } from '../../behavior/decisions';
import { addressesOfDoor, type DoorAddresses } from '../../behavior/door_addresses';
import { addressNotInRqa } from '../../behavior/missing_address';
import { warningsAbout } from '../../behavior/registry_warnings';
import { t } from '../../core/localizer';
import type { AddressDetails, DgeqDetails, RqaDetails, Warning } from '../../core/registry_types';
import type { EntityId } from '../../osm';
import { services } from '../../services';
import { renderAddAddress } from '../add_address';
import { renderDecisions } from '../address_decisions';
import {
    destroyedAt,
    formattedPostalCode,
    renderDestroyed,
    renderLot,
    renderRows,
    renderUnits,
    renderWarnings,
    type DetailRow
} from '../registry_units';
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
    ['category', ({ category }) => category],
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
 * Sections of the panel of an OSM address or entrance (fork): the addresses to check of its property registry units,
 * the destroyed ones of their lot, the form adding to an entrance the address the RQA does not have, and the decisions on
 * them, then what the property registry, the RQA and the DGEQ know of it, collapsed by default. There is none for a source
 * without this address, nor for another element.
 * @param context The iD application context
 * @returns The sections, in their order
 */
export function uiSectionsAddressSources(context: iD.Context) {
    let _entityIDs: EntityId[] = [];
    /** Last details asked to the API, with the error instead when it did not give them */
    let _details: { key: string; answer?: AddressDetails; error?: string } | undefined;

    function selectedNode() {
        const [id, ...others] = _entityIDs;
        return others.length || !id || !services.addressValidation ? undefined : context.hasEntity(id);
    }

    function addresses(): DoorAddresses {
        const node = selectedNode();
        return node ? addressesOfDoor(context, node) : { units: [], rqaPoints: [], civics: [] };
    }

    function decided() {
        const { units, rqaPoints } = addresses();
        return decidedPlace(units, rqaPoints);
    }

    function warnings(): Warning[] {
        const node = selectedNode();
        return node ? warningsAbout(context, addresses().units, node) : [];
    }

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

    /** Section of a source whose details are asked once it is expanded */
    function detailsSection(id: string, title: string, isThere: (addresses: DoorAddresses) => boolean, rows: (answer: AddressDetails) => DetailRow[]) {
        return newSection(id)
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
                const tables = selection.selectAll('table').data(answer ? [answer] : [])
                    .join((enter: any) => {
                        const table = enter.append('table');
                        table.append('tbody');
                        return table;
                    });
                renderRows(tables.select('tbody'), rows, 'address_validation.details');
            });
    }

    function newSection(id: string) {
        // uiSection is authored in JS; its fluent setters are not visible to TS
        const section: any = uiSection(id, context);
        section.entityIDs = (ids: EntityId[]) => {
            _entityIDs = ids;
            // Tried again for the next element
            if (_details?.error) _details = undefined;
            return section;
        };
        return section;
    }

    const isInDgeq = ({ units, rqaPoints }: DoorAddresses) => (
        [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)]
            .some(({ sources }) => sources.includes('DGEQ'))
    );

    const sections: any[] = [
        newSection('registry-warnings')
            .shouldDisplay(() => warnings().length > 0)
            .content((selection: any) => {
                renderWarnings(context, selection.classed('address-details', true), warnings());
            }),
        newSection('registry-destroyed')
            .shouldDisplay(() => {
                const [unit] = addresses().units;
                return unit !== undefined && destroyedAt(unit.loc).length > 0;
            })
            .content((selection: any) => {
                renderDestroyed(selection.classed('address-details', true), addresses().units[0].loc);
            }),
        newSection('registry-add-address')
            .shouldDisplay(() => {
                const { units } = addresses();
                return units.length > 0 && addressNotInRqa(context, units) !== undefined;
            })
            .content((selection: any) => {
                renderAddAddress(context, selection.classed('address-details', true), addresses().units);
            }),
        newSection('registry-decisions')
            .label(() => t.append('address_validation.decisions.title'))
            .shouldDisplay(() => decisionChoices(decided()).length > 0)
            .disclosureContent((selection: any) => {
                renderDecisions(context, selection.classed('address-details', true), decided());
            }),
        newSection('registry-units')
            .label(() => t.append('address_validation.panel_title'))
            .expandedByDefault(false)
            .shouldDisplay(() => addresses().units.length > 0)
            .disclosureContent((selection: any) => {
                const { units } = addresses();
                selection.classed('address-details', true);
                renderLot(selection, units[0].loc);
                renderUnits(context, selection, units);
            }),
        detailsSection('rqa-addresses', 'address_validation.details.rqa', ({ rqaPoints }) => rqaPoints.length > 0, ({ rqa }) => rqaRows(rqa)),
        detailsSection('dgeq-addresses', 'address_validation.details.dgeq', isInDgeq, ({ dgeq }) => dgeqRows(dgeq))
    ];
    services.addressValidation?.onChange(() => { sections.forEach((section) => section.reRender()); });
    return sections;
}
