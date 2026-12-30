import { t } from '../core/localizer';
import type { PlacedUnit } from '../core/registry_lots';
import { isPostponed } from '../core/registry_postponed';
import { services } from '../services';
import { showMessage } from './address_points';

/** Decisions on the addresses of units to validate again later (fork), the key of their texts */
export type PostponeDecision = 'postpone' | 'probably_demolished' | 'undo_postpone';

/** Decisions that can be taken on units at the same place: none without civic number, which the API needs */
export function postponeDecisions(units: PlacedUnit[]): PostponeDecision[] {
    if (!units.some(({ addresses }) => addresses.some(({ civics }) => civics.length))) return [];
    return [
        ...(units.every(isPostponed) ? [] : ['postpone', 'probably_demolished'] as const),
        ...(units.some(({ postponed }) => postponed) ? ['undo_postpone'] as const : [])
    ];
}

/** Save a decision on units. When it fails, nothing changes and a message tells it. */
export async function decidePostpone(context: iD.Context, units: PlacedUnit[], decision: PostponeDecision): Promise<void> {
    const service = services.addressValidation;
    const ids = units.map(({ id }) => id);
    try {
        if (decision === 'undo_postpone') await service.undoPostpone(ids);
        else await service.postpone(ids, decision === 'postpone' ? null : t('address_validation.postpone.probably_demolished.title'));
    } catch (error) {
        showMessage(context, t('address_validation.postpone.failed', { error: (error as Error).message }));
    }
}
