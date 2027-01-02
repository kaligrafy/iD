import { select as d3_select } from 'd3-selection';
import { groupBy, uniq } from 'es-toolkit';

import { decidedPlaceOfDoor, decisionChoices } from '../../behavior/decisions';
import { addressesOfDoor, type DoorAddresses } from '../../behavior/door_addresses';
import { addressNotInRqa } from '../../behavior/missing_address';
import { leftToDo } from '../../behavior/next_address';
import { rqaPointsAloneAt } from '../../behavior/registry_links';
import { warningsAbout } from '../../behavior/registry_warnings';
import { t } from '../../core/localizer';
import type { DecidedPlace } from '../../core/registry_lots';
import type { Warning } from '../../core/registry_types';
import type { EntityId } from '../../osm';
import { services } from '../../services';
import { renderAddAddress } from '../add_address';
import { renderDecisions } from '../address_decisions';
import {
    goneAddressesAt,
    renderGoneAddresses,
    renderLot,
    renderUnits,
    renderWarnings
} from '../registry_units';
import { uiSection } from '../section';
import { uiSectionsAddressDetails } from './address_details';

const idsOf = ({ units, rqaPoints }: DecidedPlace) => [...units, ...rqaPoints].map(({ id }) => id);

/** Addresses of a place, each once */
function textOf({ units, rqaPoints }: DecidedPlace): string {
    const addresses = [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)];
    return uniq(addresses.filter(({ civics }) => civics.length).map(({ text }) => text)).join(', ');
}

/**
 * Sections of the panel of an OSM address or entrance (fork). The first ones, above the fields of iD not to miss them: the
 * addresses to check of its property registry units, then what is left to do and the decisions on them. The others: the
 * destroyed and removed addresses of their lot, the form adding to an entrance the address the RQA does not have, then what the property registry, the RQA and the DGEQ know of it, collapsed by default. There is none for a source
 * without this address, nor for another element.
 * @param context The iD application context
 * @returns The first sections and the other ones, in their order
 */
export function uiSectionsAddressSources(context: iD.Context) {
    let _entityIDs: EntityId[] = [];

    function selectedNode() {
        const [id, ...others] = _entityIDs;
        return others.length || !id || !services.addressValidation ? undefined : context.hasEntity(id);
    }

    function addresses(): DoorAddresses {
        const node = selectedNode();
        return node ? addressesOfDoor(context, node) : { units: [], rqaPoints: [], civics: [] };
    }

    const details = uiSectionsAddressDetails(context, addresses);

    /** What the decisions are taken on: the addresses of the door, each one apart without unit, then each other RQA address at
     * its point, e.g. the one of another street. A decision on one is not for the others. */
    function decidedPlaces(): DecidedPlace[] {
        const node = selectedNode();
        if (!node) return [];
        const ofDoor = decidedPlaceOfDoor(context, node);
        const others = rqaPointsAloneAt(context, node).filter(({ id }) => ofDoor.rqaPoints.every((point) => point.id !== id));
        const places = ofDoor.units.length
            ? [ofDoor]
            : Object.values(groupBy(ofDoor.rqaPoints, ({ address }) => address.text)).map((rqaPoints) => ({ ...ofDoor, rqaPoints }));
        return [...places, ...others.map((point) => ({ units: [], rqaPoints: [point] }))]
            .filter((place) => decisionChoices(place).length > 0 || leftToDo(context, place).length > 0);
    }

    function warnings(): Warning[] {
        const node = selectedNode();
        return node ? warningsAbout(context, addresses().units, node) : [];
    }

    function withEntityIDs(section: any) {
        section.entityIDs = (ids: EntityId[]) => {
            _entityIDs = ids;
            details.forgetError();
            return section;
        };
        return section;
    }

    function newSection(id: string) {
        // uiSection is authored in JS; its fluent setters are not visible to TS
        return withEntityIDs(uiSection(id, context));
    }

    const first: any[] = [
        newSection('registry-warnings')
            .shouldDisplay(() => warnings().length > 0)
            .content((selection: any) => {
                renderWarnings(context, selection.classed('address-details', true), warnings());
            }),
        newSection('registry-decisions')
            .label(() => t.append('address_validation.decisions.title'))
            .shouldDisplay(() => decidedPlaces().length > 0)
            .disclosureContent((selection: any) => {
                const places = decidedPlaces();
                const blocks = selection.classed('address-details', true).selectAll('.registry-place')
                    .data(places, (place: DecidedPlace) => idsOf(place).join())
                    .join('div')
                    .attr('class', 'registry-place')
                    .order();
                blocks.selectAll('h3')
                    .data((place: DecidedPlace) => (places.length > 1 ? [textOf(place)] : []))
                    .join((enter: any) => enter.insert('h3', ':first-child'))
                    .text((text: string) => text);
                blocks.each(function (this: HTMLElement, place: DecidedPlace) {
                    renderDecisions(context, d3_select(this), place);
                });
            })
    ];
    const others: any[] = [
        newSection('registry-destroyed')
            .shouldDisplay(() => {
                const [unit] = addresses().units;
                return unit !== undefined && goneAddressesAt(unit.loc).length > 0;
            })
            .content((selection: any) => {
                renderGoneAddresses(selection.classed('address-details', true), addresses().units[0].loc);
            }),
        newSection('registry-add-address')
            .shouldDisplay(() => {
                const { units } = addresses();
                return units.length > 0 && addressNotInRqa(context, units) !== undefined;
            })
            .content((selection: any) => {
                renderAddAddress(context, selection.classed('address-details', true), addresses().units);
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
        ...details.sections.map(withEntityIDs)
    ];
    services.addressValidation?.onChange(() => { [...first, ...others].forEach((section) => section.reRender()); });
    return { first, others };
}
