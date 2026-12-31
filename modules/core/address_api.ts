import { io } from 'socket.io-client';

import { t } from './localizer';
import { prefs } from './preferences';

/** Preference with the address of the address API of address_integrator (`yarn start:api`), none by default */
const ADDRESS_API_URL_PREF = 'address-validation.api-url';

/** Names of this computer: the API, without authentication, listens on its loopback address only */
const LOCAL_HOSTNAMES = ['localhost', '127.0.0.1', '[::1]'];

/**
 * Address of an address API running on this computer.
 * @param value Address typed by the user, with or without its scheme, e.g. `localhost:3001`
 * @returns Its origin, e.g. `http://localhost:3001`, or null when it is not one of this computer
 */
export function parseLocalApiUrl(value: string): string | null {
    const address = value.trim();
    let url: URL;
    try {
        url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `http://${address}`);
    } catch {
        return null;
    }
    const isLocalOrigin = url.protocol === 'http:'
        && LOCAL_HOSTNAMES.includes(url.hostname)
        // Without credentials, path, query nor hash
        && url.href === `${url.origin}/`;
    return isLocalOrigin ? url.origin : null;
}

/** @returns The origin of the stored address of the API, null without one or when it is not one of this computer */
export function getAddressApiUrl(): string | null {
    return parseLocalApiUrl(prefs(ADDRESS_API_URL_PREF) ?? '');
}

/**
 * Store the address of the API, or remove it when empty.
 * @param value Address typed by the user
 * @returns false when it is not one of this computer, the stored one being kept
 */
export function setAddressApiUrl(value: string): boolean {
    if (!value.trim()) return prefs(ADDRESS_API_URL_PREF, null);
    const url = parseLocalApiUrl(value);
    return url !== null && prefs(ADDRESS_API_URL_PREF, url);
}

/** Call the handler each time the stored address of the API changes */
export function onAddressApiUrlChange(handler: () => void) {
    prefs.onChange(ADDRESS_API_URL_PREF, handler);
}

/**
 * Connection to the API: `off` without address, `unreachable` while the API does not answer, Socket.IO trying again
 * until it does
 */
export type AddressApiStatus = 'off' | 'connecting' | 'connected' | 'unreachable';

/** What is used of the socket of `socket.io-client` */
export interface ApiSocket {
    connected: boolean;
    on(event: string, handler: (...args: unknown[]) => void): unknown;
    off(event: string, handler: (...args: unknown[]) => void): unknown;
    /** Acknowledged by the server with an `Acknowledgement` */
    emitWithAck(event: string, arg: unknown): Promise<unknown>;
    /** Events kept by Socket.IO for the next connection */
    sendBuffer: unknown[];
    disconnect(): unknown;
}

/** Answer of the API to every event (`Status` in rust/backend/src/api/mod.rs of address_integrator) */
type Acknowledgement<T> = { status: 'ok'; result: T } | { status: 'error'; error: string };

export interface AddressApi {
    /** Connect to the stored address, and again when it changes before any connection. Once connected, the address is
     * kept until the page is loaded again: the data loaded, moves to save included, are those of this API. */
    init(): void;
    /** Address in use, null without */
    url(): string | null;
    /** Whether the stored address changed since the connection */
    needsReload(): boolean;
    status(): AddressApiStatus;
    /** Call the handler each time the status changes */
    onStatus(handler: () => void): void;
    /**
     * Send an event and wait for its result. Without connection, nothing is sent, neither now nor once connected
     * again: the user is told that it failed.
     * @param event Event name, e.g. `propertyRegistry.tile`
     * @param arg Its argument
     * @returns The result; rejects with the error message of the API, or with `AddressApiUnreachable` when it is not
     * connected, or no longer before its answer
     */
    request<T>(event: string, arg: unknown): Promise<T>;
}

/** The API is not connected, or no longer: the answer to a request cannot come */
export class AddressApiUnreachable extends Error {
    constructor() {
        super(t('address_validation.unreachable'));
    }
}

/**
 * Connection to the address API of this computer, whose address is a preference.
 * @param connect Opens a socket, `io` of `socket.io-client` unless in a test
 */
export function createAddressApi(
    connect: (url: string, options: { transports: string[] }) => ApiSocket = io
): AddressApi {
    let _url: string | null = null;
    let _socket: ApiSocket | null = null;
    let _status: AddressApiStatus = 'off';
    let _wasConnected = false;
    const _statusHandlers: (() => void)[] = [];
    /** Reject each of the requests without answer yet */
    const _rejectPending = new Set<() => void>();

    function setStatus(status: AddressApiStatus) {
        if (status === _status) return;
        _status = status;
        for (const handler of _statusHandlers) handler();
    }

    function rejectPending() {
        for (const reject of _rejectPending) reject();
        _rejectPending.clear();
    }

    function onConnect() {
        _wasConnected = true;
        setStatus('connected');
    }

    function onLost() {
        // Socket.IO keeps an event sent on a dead connection: sent later, it would be saved after being told as failed
        if (_socket) _socket.sendBuffer.length = 0;
        rejectPending();
        setStatus('unreachable');
    }

    function connectToStoredUrl() {
        const url = getAddressApiUrl();
        if (url === _url || _wasConnected) return;
        _url = url;

        if (_socket) {
            _socket.off('connect', onConnect);
            _socket.off('disconnect', onLost);
            _socket.off('connect_error', onLost);
            _socket.disconnect();
            _socket = null;
        }
        if (url) {
            // Not the HTTP polling, whose answers the browser refuses to a page of another origin
            _socket = connect(url, { transports: ['websocket'] });
            _socket.on('connect', onConnect);
            _socket.on('disconnect', onLost);
            _socket.on('connect_error', onLost);
        }
        setStatus(url ? 'connecting' : 'off');
    }

    return {
        init() {
            onAddressApiUrlChange(connectToStoredUrl);
            connectToStoredUrl();
        },

        url: () => _url,
        needsReload: () => _wasConnected && getAddressApiUrl() !== _url,
        status: () => _status,

        onStatus(handler) {
            _statusHandlers.push(handler);
        },

        async request<T>(event: string, arg: unknown): Promise<T> {
            const socket = _socket;
            if (!socket?.connected) throw new AddressApiUnreachable();
            let reject = () => {};
            const lost = new Promise<never>((_, rejectLost) => {
                reject = () => rejectLost(new AddressApiUnreachable());
            });
            _rejectPending.add(reject);
            try {
                const answer = await Promise.race([
                    socket.emitWithAck(event, arg) as Promise<Acknowledgement<T>>,
                    lost
                ]);
                if (answer.status === 'error') throw new Error(answer.error);
                return answer.result;
            } finally {
                _rejectPending.delete(reject);
            }
        }
    };
}
