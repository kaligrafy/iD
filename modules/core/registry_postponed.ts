import { t } from './localizer';
import type { Postponed, RegistryUnit, RqaPoint } from './registry_types';

/** Whether the addresses of a unit or of an RQA point are postponed, and not to validate again yet */
export function isPostponed({ postponed }: Pick<RegistryUnit | RqaPoint, 'postponed'>): boolean {
    return Boolean(postponed) && !postponed!.revalidate;
}

/** Whether nothing is to do for the addresses of a unit or of an RQA point by a decision taken by hand: they are postponed or ignored */
export function isSetAside(place: Pick<RegistryUnit | RqaPoint, 'postponed' | 'remarks'>): boolean {
    return isPostponed(place) || Boolean(place.remarks?.some(({ kind }) => kind === 'ignore'));
}

/** Text of a decision with its reason, e.g. `Postponed: under construction` */
export function postponedText({ reason, revalidate }: Postponed): string {
    const state = t(`address_validation.postpone.${revalidate ? 'to_validate' : 'postponed'}`);
    return reason ? `${state}: ${reason}` : state;
}
