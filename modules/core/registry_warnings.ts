import type { AddressApi } from './address_api';
import type { Sector, Warning } from './registry_types';

export interface RegistryWarnings {
    /** Warnings of the sector not checked by hand, from south to north. null until they are received, and when the API
     * refused or did not answer. Those settled by a move are still there. */
    list(): Warning[] | null;
    /** Why the last list asked for was not received, null when it was, or while it is asked for */
    error(): Error | null;
    /** Load the warnings of a sector, instead of the ones of the last one. Without effect while they are asked for.
     * Never rejects. */
    load(sector: Sector): Promise<void>;
    /** Mark a warning as checked, its address being right where it is. Rejects, the warning staying in the list, when the
     * API refuses or does not answer. */
    check(warning: Warning): Promise<void>;
    /** Go to the next one of these warnings, from south to north, then from the south again. null without any. */
    next(warnings: Warning[]): Warning | null;
    /** Call the handler each time the list changes */
    onChange(handler: () => void): void;
}

/**
 * Addresses to check by hand in the active sector of the property registry.
 * @param api Connection to the address API
 */
export function createRegistryWarnings(api: AddressApi): RegistryWarnings {
    let _all: Warning[] | null = null;
    let _error: Error | null = null;
    const _checked = new Set<Warning>();
    /** Index in `_all` of the last warning given, -1 before the first one */
    let _last = -1;
    /** Sector whose warnings are asked for, null without request in progress */
    let _loading: Sector | null = null;
    const _handlers: (() => void)[] = [];

    function tellChange() {
        for (const handler of _handlers) handler();
    }

    return {
        list: () => _all && _all.filter((warning) => !_checked.has(warning)),

        error: () => _error,

        async load(sector) {
            if (_loading === sector) return;
            _loading = sector;
            _all = null;
            _error = null;
            _checked.clear();
            _last = -1;
            const { municipalityCode, name } = sector;
            let warnings: Warning[] | null = null;
            let error: Error | null = null;
            try {
                warnings = await api.request<Warning[] | null>('propertyRegistry.warnings', { municipalityCode, name });
            } catch (reason) {
                error = reason as Error;
            }
            if (_loading !== sector) return;
            _loading = null;
            _all = warnings;
            _error = error;
            tellChange();
        },

        async check(warning) {
            const { kind, source, ids } = warning;
            await api.request('propertyRegistry.checkWarning', { kind, source, ids, checked: true });
            _checked.add(warning);
            tellChange();
        },

        next(warnings) {
            const indexOf = (warning: Warning) => _all!.indexOf(warning);
            const next = warnings.find((warning) => indexOf(warning) > _last) ?? warnings[0] ?? null;
            if (next) _last = indexOf(next);
            return next;
        },

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}
