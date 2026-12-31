import { groupBy } from 'es-toolkit';

import { roundedLoc } from '../core/registry_doors';
import type { PlacedUnit } from '../core/registry_lots';
import type { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from '../modes/browse';
import { modeSelect } from '../modes/select';
import { modeSelectError } from '../modes/select_error';
import { OsmAbstractEntity, QAItem, type EntityId, type osmNode } from '../osm';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { areUnitsShown } from './address_points';
import { doorInstead, placeDoor, placesOfDoor } from './registry_links';

/** Property registry units selected together or with OSM elements (fork), with the lasso or with Shift+click: the modes of iD
 * only select OSM elements or a single unit */

interface SelectedUnits {
    /** Mode entered with them: they are no longer selected in another one */
    mode: unknown;
    /** OSM elements selected with them: they are no longer selected without them, the mode being kept for another selection */
    nodeIds: EntityId[];
    /** First id of the units of each place, the one of their item in iD */
    unitIds: string[];
}

const _selectedByContext = new WeakMap<iD.Context, SelectedUnits>();

/** First ids of the units of each place inside a lasso
 * @param isInside Whether a location of this extent is in the lasso */
export function unitIdsInside(context: iD.Context, extent: geoExtent, isInside: (loc: Vec2) => boolean): string[] {
    if (!areUnitsShown(context)) return [];
    const units = services.addressValidation.units(extent).filter(({ loc }) => isInside(loc));
    return Object.values(groupBy(units, ({ loc }) => roundedLoc(loc).join()))
        .map((place) => place.map(({ id }) => id).sort()[0]);
}

/** Select units with OSM elements. Without any element, the panel is the one of the first units.
 * @param unitIds First id of the units of each place */
export function selectTogether(context: iD.Context, nodeIds: EntityId[], unitIds: string[]) {
    let mode: unknown = modeBrowse(context);
    if (nodeIds.length) mode = modeSelect(context, nodeIds);
    else if (unitIds.length) mode = modeSelectError(context, unitIds[0], 'addressValidation');
    _selectedByContext.set(context, { mode, nodeIds, unitIds });
    context.enter(mode as any);
    // Drawn at once: iD only draws the selected OSM elements again
    context.map().pan([0, 0]);
}

/** Units selected with the lasso or with Shift+click, by place, as long as their selection stays: undefined without one */
export function selectedPlaces(context: iD.Context): PlacedUnit[][] | undefined {
    const selected = _selectedByContext.get(context);
    if (!selected || selected.mode !== context.mode() || !services.addressValidation) return undefined;
    const selectedIds = context.selectedIDs();
    if (!selected.nodeIds.every((id) => selectedIds.includes(id))) return undefined;
    return selected.unitIds.flatMap((id) => {
        const item = services.addressValidation.getError(id);
        return item ? [item.units] : [];
    });
}

/** Whether something of the map is among the units and OSM elements selected together: a right click on it keeps them */
export function isInSelection(context: iD.Context, datum: { id?: string } | undefined): boolean {
    const places = selectedPlaces(context);
    const id = datum?.id;
    if (!places || !id) return false;
    return places.flat().some((unit) => unit.id === id) || context.selectedIDs().some((selectedId) => selectedId === id);
}

/** What the panel shows of the property registry: units at the same place, or an RQA point which no unit follows */
const selectedItem = (context: iD.Context): RegistryItem | undefined => (
    services.addressValidation?.getError(context.selectedErrorID() ?? '')
);

/** Selected units, by place, alone or not */
function allSelectedPlaces(context: iD.Context): PlacedUnit[][] {
    const units = selectedItem(context)?.units ?? [];
    return selectedPlaces(context) ?? (units.length ? [units] : []);
}

/** Whether units are selected, alone or not */
export const areUnitsSelected = (context: iD.Context): boolean => allSelectedPlaces(context).length > 0;

/** Whether several places are selected, the units on a selected door being at the same one */
export function areSeveralSelected(context: iD.Context): boolean {
    const ids = context.selectedIDs();
    const places = (selectedPlaces(context) ?? []).filter((units) => {
        const door = placeDoor(context, units);
        return !door || !ids.includes(door.id);
    });
    return ids.length + places.length > 1;
}

/** Whether Shift+click at this location is for the selection to go there: in the lot of the single selected place, unless
 * its units are the ones of another place. Also without any place selected: it is then for the units of the lot. */
export function isInSelectedLot(context: iD.Context, loc: Vec2): boolean {
    const [id, ...others] = context.selectedIDs();
    const item = selectedItem(context);
    if (!id && !item) return true;
    if (others.length || areSeveralSelected(context)) return false;
    const door = id ? context.hasEntity(id) as osmNode | undefined : undefined;
    const units = door ? placesOfDoor(context, door).flatMap((place) => place.units) : item?.units ?? [];
    const from = door ? units[0] && door.loc : item?.loc;
    if (!from) return false;
    const service = services.addressValidation;
    const lot = service.propertyAt(loc);
    const unitsThere = service.lotPlace(loc)?.units ?? [];
    const areOthers = units.length > 0 && unitsThere.length > 0 && !unitsThere.some((there) => units.some((unit) => unit.id === there.id));
    return lot !== undefined && lot.number === service.propertyAt(from)?.number && !areOthers;
}

/**
 * Add the units or the OSM element under Shift+click to the selection, or remove them from it, when there are units among
 * them. Units on their door are selected with it. Elsewhere, the selection stays.
 * @param datum What iD has under the mouse
 * @returns false without units, neither there nor selected: the click is for iD
 */
export function toggleSelected(context: iD.Context, datum: unknown): boolean {
    const target = doorInstead(context, datum);
    const entity = target instanceof OsmAbstractEntity ? target as osmNode : undefined;
    const isItem = target instanceof QAItem && target.service === 'addressValidation';
    const units = isItem ? (target as unknown as RegistryItem).units : [];
    const places = allSelectedPlaces(context);
    if (!places.length && !units.length) return false;
    if (!entity && !units.length) return true;

    const isThere = (place: PlacedUnit[]) => (
        entity ? placeDoor(context, place)?.id === entity.id : place.some(({ id }) => id === units[0].id)
    );
    const ids = context.selectedIDs();
    const isSelected = places.some(isThere) || (entity !== undefined && ids.includes(entity.id));
    const nodeIds: EntityId[] = [...ids.filter((id) => id !== entity?.id), ...(entity && !isSelected ? [entity.id] : [])];
    const unitIds = [...places.filter((place) => !isThere(place)), ...(units.length && !isSelected ? [units] : [])]
        .map((place) => place.map(({ id }) => id).sort()[0]);
    selectTogether(context, nodeIds, unitIds);
    return true;
}
