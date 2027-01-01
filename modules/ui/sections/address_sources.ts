import { decidedPlaceOfDoor, decisionChoices } from '../../behavior/decisions';
import { addressesOfDoor, type DoorAddresses } from '../../behavior/door_addresses';
import { addressNotInRqa } from '../../behavior/missing_address';
import { warningsAbout } from '../../behavior/registry_warnings';
import { t } from '../../core/localizer';
import type { Warning } from '../../core/registry_types';
import type { EntityId } from '../../osm';
import { services } from '../../services';
import { renderAddAddress } from '../add_address';
import { renderDecisions } from '../address_decisions';
import {
    destroyedAt,
    renderDestroyed,
    renderLot,
    renderUnits,
    renderWarnings
} from '../registry_units';
import { uiSection } from '../section';
import { uiSectionsAddressDetails } from './address_details';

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

    function selectedNode() {
        const [id, ...others] = _entityIDs;
        return others.length || !id || !services.addressValidation ? undefined : context.hasEntity(id);
    }

    function addresses(): DoorAddresses {
        const node = selectedNode();
        return node ? addressesOfDoor(context, node) : { units: [], rqaPoints: [], civics: [] };
    }

    const details = uiSectionsAddressDetails(context, addresses);

    function decided() {
        const node = selectedNode();
        return node ? decidedPlaceOfDoor(context, node) : { units: [], rqaPoints: [] };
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
        ...details.sections.map(withEntityIDs)
    ];
    services.addressValidation?.onChange(() => { sections.forEach((section) => section.reRender()); });
    return sections;
}
