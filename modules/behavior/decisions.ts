import { isEqual, uniqWith } from 'es-toolkit';

import { t } from '../core/localizer';
import type { DecidedPlace, PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import { isPostponed } from '../core/registry_postponed';
import type { DoorDecision, Remark } from '../core/registry_types';
import { geoExtent } from '../geo';
import { services } from '../services';
import { showMessage } from './address_points';
import { MAX_DISTANCE_M } from './address_sources';

/** Decisions taken by hand on the addresses of a door (fork): the API saves them with the ones of the address validation
 * page. The texts of iD have their names. */

/** Choices for units in the menu of a right click */
export type PostponeDecision = 'postpone' | 'probably_demolished' | 'undo_postpone';

/** Choices in the panel. `report_missing`: report to the RQA of an address it does not have. */
export type DecisionChoice = 'note' | 'postpone' | 'probably_demolished' | 'report' | 'report_missing' | 'report_mamh';

/** Whether the API can save a decision on units: it needs a civic number */
const haveNumber = (units: PlacedUnit[]) => units.some(({ addresses }) => addresses.some(({ civics }) => civics.length));

/** Choices for units at the same place in the menu of a right click */
export function postponeDecisions(units: PlacedUnit[]): PostponeDecision[] {
    if (!haveNumber(units)) return [];
    return [
        ...(units.every(isPostponed) ? [] : ['postpone', 'probably_demolished'] as const),
        ...(units.some(({ postponed }) => postponed) ? ['undo_postpone'] as const : [])
    ];
}

/** What the decisions of a door are taken on: its units and its RQA points, or else the ones with the address of its units
 * elsewhere around, e.g. in the lot of another number */
export function decidedPlace(units: PlacedUnit[], rqaPoints: PlacedRqaPoint[]): DecidedPlace {
    if (rqaPoints.length || !units.length) return { units, rqaPoints };
    const addresses = units.flatMap((unit) => unit.addresses);
    const around = services.addressValidation.rqaPoints(new geoExtent(units[0].loc).padByMeters(MAX_DISTANCE_M));
    return {
        units,
        rqaPoints: around.filter(({ civic, address: { street } }) => (
            civic && street && addresses.some((address) => address.street === street && address.civics.includes(civic))
        ))
    };
}

/** Choices in the panel for a place */
export function decisionChoices({ units, rqaPoints }: DecidedPlace): DecisionChoice[] {
    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    if (!withNumber.length && !rqaPoints.length) return [];
    // Not known on a street which is not a combined one
    const isMissing = withNumber.every(({ street, sources }) => street && !sources.includes('RQA'));
    return [
        'note',
        ...(withNumber.length ? ['postpone', 'probably_demolished'] as const : []),
        ...(rqaPoints.length ? ['report'] as const : isMissing ? ['report_missing'] as const : []),
        'report_mamh'
    ];
}

/** Reports and notes saved on a place, once each */
export function savedRemarks({ units, rqaPoints }: DecidedPlace): Remark[] {
    return uniqWith([...units, ...rqaPoints].flatMap(({ remarks }) => remarks ?? []), isEqual);
}

/** Wait for the answer to a decision, with a message when it is an error
 * @returns Whether the decision is saved */
async function saveOrTell(context: iD.Context, request: Promise<void>): Promise<boolean> {
    try {
        await request;
        return true;
    } catch (error) {
        showMessage(context, t('address_validation.decisions.failed', { error: (error as Error).message }));
        return false;
    }
}

/**
 * Save a decision on a place. When it fails, nothing changes and a message tells it.
 * @param text Reason of the decision, or text of the note: without it, the saved one is kept
 * @returns Whether it is saved
 */
export function takeDecision(context: iD.Context, place: DecidedPlace, choice: DecisionChoice, text = ''): Promise<boolean> {
    const service = services.addressValidation;
    if (choice === 'probably_demolished') {
        const reason = t('address_validation.postpone.probably_demolished.title');
        return saveOrTell(context, service.decide(place, 'postpone', text ? `${reason}: ${text}` : reason));
    }
    return saveOrTell(context, service.decide(place, choice === 'report_missing' ? 'report' : choice, text || null));
}

/** Undo a decision on a place, as `takeDecision` */
export function undoDecision(context: iD.Context, place: DecidedPlace, decision: DoorDecision): Promise<boolean> {
    return saveOrTell(context, services.addressValidation.undoDecision(place, decision));
}
