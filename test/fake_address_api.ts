import { createAddressApi, setAddressApiUrl, type ApiSocket } from '../modules/core/address_api';
import { createAddressValidation } from '../modules/services/address_validation';

/**
 * Socket of an address API without server: `accept`, `refuse` and `lose` play the events of the connection, `answer`
 * gives the acknowledgements.
 */
export class FakeSocket implements ApiSocket {
    connected = false;
    /** Connection dead without being known yet: as Socket.IO does, the requests are kept for the next one */
    isStale = false;
    sendBuffer: unknown[] = [];
    /** Requests received, in their order */
    requests: { event: string; arg: unknown }[] = [];
    /** Acknowledgement of a request: a promise not resolved is a request without answer yet */
    answer: (event: string, arg: unknown) => unknown = () => ({ status: 'ok', result: null });
    private handlers = new Map<string, Set<(...args: unknown[]) => void>>();

    on(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.set(event, (this.handlers.get(event) ?? new Set()).add(handler));
    }

    off(event: string, handler: (...args: unknown[]) => void) {
        this.handlers.get(event)?.delete(handler);
    }

    emitWithAck(event: string, arg: unknown) {
        if (this.isStale) {
            this.sendBuffer.push({ event, arg });
            return new Promise(() => {});
        }
        this.requests.push({ event, arg });
        return Promise.resolve(this.answer(event, arg));
    }

    disconnect() {
        if (this.connected) this.lose();
    }

    /** The server accepts the connection */
    accept() {
        this.connected = true;
        this.isStale = false;
        this.requests.push(...this.sendBuffer as typeof this.requests);
        this.sendBuffer = [];
        this.fire('connect');
    }

    /** The server cannot be reached */
    refuse() {
        this.fire('connect_error');
    }

    /** The connection is lost */
    lose() {
        this.connected = false;
        this.fire('disconnect');
    }

    private fire(event: string) {
        for (const handler of [...(this.handlers.get(event) ?? [])]) handler();
    }
}

/** `connect` of `createAddressApi` keeping its calls and the sockets it gives */
export function fakeConnect() {
    const calls: { url: string; options: { transports: string[] }; socket: FakeSocket }[] = [];
    const connect = (url: string, options: { transports: string[] }) => {
        const socket = new FakeSocket();
        calls.push({ url, options, socket });
        return socket;
    };
    return { calls, connect };
}

/**
 * Service of the address validation connected to a fake API, whose address is then in the preferences: to remove after
 * the test.
 */
export function connectedAddressValidation() {
    setAddressApiUrl('localhost:3001');
    const { calls, connect } = fakeConnect();
    const service = createAddressValidation(createAddressApi(connect));
    service.init();
    const { socket } = calls[0];
    socket.accept();
    return { service, socket };
}
