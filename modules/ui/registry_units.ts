import { checkWarning } from '../behavior/address_points';
import { addressSourcesAround } from '../behavior/address_sources';
import { placeDoor } from '../behavior/registry_links';
import { localizer, t } from '../core/localizer';
import { lotExtent, shapeContains, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import type { RegistryAddress, Warning } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { byNumber, removedVersions } from '../svg/address_validation_styles';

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
    const { aligned, approximate, maxErrorM, useCode, useDescription } = unit;
    const approximation = maxErrorM ? t('address_validation.unit.approximate_within', { distance: maxErrorM }) : text('approximate');
    const rows: [key: string, value: string | number | null][] = [
        ['position', [text(aligned ? 'aligned' : 'to_align'), ...(approximate ? [approximation] : [])].join(', ')],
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

/** RQA addresses in the lot of a location which are destroyed or, while the history of the RQA is shown, removed from it, by
 * civic number, with what tells it */
export function goneAddressesAt(loc: Vec2): { id: string; description: string }[] {
    const service = services.addressValidation;
    const lot = service.propertyAt(loc);
    if (!lot) return [];
    const extent = lotExtent(lot);
    const destroyed = service.destroyedAddresses(extent).map((address) => ({
        ...address,
        description: t('address_validation.destroyed.panel', { address: address.text, date: address.destroyedOn })
    }));
    const removed = service.removedAddresses(extent).map((address) => ({
        ...address,
        description: [
            t('address_validation.removed.panel', { address: address.text, versions: removedVersions(address) }),
            address.destroyedOn
                ? t('address_validation.removed.destroyed', { date: address.destroyedOn })
                : t('address_validation.removed.unknown')
        ].join(' ')
    }));
    return [...destroyed, ...removed]
        .filter(({ lon, lat }) => shapeContains(lot.shape, [lon, lat]))
        .sort((a, b) => byNumber.compare(a.text, b.text));
}

/** Destroyed and removed RQA addresses in the lot of a location, each with its dates */
export function renderGoneAddresses(body: any, loc: Vec2) {
    body.selectAll('.registry-destroyed')
        .data(goneAddressesAt(loc), ({ id }: { id: string }) => id)
        .join('p')
        .attr('class', 'registry-destroyed')
        .text(({ description }: { description: string }) => description);
}

/** Number of the lot of a location, of the former one there, which the RQA can still declare, and of the one from which the
 * units there were put on their door, when it is another one */
export function renderLot(body: any, loc: Vec2) {
    const service = services.addressValidation;
    const { existing, former } = service.lotsAt(loc);
    const origin = service.rqaPoints(new geoExtent(loc)).find(({ link }) => link?.unitId && link.lot !== existing?.number)?.link?.lot ?? undefined;
    const lots: [key: string, number: string | undefined][] = [
        ['lot', existing?.number],
        ['former_lot', former?.number],
        ['original_lot', origin]
    ];
    const tables = body.selectAll('.registry-lot')
        .data([lots.flatMap(([key, number]) => (number ? [[key, number]] : []))])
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

/** Titles with addresses, each with its sources
 * @param sections Selection of their elements
 * @param addressesOf Addresses of an element, from its data: null without any
 * @param loc Where they are */
function renderAddresses<T>(sections: any, addressesOf: (datum: T) => (RegistryAddress | null)[], context: iD.Context, loc: Vec2) {
    const sourcesOf = addressSourcesAround(context, new geoExtent(loc));
    const addresses = sections.selectAll('h3')
        .data(addressesOf)
        .join('h3')
        .text((address: RegistryAddress | null) => address?.text ?? t('address_validation.unit.no_address'));
    addresses.selectAll('.registry-sources')
        .data((address: RegistryAddress | null) => (address ? [sourcesOf(address).join(' ')] : []).filter((sources) => sources))
        .join('span')
        .attr('class', 'registry-sources')
        .text((sources: string) => sources);
}

/** Address of an RQA point which no unit follows, nothing without it */
export function renderRqaPoint(context: iD.Context, body: any, point: PlacedRqaPoint | undefined) {
    const sections = body.selectAll('.rqa-address')
        .data(point ? [point] : [], ({ id }: PlacedRqaPoint) => id)
        .join('div')
        .attr('class', 'rqa-address registry-addresses');
    if (point) renderAddresses(sections, ({ address }: PlacedRqaPoint) => [address], context, point.loc);
}

/** Units of a lot by civic number, with their addresses and what is known of them */
export function renderUnits(context: iD.Context, body: any, units: PlacedUnit[]) {
    const isLinked = units.length > 0 && placeDoor(context, units) !== undefined;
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
    if (units.length) {
        const addressesOf = (unit: PlacedUnit) => (unit.addresses.length ? sortedAddresses(unit) : [null]);
        renderAddresses(sections.select('.registry-addresses'), addressesOf, context, units[0].loc);
    }
    renderRows(sections.select('tbody'), (unit: PlacedUnit) => rowsOf(unit, isLinked), 'address_validation.unit');

    body.selectAll('.registry-other-units')
        .data(units.length > MAX_UNITS ? [units.length - MAX_UNITS] : [])
        .join('div')
        .attr('class', 'registry-other-units')
        .text((count: number) => `+${count}`);
}
