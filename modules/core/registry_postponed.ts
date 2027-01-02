import { uniq } from 'es-toolkit';

import { t } from './localizer';
import type { IgnoredAddress, Postponed, RegistryUnit, RqaPoint } from './registry_types';

/** Whether the addresses of a unit or of an RQA point are postponed, and not to validate again yet */
export function isPostponed({ postponed }: Pick<RegistryUnit | RqaPoint, 'postponed'>): boolean {
    return Boolean(postponed) && !postponed!.revalidate;
}

/** Whether nothing is to do for the addresses of a unit or of an RQA point by a decision taken by hand: they are postponed or ignored */
export function isSetAside(place: Pick<RegistryUnit | RqaPoint, 'postponed' | 'remarks'>): boolean {
    return isPostponed(place) || Boolean(place.remarks?.some(({ kind }) => kind === 'ignore'));
}

/** Addresses of a unit as the API has them, with its civic number, without the ignored ones: it is then as if it never had
 * them. All of them when nothing with a number is left: the unit itself is then ignored. */
export function withoutIgnored(
    { addresses, civic }: Pick<RegistryUnit, 'addresses' | 'civic'>,
    ignored: IgnoredAddress[] = []
): Pick<RegistryUnit, 'addresses' | 'civic'> {
    const left = addresses.filter(({ text }) => !ignored.some((address) => address.text === text));
    const [first, ...others] = uniq(left.flatMap(({ civics }) => civics));
    if (left.length === addresses.length || !first) return { addresses, civic };
    return { addresses: left, civic: others.length ? null : first };
}

/** Text of a decision with its reason, e.g. `Postponed: under construction` */
export function postponedText({ reason, revalidate }: Postponed): string {
    const state = t(`address_validation.postpone.${revalidate ? 'to_validate' : 'postponed'}`);
    return reason ? `${state}: ${reason}` : state;
}
