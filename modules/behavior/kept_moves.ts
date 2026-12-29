import { t } from '../core/localizer';
import { prefs } from '../core/preferences';
import { services } from '../services';
import type { AddressValidation } from '../services/address_validation';
import { performMoves } from './address_points';

/** Moves of the property registry units and RQA points not saved yet, kept in the preferences of iD from one page to the
 * next one (fork), as iD does with its edits: in one tab at a time. Nothing else of the registry is kept. */

/** Name of the preference, for the API in use: another one can have another database */
const prefName = (service: AddressValidation) => `address-validation.moves.${service.apiUrl()}`;

/** Moves kept by this page, null for none: until it has some, it does not replace those of the page before */
const _keptByContext = new WeakMap<iD.Context, string | null>();

/** Keep the pending moves of the service, to call each time they change */
export function keepPendingMoves(context: iD.Context, service: AddressValidation) {
    const moves = service.pendingMoves();
    const kept = moves.units.length || moves.rqaPoints.length ? JSON.stringify(moves) : null;
    if (kept === (_keptByContext.get(context) ?? null) || !context.history().locked()) return;
    _keptByContext.set(context, kept);
    prefs(prefName(service), kept);
}

/** Give up the moves of the page before */
export function forgetKeptMoves(context: iD.Context) {
    const service = services.addressValidation;
    if (service && context.history().locked()) prefs(prefName(service), null);
}

/** Put the moves of the page before back, as one step of the edits of iD */
export function restoreKeptMoves(context: iD.Context) {
    const service = services.addressValidation;
    const kept = service && context.history().locked() && prefs(prefName(service));
    if (!kept) return;
    // Those already saved are not kept again
    forgetKeptMoves(context);
    performMoves(context, service.keptMoves(JSON.parse(kept)), { annotation: t('address_validation.restore_annotation') });
}
