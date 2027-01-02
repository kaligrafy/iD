import { isEqual, uniq, uniqWith } from 'es-toolkit';

import { t } from '../core/localizer';
import type { DecidedPlace, PlacedRqaPoint, PlacedUnit } from '../core/registry_lots';
import type { DoorDecision, IgnoredAddress, Remark } from '../core/registry_types';
import { geoExtent, geoSphericalDistance } from '../geo';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { areUnitsShown, showMessage } from './address_points';
import { hasOneOf, MAX_DISTANCE_M } from './address_sources';
import { approximablePoint } from './approximate_points';
import { addressesOfDoor } from './door_addresses';
import { isAddressDoor } from './registry_links';
import { removeFromOsm } from './removed_address';

/** Decisions taken by hand on the addresses of a door (fork): the API saves them with the ones of the address validation
 * page. The texts of iD have their names. */

/** Choices ignoring an address for a known reason, which is their text at first: it never existed, it no longer exists, or it
 * has neither a door nor a precise place */
export const IGNORE_REASONS = ['ignore_nonexistent', 'ignore_gone', 'ignore_no_place'] as const;

/**
 * Texts that iD writes itself in the decisions. They are always in French, whatever the language of iD, so they are neither in the
 * locale files nor given to `t`: the decisions are sent to the MRNF, the MTMD and the MAMH, which require French. The apostrophes
 * are the ones of the reasons suggested by the address validation page.
 */
export const SAVED_TEXTS = {
    ignore_nonexistent: 'N\'existe pas',
    ignore_gone: 'N\'existe plus',
    ignore_no_place: 'Pas de porte ni de lieu précis',
    probably_demolished: 'Bâtiment probablement démoli'
} as const;

/** Choices ignoring an address, for a known reason or another one */
const IGNORE_CHOICES = [...IGNORE_REASONS, 'ignore_other'] as const;

/** Choices in the panel. `report_missing`: report to the RQA of an address it does not have. `approximate` is not a decision
 * of the API: it is saved with the points (see `setMaxError`). */
export type DecisionChoice =
    | 'note' | 'approximate' | 'postpone' | 'probably_demolished' | 'report' | 'report_missing' | 'report_mamh' | 'no_postal_code' | 'confirm_osm_place'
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
 * points with one of its addresses around, e.g. a station far from the point of the RQA. Without unit, the point of this OSM
 * address can be approximate. */
export function decidedPlaceOfDoor(context: iD.Context, node: OsmEntity): DecidedPlace {
    const { units, rqaPoints } = addressesOfDoor(context, node);
    if (units.length || !areUnitsShown(context) || !isAddressDoor(context, node)) return decidedPlace(units, rqaPoints);
    if (rqaPoints.length) return { units, rqaPoints, door: node };
    const around = services.addressValidation.rqaPoints(new geoExtent(node.loc).padByMeters(MAX_DISTANCE_M));
    return {
        units,
        rqaPoints: around.filter(({ loc, address }) => (
            hasOneOf(node.tags, [address]) && geoSphericalDistance(loc, node.loc) <= MAX_DISTANCE_M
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
        'confirm_osm_place',
        ...IGNORE_CHOICES
    ];
}

/** Addresses among which the one to ignore is to choose, by their text: the ones with a number of units having several ones,
 * none otherwise, or with an API older than this choice */
export function ignorableAddresses({ units }: DecidedPlace): string[] {
    if (units.some(({ ignoredAddresses }) => !ignoredAddresses)) return [];
    const withNumber = units.flatMap(({ addresses }) => addresses).filter(({ civics }) => civics.length);
    const texts = uniq(withNumber.map(({ text }) => text));
    return texts.length > 1 ? texts : [];
}

/** Addresses ignored on units which have others, once each */
export function ignoredAmongOthers({ units }: DecidedPlace): IgnoredAddress[] {
    const withOthers = units.filter(({ remarks }) => !remarks?.some(({ kind }) => kind === 'ignore'));
    return uniqWith(withOthers.flatMap(({ ignoredAddresses }) => ignoredAddresses ?? []), isEqual);
}

/** Reports, notes and ignored addresses saved on a place, once each, without the addresses ignored on units which have
 * others: see `ignoredAmongOthers` */
export function savedRemarks(place: DecidedPlace): Remark[] {
    const ignored = ignoredAmongOthers(place).map(({ text }) => text);
    const rqaPoints = place.rqaPoints.filter(({ address }) => !ignored.includes(address.text));
    return uniqWith([...place.units, ...rqaPoints].flatMap(({ remarks }) => remarks ?? []), isEqual);
}

/** Whether the OSM nodes of the addresses of a place are at the right place, decided by hand */
export const isOsmPlaceConfirmed = (place: DecidedPlace): boolean => (
    savedRemarks(place).some(({ kind }) => kind === 'confirm_osm_place')
);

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

/** Part of a place with an address, the units having no other one */
function partWith({ units, rqaPoints }: DecidedPlace, address: string): DecidedPlace {
    return {
        units: units
            .map((unit) => ({ ...unit, addresses: unit.addresses.filter(({ text }) => text === address) }))
            .filter(({ addresses }) => addresses.length),
        rqaPoints: rqaPoints.filter((point) => point.address.text === address)
    };
}

/**
 * Save a decision on a place. When it fails, nothing changes and a message tells it. An ignored or postponed address is
 * then removed from OSM.
 * @param text Reason of the decision, or text of the note, in French (see `SAVED_TEXTS`): without it, the saved one is kept
 * @param address Text of the only address to ignore, among `ignorableAddresses`: all of them without it
 * @returns Whether it is saved
 */
export async function takeDecision(
    context: iD.Context,
    place: DecidedPlace,
    choice: Exclude<DecisionChoice, 'approximate'>,
    text = '',
    address?: string
): Promise<boolean> {
    const service = services.addressValidation;
    const isDemolished = choice === 'probably_demolished';
    const decision = isIgnoreChoice(choice) ? 'ignore'
        : isDemolished ? 'postpone'
        : choice === 'report_missing' ? 'report'
        : choice as DoorDecision;
    const reason = isDemolished ? [SAVED_TEXTS.probably_demolished, text].filter(Boolean).join(': ') : text;
    const decided = address === undefined ? place : partWith(place, address);
    const isSaved = await saveOrTell(context, service.decide(decided, decision, reason || null, address));
    if (isSaved && (decision === 'ignore' || decision === 'postpone')) removeFromOsm(context, decided);
    return isSaved;
}

/** Undo a decision on a place, as `takeDecision`
 * @param address Text of the only address no longer ignored, among `ignoredAmongOthers` */
export function undoDecision(context: iD.Context, place: DecidedPlace, decision: DoorDecision, address?: string): Promise<boolean> {
    const decided = address === undefined ? place : {
        units: place.units.filter(({ ignoredAddresses }) => ignoredAddresses?.some(({ text }) => text === address)),
        rqaPoints: partWith(place, address).rqaPoints
    };
    return saveOrTell(context, services.addressValidation.undoDecision(decided, decision, address));
}
