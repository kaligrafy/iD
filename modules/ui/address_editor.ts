import { addressChoices } from '../behavior/address_groups';
import { decidedPlace } from '../behavior/decisions';
import { warningsAbout } from '../behavior/registry_warnings';
import { t } from '../core/localizer';
import { modeBrowse } from '../modes/browse';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { svgIcon } from '../svg/icon';
import { renderAddAddress } from './add_address';
import { renderDecisions } from './address_decisions';
import { renderAddressGroups, renderSelectedGroups } from './address_groups';
import { renderDestroyed, renderLot, renderRqaPoint, renderUnits, renderWarnings } from './registry_units';

/**
 * Panel of the property registry units at the same place (fork): the addresses to check, the destroyed ones of their lot,
 * the form adding to OSM the address the RQA does not have, the buttons making the nodes of the ones it has, the decisions
 * on them, the number of their lot, then each unit. For an RQA point alone, its address instead of the units.
 * @param context The iD application context
 * @returns The panel, to give the item to with `error`, named as in the panels of the QA services: already shown, it
 * follows the changes of the item
 */
export function uiAddressEditor(context: iD.Context) {
    let _item: RegistryItem | undefined;
    let _selection: any;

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
        renderSelectedGroups(context, body);
        renderWarnings(context, body, warningsAbout(context, units));
        renderDestroyed(body, loc);
        renderAddAddress(context, body, units);
        renderAddressGroups(context, body, () => addressChoices(context, [], units));
        renderDecisions(context, body, decidedPlace(units, rqaPoint ? [rqaPoint] : services.addressValidation.rqaPointsOf(units)));
        renderRqaPoint(context, body, rqaPoint);
        renderLot(body, loc);
        renderUnits(context, body, units);
    }

    function addressEditor(selection: any) {
        _selection = selection;
        render();
    }

    addressEditor.error = (item: RegistryItem) => {
        _item = item;
        render();
        return addressEditor;
    };

    return addressEditor;
}
