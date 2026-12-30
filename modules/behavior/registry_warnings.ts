import type { PlacedUnit } from '../core/registry_lots';
import type { Warning } from '../core/registry_types';
import type { Vec2 } from '../geo/vector';
import type { NodeId, OsmEntity } from '../osm';
import { services } from '../services';

/** Addresses to check of the active sector of the property registry (fork), where they are with the edits of iD */

/** Where the address of a warning is now, undefined when its OSM node no longer exists or has another number. An address
 * which is not loaded is where the API has it. */
export function warnedLoc(context: iD.Context, { source, ids: [id], lon, lat, text }: Warning): Vec2 | undefined {
    const loc: Vec2 = [lon, lat];
    if (source === 'rqa') return services.addressValidation.rqaLoc(id) ?? loc;
    const node = context.hasEntity(id.replace('node/', 'n') as NodeId);
    if (!node) return context.connection().isDataLoaded(loc) ? undefined : loc;
    return text.startsWith(`${node.tags['addr:housenumber']} `) ? node.loc : undefined;
}

/** Whether an address is now in the lot of its unit (see `propertyAt`), or no longer exists */
function isSettled(context: iD.Context, warning: Warning): boolean {
    const service = services.addressValidation;
    const loc = warnedLoc(context, warning);
    if (!loc) return true;
    const unitLoc = service.unitLoc(warning.unitId);
    const lot = unitLoc && service.propertyAt(unitLoc);
    return lot !== undefined && service.propertyAt(loc)?.number === lot.number;
}

/** Warnings of the active sector left to settle, null while they are not received */
export function warningsLeft(context: iD.Context): Warning[] | null {
    return services.addressValidation.warnings.list()?.filter((warning) => !isSettled(context, warning)) ?? null;
}

/** Warnings left to settle about the addresses of these units, and about an OSM node */
export function warningsAbout(context: iD.Context, units: PlacedUnit[], node?: OsmEntity): Warning[] {
    return (warningsLeft(context) ?? []).filter(({ source, ids, unitId }) => (
        units.some(({ id }) => id === unitId)
        || (source === 'osm' && node && ids.includes(`${node.type}/${node.osmId()}`))
    ));
}

/** Whether nothing is left in the active sector: no unit to align, and no warning */
export function isSectorComplete(context: iD.Context): boolean {
    const { sector } = services.addressValidation;
    return sector.current() !== null && sector.remaining() === 0 && warningsLeft(context)?.length === 0;
}
