import { checkWarning } from '../behavior/address_points';
import { addressSourcesAround } from '../behavior/address_sources';
import { placeDoor } from '../behavior/registry_links';
import { warningsLeft } from '../behavior/registry_warnings';
import { localizer, t } from '../core/localizer';
import type { PlacedUnit } from '../core/registry_lots';
import type { RegistryAddress, Warning } from '../core/registry_types';
import { geoExtent } from '../geo';
import { modeBrowse } from '../modes/browse';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { byNumber } from '../svg/address_validation_styles';
import { svgIcon } from '../svg/icon';

/** Largest number of units shown, e.g. for a tower of condominiums (chosen by us) */
const MAX_UNITS = 50;

const sortedAddresses = ({ addresses }: PlacedUnit) => [...addresses].sort((a, b) => byNumber.compare(a.text, b.text));

/** What is known of a unit: the key of a title and a value each time
 * @param isLinked Whether it has an OSM door */
function rowsOf(unit: PlacedUnit, isLinked: boolean): [key: string, value: string][] {
    const text = (key: string) => t('address_validation.unit.' + key);
    const quantity = (value: number | null, symbol: string) => (
        value === null ? null : `${Math.round(value).toLocaleString(localizer.localeCode())} ${symbol}`
    );
    const { aligned, approximate, useCode, useDescription } = unit;
    const rows: [key: string, value: string | number | null][] = [
        ['position', [text(aligned ? 'aligned' : 'to_align'), ...(approximate ? [text('approximate')] : [])].join(', ')],
        ['osm', unit.separated ? text('separated') : isLinked ? text('linked') : null],
        ['use', useDescription && useCode !== null ? `${useDescription} (${useCode})` : useDescription ?? useCode],
        ['flats', unit.flats],
        ['rental_rooms', unit.rentalRooms],
        ['other_spaces', unit.otherSpaces],
        ['levels', unit.levels],
        ['built_year', unit.builtYear],
        ['levels_area', quantity(unit.levelsAreaM2, 'm²')],
        ['land_area', quantity(unit.landAreaM2, 'm²')],
        ['building_value', quantity(unit.buildingValue, '$')]
    ];
    return rows.flatMap(([key, value]) => (value === null ? [] : [[key, String(value)]]));
}

/**
 * Panel of the property registry units at the same place (fork): the addresses to check, the owners of their lot, then
 * each unit. Nothing is edited there.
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
        enter.append('h2').call(t.append('address_validation.panel_title'));
    }

    function renderOwners(body: any, item: RegistryItem) {
        const service = services.addressValidation;
        const owners = service.lotAt(item.loc)?.owners ?? [];
        const section = body.selectAll('.registry-lot-owners')
            .data(owners.length ? [owners] : [])
            .join((enter: any) => {
                const div = enter.append('div').attr('class', 'registry-lot-owners');
                div.append('h3');
                div.append('ul');
                return div;
            });
        section.select('h3').text(t('address_validation.owners', { year: String(service.formerYear() ?? '?') }));
        section.select('ul').selectAll('li').data(owners).join('li').text((owner: string) => owner);
    }

    /** Addresses to check of the units, each with the button to keep it as it is */
    function renderWarnings(body: any, item: RegistryItem) {
        const warnings = (warningsLeft(context) ?? []).filter(({ unitId }) => item.units.some(({ id }) => id === unitId));
        const sections = body.selectAll('.registry-warning')
            .data(warnings, ({ source, ids: [id] }: Warning) => `${source}-${id}`)
            .join((enter: any) => {
                const div = enter.append('div').attr('class', 'registry-warning');
                div.append('p');
                div.append('button')
                    .on('click', (_: Event, warning: Warning) => { checkWarning(context, warning); })
                    .text(t('address_validation.warning.check'));
                return div;
            });
        sections.select('p').text(({ kind, source, text }: Warning) => (
            t(`address_validation.warning.${kind}`, { address: text, source: source.toUpperCase() })
        ));
    }

    function renderUnits(body: any, item: RegistryItem) {
        const isLinked = placeDoor(context, item.units) !== undefined;
        const firstText = (unit: PlacedUnit) => sortedAddresses(unit)[0]?.text ?? '';
        const units = [...item.units].sort((a, b) => byNumber.compare(firstText(a), firstText(b)));
        const sections = body.selectAll('.registry-unit')
            .data(units.slice(0, MAX_UNITS), ({ id }: PlacedUnit) => id)
            .join((enter: any) => {
                const div = enter.append('div').attr('class', 'registry-unit');
                div.append('div').attr('class', 'registry-addresses');
                div.append('table').append('tbody');
                return div;
            })
            .order();
        const sourcesOf = addressSourcesAround(context, new geoExtent(item.loc));
        const addresses = sections.select('.registry-addresses').selectAll('h3')
            .data((unit: PlacedUnit) => (unit.addresses.length ? sortedAddresses(unit) : [null]))
            .join('h3')
            .text((address: RegistryAddress | null) => address?.text ?? t('address_validation.unit.no_address'));
        addresses.selectAll('.registry-sources')
            .data((address: RegistryAddress | null) => (address ? [sourcesOf(address).join(' ')] : []).filter((sources) => sources))
            .join('span')
            .attr('class', 'registry-sources')
            .text((sources: string) => sources);
        const rows = sections.select('tbody').selectAll('tr')
            .data((unit: PlacedUnit) => rowsOf(unit, isLinked), ([key]: [string]) => key)
            .join((enter: any) => {
                const row = enter.append('tr');
                row.append('th');
                row.append('td');
                return row;
            })
            .order();
        rows.select('th').text(([key]: [string]) => t('address_validation.unit.' + key));
        rows.select('td').text(([, value]: [string, string]) => value);

        body.selectAll('.registry-other-units')
            .data(units.length > MAX_UNITS ? [units.length - MAX_UNITS] : [])
            .join('div')
            .attr('class', 'registry-other-units')
            .text((count: number) => `+${count}`);
    }

    function render() {
        if (!_selection || !_item) return;
        renderHeader(_selection);
        const body = _selection.selectAll('.body').data([0]).join('div').attr('class', 'body address-editor');
        renderWarnings(body, _item);
        renderOwners(body, _item);
        renderUnits(body, _item);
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
