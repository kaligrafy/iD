import { uniq } from 'es-toolkit';

import { checkWarning } from '../behavior/address_points';
import { addressSourcesAround } from '../behavior/address_sources';
import { addressNotInRqa } from '../behavior/missing_address';
import { decidePostpone, postponeDecisions, type PostponeDecision } from '../behavior/postpone';
import { placeDoor } from '../behavior/registry_links';
import { localizer, t } from '../core/localizer';
import { lotExtent, shapeContains, type PlacedUnit } from '../core/registry_lots';
import { postponedText } from '../core/registry_postponed';
import type { DestroyedAddress, Lot, RegistryAddress, Warning } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { byNumber } from '../svg/address_validation_styles';

/** Parts of the panels about the property registry units (fork), each one drawn again in the same element once they
 * change. Nothing is edited there. */

/** Largest number of units shown, e.g. for a tower of condominiums (chosen by us) */
const MAX_UNITS = 50;

/** The key of a title and a value */
export type DetailRow = [key: string, value: string];

const sortedAddresses = ({ addresses }: PlacedUnit) => [...addresses].sort((a, b) => byNumber.compare(a.text, b.text));

/** What is known of a unit
 * @param isLinked Whether it has an OSM door */
function rowsOf(unit: PlacedUnit, isLinked: boolean): DetailRow[] {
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
 * Draw the rows of tables.
 * @param tables Selection of their `tbody`
 * @param rows Rows of a table, from its data
 * @param prefix Prefix of the keys of the titles in the texts of iD
 */
export function renderRows<T>(tables: any, rows: (datum: T) => DetailRow[], prefix: string) {
    const lines = tables.selectAll('tr')
        .data(rows, ([key]: DetailRow) => key)
        .join((enter: any) => {
            const line = enter.append('tr');
            line.append('th');
            line.append('td');
            return line;
        })
        .order();
    lines.select('th').text(([key]: DetailRow) => t(`${prefix}.${key}`));
    lines.select('td').text(([, value]: DetailRow) => value);
}

/** Postal code as in OSM, e.g. `G4T 6A6` */
export function formattedPostalCode(code: string): string {
    return code.trim().toUpperCase().replace(/^(\w{3})(\w{3})$/, '$1 $2');
}

/** Destroyed RQA addresses in the lot of a location, by civic number */
export function destroyedAt(loc: Vec2): DestroyedAddress[] {
    const service = services.addressValidation;
    const lot = service.propertyAt(loc);
    if (!lot) return [];
    return service.destroyedAddresses(lotExtent(lot))
        .filter(({ lon, lat }) => shapeContains(lot.shape, [lon, lat]))
        .sort((a, b) => byNumber.compare(a.text, b.text));
}

/** Destroyed RQA addresses in the lot of a location, each with its date */
export function renderDestroyed(body: any, loc: Vec2) {
    body.selectAll('.registry-destroyed')
        .data(destroyedAt(loc), ({ id }: DestroyedAddress) => id)
        .join('p')
        .attr('class', 'registry-destroyed')
        .text(({ text, destroyedOn }: DestroyedAddress) => (
            t('address_validation.destroyed.panel', { address: text, date: destroyedOn })
        ));
}

/** Number of the lot of a location, and of the former one there: the RQA can still declare it */
export function renderLot(body: any, loc: Vec2) {
    const { existing, former } = services.addressValidation.lotsAt(loc);
    const lots: [key: string, lot: Lot | undefined][] = [['lot', existing], ['former_lot', former]];
    const tables = body.selectAll('.registry-lot')
        .data([lots.flatMap(([key, lot]) => (lot ? [[key, lot.number]] : []))])
        .join((enter: any) => {
            const table = enter.append('table').attr('class', 'registry-lot');
            table.append('tbody');
            return table;
        });
    renderRows(tables.select('tbody'), (rows: DetailRow[]) => rows, 'address_validation.unit');
}

/** Addresses to check, each with the button to keep it as it is */
export function renderWarnings(context: iD.Context, body: any, warnings: Warning[]) {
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

/** Whether the decisions on units are in their panel: they are postponed, or they may no longer be there, the RQA not having
 * their address. The menu of a right click has them for all of them. */
export function hasPostpone(context: iD.Context, units: PlacedUnit[]): boolean {
    return units.some(({ postponed }) => postponed) || addressNotInRqa(context, units) !== undefined;
}

/** Whether units are postponed, with the buttons to postpone them or no longer */
export function renderPostpone(context: iD.Context, body: any, units: PlacedUnit[]) {
    const section = body.selectAll('.registry-postpone')
        .data(units.length && hasPostpone(context, units) ? [units] : [])
        .join('div')
        .attr('class', 'registry-postpone');
    const texts = uniq(units.flatMap(({ postponed }) => (postponed ? [
        t(`address_validation.postpone.panel.${postponed.revalidate ? 'to_validate' : 'postponed'}`, { decision: postponedText(postponed) })
    ] : [])));
    section.selectAll('p').data(texts).join('p').text((text: string) => text);
    section.selectAll('button')
        .data(postponeDecisions(units), (decision: PostponeDecision) => decision)
        .join('button')
        .attr('title', (decision: PostponeDecision) => t(`address_validation.postpone.${decision}.description`))
        .text((decision: PostponeDecision) => t(`address_validation.postpone.${decision}.title`))
        .on('click', (_: Event, decision: PostponeDecision) => { decidePostpone(context, units, decision); });
}

/** Units of a lot by civic number, with their addresses and what is known of them */
export function renderUnits(context: iD.Context, body: any, units: PlacedUnit[]) {
    const isLinked = placeDoor(context, units) !== undefined;
    const firstText = (unit: PlacedUnit) => sortedAddresses(unit)[0]?.text ?? '';
    const sorted = [...units].sort((a, b) => byNumber.compare(firstText(a), firstText(b)));
    const sections = body.selectAll('.registry-unit')
        .data(sorted.slice(0, MAX_UNITS), ({ id }: PlacedUnit) => id)
        .join((enter: any) => {
            const div = enter.append('div').attr('class', 'registry-unit');
            div.append('div').attr('class', 'registry-addresses');
            div.append('table').append('tbody');
            return div;
        })
        .order();
    const sourcesOf = addressSourcesAround(context, new geoExtent(units[0].loc));
    const addresses = sections.select('.registry-addresses').selectAll('h3')
        .data((unit: PlacedUnit) => (unit.addresses.length ? sortedAddresses(unit) : [null]))
        .join('h3')
        .text((address: RegistryAddress | null) => address?.text ?? t('address_validation.unit.no_address'));
    addresses.selectAll('.registry-sources')
        .data((address: RegistryAddress | null) => (address ? [sourcesOf(address).join(' ')] : []).filter((sources) => sources))
        .join('span')
        .attr('class', 'registry-sources')
        .text((sources: string) => sources);
    renderRows(sections.select('tbody'), (unit: PlacedUnit) => rowsOf(unit, isLinked), 'address_validation.unit');

    body.selectAll('.registry-other-units')
        .data(units.length > MAX_UNITS ? [units.length - MAX_UNITS] : [])
        .join('div')
        .attr('class', 'registry-other-units')
        .text((count: number) => `+${count}`);
}
