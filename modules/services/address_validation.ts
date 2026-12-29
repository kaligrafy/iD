import {
    createAddressApi,
    type AddressApi,
    type AddressApiStatus
} from '../core/address_api';

export interface AddressValidation {
    init(): void;
    status(): AddressApiStatus;
    /** Whether the stored address of the API is used only once the page is loaded again */
    needsReload(): boolean;
    /** Call the handler each time something above changes */
    onChange(handler: () => void): void;
}

/**
 * Validation of the addresses with the address API of this computer.
 * @param api Connection to the address API
 */
export function createAddressValidation(api: AddressApi): AddressValidation {
    const _handlers: (() => void)[] = [];

    function changed() {
        for (const handler of _handlers) handler();
    }

    return {
        init() {
            api.onStatus(changed);
            api.init();
        },

        status: () => api.status(),
        needsReload: () => api.needsReload(),

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}

export default createAddressValidation(createAddressApi());
