import type { AddressApi } from './address_api';
import { t } from './localizer';
import type { AddressToProcess, Sector } from './registry_types';

/** Time to wait for the list, in milliseconds. Chosen by us, about three times the one of the largest sectors: an API older
 * than this module never answers a request it does not know. */
const TIMEOUT_MS = 300_000;

export interface RegistryToProcess {
    /** Addresses of this sector left to process when the list was made, from south to north: the list saved by the API, then
     * the one it makes. null until one is received. */
    list(sector: Sector): AddressToProcess[] | null;
    /** Why the last list asked for was not received, null when it was, or while it is asked for */
    error(): Error | null;
    /** Whether the list of this sector is the last one asked for, received or not */
    isAsked(sector: Sector): boolean;
    /** Whether the API is making the list of this sector */
    isLoading(sector: Sector): boolean;
    /** Resolved once the list saved by the API is received, or known not to be, for the last sector loaded. Never rejects. */
    whenSaved(): Promise<void>;
    /** Load the list of a sector, which replaces the one of another sector at once. Never rejects. */
    load(sector: Sector): Promise<void>;
    /** Call the handler each time a list is received, or known not to be */
    onChange(handler: () => void): void;
}

/**
 * Addresses of a sector of the property registry to validate or missing in OSM. The API takes from seconds to more than a
 * minute to find them: they are only loaded when they are asked for, and the last ones it found are used meanwhile.
 * @param api Connection to the address API
 */
export function createRegistryToProcess(api: AddressApi): RegistryToProcess {
    let _sector: Sector | null = null;
    let _list: AddressToProcess[] | null = null;
    let _error: Error | null = null;
    let _isLoading = false;
    let _saved = Promise.resolve();
    const _handlers: (() => void)[] = [];

    function tellChange() {
        for (const handler of _handlers) handler();
    }

    /** Use the last list made by the API until the new one is received. Without it, or with an API which does not save it,
     * the new one is waited for. */
    async function loadSaved(sector: Sector) {
        const { municipalityCode, name } = sector;
        const list = await api.request<AddressToProcess[] | null>(
            'propertyRegistry.savedAddressesToProcess',
            { municipalityCode, name }
        ).catch(() => null);
        if (sector !== _sector || _list || !list) return;
        _list = list;
        tellChange();
    }

    return {
        list: (sector) => (sector === _sector ? _list : null),

        error: () => _error,

        isAsked: (sector) => sector === _sector,

        isLoading: (sector) => sector === _sector && _isLoading,

        whenSaved: () => _saved,

        async load(sector) {
            if (sector !== _sector) _list = null;
            _sector = sector;
            _error = null;
            _isLoading = true;
            if (!_list) _saved = loadSaved(sector);
            const { municipalityCode, name } = sector;
            let timer: number | undefined;
            const timeout = new Promise<never>((_, reject) => {
                timer = window.setTimeout(() => reject(new Error(t('address_validation.details.no_answer'))), TIMEOUT_MS);
            });
            try {
                const list = await Promise.race([
                    api.request<AddressToProcess[] | null>('propertyRegistry.addressesToProcess', { municipalityCode, name }),
                    timeout
                ]);
                if (sector === _sector) _list = list ?? [];
            } catch (error) {
                if (sector === _sector) _error = error as Error;
            } finally {
                window.clearTimeout(timer);
                if (sector === _sector) _isLoading = false;
            }
            if (sector === _sector) tellChange();
        },

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}
