import { t } from './localizer';
import type { Postponed, RegistryUnit } from './registry_types';

/** Whether the addresses of a unit are postponed, the property registry not having changed the unit since */
export function isPostponed({ postponed }: Pick<RegistryUnit, 'postponed'>): boolean {
    return Boolean(postponed) && !postponed!.revalidate;
}

/** Text of a decision with its reason, e.g. `Postponed: under construction` */
export function postponedText({ reason, revalidate }: Postponed): string {
    const state = t(`address_validation.postpone.${revalidate ? 'to_validate' : 'postponed'}`);
    return reason ? `${state}: ${reason}` : state;
}
