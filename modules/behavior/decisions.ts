import { isEqual, uniqWith } from 'es-toolkit';

import { t } from '../core/localizer';
import type { DecidedPlace, PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import type { DoorDecision, Remark } from '../core/registry_types';
import { geoExtent, geoSphericalDistance } from '../geo';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { areUnitsShown, showMessage } from './address_points';
import { isAmong, MAX_DISTANCE_M } from './address_sources';
import { approximablePoint } from './approximate_points';
import { addressesOfDoor } from './door_addresses';
import { removeFromOsm } from './ignored_address';
import { isAddressDoor } from './registry_links';

/** Decisions taken by hand on the addresses of a door (fork): the API saves them with the ones of the address validation
 * page. The texts of iD have their names. */

/** Choices ignoring an address: it never existed, it no longer exists, or another reason */
const IGNORE_CHOICES = ['ignore_nonexistent', 'ignore_gone', 'ignore_other'] as const;

/** Choices in the panel. `report_missing`: report to the RQA of an address it does not have. `approximate` is not a decision
 * of the API: it is saved with the points (see `setMaxError`). */
export type DecisionChoice =
    | 'note' | 'approximate' | 'postpone' | 'probably_demolished' | 'report' | 'report_missing' | 'report_mamh' | 'no_postal_code'
    | typeof IGNORE_CHOICES[number];

/** Whether a choice ignores the address */
export const isIgnoreChoice = (choice: string): boolean => (IGNORE_CHOICES as readonly string[]).includes(choice);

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

/** What the decisions of an OSM door are taken on: see `decidedPlace`, or else, without anything at this door, the RQA
 * points with its address around, e.g. a station far from the point of the RQA. Without unit, the point of this OSM
 * address can be approximate. */
export function decidedPlaceOfDoor(context: iD.Context, node: OsmEntity): DecidedPlace {
    const { units, rqaPoints } = addressesOfDoor(context, node);
    if (units.length || !areUnitsShown(context) || !isAddressDoor(context, node)) return decidedPlace(units, rqaPoints);
    if (rqaPoints.length) return { units, rqaPoints, door: node };
    const around = services.addressValidation.rqaPoints(new geoExtent(node.loc).padByMeters(MAX_DISTANCE_M));
    return {
        units,
        rqaPoints: around.filter(({ loc, address }) => (
            isAmong(node.tags, [address]) && geoSphericalDistance(loc, node.loc) <= MAX_DISTANCE_M
        )),
        door: node
    };
}

/** Choices in the panel for a place */
export function decisionChoices(place: DecidedPlace): DecisionChoice[] {
    const { units, rqaPoints } = place;
    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    if (!withNumber.length && !rqaPoints.length) return [];
    // Not known on a street which is not a combined one
    const isMissing = withNumber.every(({ street, sources }) => street && !sources.includes('RQA'));
    return [
        'note',
        ...(approximablePoint(place) ? ['approximate'] as const : []),
        'postpone',
        ...(withNumber.length ? ['probably_demolished'] as const : []),
        ...(rqaPoints.length ? ['report'] as const : isMissing ? ['report_missing'] as const : []),
        'report_mamh',
        ...(rqaPoints.length ? ['no_postal_code'] as const : []),
        ...IGNORE_CHOICES
    ];
}

/** Reports, notes and ignored addresses saved on a place, once each */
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
 * Save a decision on a place. When it fails, nothing changes and a message tells it. An ignored address is then removed
 * from OSM.
 * @param text Reason of the decision, or text of the note: without it, the saved one is kept
 * @returns Whether it is saved
 */
export async function takeDecision(context: iD.Context, place: DecidedPlace, choice: Exclude<DecisionChoice, 'approximate'>, text = ''): Promise<boolean> {
    const service = services.addressValidation;
    if (choice === 'probably_demolished') {
        const reason = t('address_validation.postpone.probably_demolished.title');
        return saveOrTell(context, service.decide(place, 'postpone', text ? `${reason}: ${text}` : reason));
    }
    if (isIgnoreChoice(choice)) {
        const isSaved = await saveOrTell(context, service.decide(place, 'ignore', text || null));
        if (isSaved) removeFromOsm(context, place);
        return isSaved;
    }
    const decision = choice === 'report_missing' ? 'report' : choice as DoorDecision;
    return saveOrTell(context, service.decide(place, decision, text || null));
}

/** Undo a decision on a place, as `takeDecision` */
export function undoDecision(context: iD.Context, place: DecidedPlace, decision: DoorDecision): Promise<boolean> {
    return saveOrTell(context, services.addressValidation.undoDecision(place, decision));
}
