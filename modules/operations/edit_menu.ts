import { union } from 'es-toolkit';

import { areUnitsShown } from '../behavior/address_points';
import { decidedPlace, decidedPlaceOfDoor } from '../behavior/decisions';
import { addressesOfDoor } from '../behavior/door_addresses';
import { isDoorNode } from '../behavior/registry_links';
import { areSeveralSelected } from '../behavior/selected_units';
import { warnedLoc, warningsAbout, warningsLeft } from '../behavior/registry_warnings';
import type { DecidedPlace, PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import type { Warning } from '../core/registry_types';
import { geoVecLength, type Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import { services } from '../services';
import { operationAcceptLot } from './accept_lot';
import { operationsAddressGroups, operationsSelectedAddresses } from './address_groups';
import { operationCompleteAddress } from './complete_address';
import { operationConfirmOsmPlace } from './confirm_osm_place';
import { operationsEntrance } from './entrance';
import { operationsStreetLevel } from './street_level';

/** Largest distance between a right click and an address to check, in pixels (chosen by us): about the size of its ring */
const MAX_WARNING_DISTANCE_PX = 15;

/** Addresses to check under the mouse: iD does not select the RQA ones */
function warningsAt(context: iD.Context, point: Vec2): Warning[] {
    return (warningsLeft(context) ?? []).filter((warning) => {
        const loc = warnedLoc(context, warning);
        return loc !== undefined && geoVecLength(context.projection(loc), point) <= MAX_WARNING_DISTANCE_PX;
    });
}

/** What a right click is about on an address: registry units or an OSM door, which it selects, or one to check. Undefined
 * elsewhere. */
function addressAt(context: iD.Context, point: Vec2): {
    door?: osmNode;
    units: PlacedUnit[];
    /** RQA point selected, which follows no unit */
    rqaPoint?: PlacedRqaPoint;
    warnings: Warning[];
    /** What its decisions are on, as in its panel */
    decided?: DecidedPlace;
} | undefined {
    const [id, ...others] = context.selectedIDs();
    const entity = others.length ? undefined : context.hasEntity(id);
    const door = entity && isDoorNode(context, entity) ? entity : undefined;
    const item = services.addressValidation?.getError(context.selectedErrorID() ?? '');
    const isShown = areUnitsShown(context);
    const here = isShown ? warningsAt(context, point) : [];
    if (!door && !item && !here.length) return undefined;
    if (!isShown) return { units: [], warnings: [] };
    const units = item?.units ?? (door ? addressesOfDoor(context, door).units : []);
    const decided = door ? decidedPlaceOfDoor(context, door)
        : item && decidedPlace(units, item.rqaPoint ? [item.rqaPoint] : services.addressValidation.rqaPointsOf(units));
    return { door, units, rqaPoint: item?.rqaPoint, decided, warnings: union(warningsAbout(context, units, door), here) };
}

/**
 * Operations of the edit menu (fork), before the ones of the mode: the street-level imageries, or on an address, only
 * accepting its lot when it is to check, confirming its place in OSM when it is to correct there, adding its missing tags, creating, separating or grouping its OSM addresses, and
 * giving it a value of `entrance`. The addresses of several selected places are created or
 * grouped at once.
 * @param context The iD application context
 * @param point Where the menu is, in pixels
 */
export function editMenuOperations(context: iD.Context, point: Vec2): any[] {
    const mode: any = context.mode();
    const selected = areUnitsShown(context) && areSeveralSelected(context) ? operationsSelectedAddresses(context) : [];
    // In a lasso, the panel is the one of its first units
    const address = selected.length ? undefined : addressAt(context, point);
    const first = address
        ? [
            operationAcceptLot(context, address.warnings),
            ...(address.decided ? [operationConfirmOsmPlace(context, address.decided)] : []),
            ...(address.door ? [operationCompleteAddress(context, address.door)] : []),
            ...operationsAddressGroups(context, address.door, address.units, address.rqaPoint),
            ...operationsEntrance(context, address.door, address.units)
        ].filter((operation) => operation.available())
        : [...selected, ...operationsStreetLevel(context)];
    return [...first, ...(mode.operations?.() ?? [])];
}
