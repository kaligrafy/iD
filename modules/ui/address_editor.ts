import { select as d3_select } from 'd3-selection';
import { uniq } from 'es-toolkit';

import { addressChoices, rqaPointChoices } from '../behavior/address_groups';
import { decidedPlace } from '../behavior/decisions';
import type { DoorAddresses } from '../behavior/door_addresses';
import { warningsAbout } from '../behavior/registry_warnings';
import { t } from '../core/localizer';
import { modeBrowse } from '../modes/browse';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { svgIcon } from '../svg/icon';
import { renderAddAddress } from './add_address';
import { renderDecisions } from './address_decisions';
import { renderAddressGroups, renderSelectedGroups } from './address_groups';
import { renderGoneAddresses, renderLot, renderRqaPoint, renderUnits, renderWarnings } from './registry_units';
import { uiSectionsAddressDetails } from './sections/address_details';

/**
 * Panel of the property registry units at the same place (fork): the addresses to check, what is left to do and the decisions
 * on them, the buttons making the nodes of the addresses the RQA has, the form adding to OSM the one it does not have, the
 * destroyed and removed ones of their lot, the number of their lot, then each unit, and what the RQA and the DGEQ know of their addresses.
 * For an RQA point alone, the button creating its OSM address, and its address instead of the units.
 * @param context The iD application context
 * @returns The panel, to give the item to with `error`, named as in the panels of the QA services: already shown, it
 * follows the changes of the item
 */
export function uiAddressEditor(context: iD.Context) {
    let _item: RegistryItem | undefined;
    let _selection: any;
    const _details = uiSectionsAddressDetails(context, addresses);

    function addresses(): DoorAddresses {
        const { units, rqaPoint } = _item!;
        const civics = rqaPoint ? rqaPoint.address.civics : units.flatMap((unit) => unit.addresses).flatMap((address) => address.civics);
        return { units, rqaPoints: rqaPoint ? [rqaPoint] : services.addressValidation.rqaPointsOf(units), civics: uniq(civics) };
    }

    function renderHeader(selection: any) {
        const enter = selection.selectAll('.header').data([0]).enter()
            .append('div').attr('class', 'header fillL');
        enter.append('button')
            .attr('class', 'close')
            .attr('title', t('icons.close'))
            .on('click', () => context.enter(modeBrowse(context)))
            .call(svgIcon('#iD-icon-close'));
        enter.append('h2');
        selection.select('.header h2')
            .text(t(_item!.rqaPoint ? 'address_validation.rqa_panel_title' : 'address_validation.panel_title'));
    }

    function render() {
        if (!_selection || !_item) return;
        const { loc, units, rqaPoint } = _item;
        renderHeader(_selection);
        const body = _selection.selectAll('.body').data([0]).join('div').attr('class', 'body address-editor');
        // What is to do and the decisions first, not to miss them, then the edits of OSM
        const parts: ((part: any) => void)[] = [
            (part) => { renderWarnings(context, part, warningsAbout(context, units)); },
            (part) => { renderDecisions(context, part, decidedPlace(units, addresses().rqaPoints)); },
            (part) => { renderSelectedGroups(context, part); },
            (part) => { renderAddressGroups(context, part, () => (rqaPoint ? rqaPointChoices(context, rqaPoint) : addressChoices(context, [], units))); },
            (part) => { renderAddAddress(context, part, units); },
            (part) => { renderGoneAddresses(part, loc); },
            (part) => { renderRqaPoint(context, part, rqaPoint); },
            (part) => { renderLot(part, loc); },
            (part) => { renderUnits(context, part, units); },
            ..._details.sections.map((section) => (part: any) => { part.call(section.render); })
        ];
        // Each one in its own element: what is only known once more data is loaded is then drawn in its place, not at the end
        body.selectAll('.address-editor-part').data(parts)
            .join('div')
            .attr('class', 'address-editor-part')
            .each(function(this: HTMLElement, renderPart: (part: any) => void) { renderPart(d3_select(this)); });
    }

    function addressEditor(selection: any) {
        _selection = selection;
        render();
    }

    addressEditor.error = (item: RegistryItem) => {
        // Tried again for the next place
        if (_item?.id !== item.id) _details.forgetError();
        _item = item;
        render();
        return addressEditor;
    };

    return addressEditor;
}
