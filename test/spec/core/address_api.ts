import {
    AddressApiUnreachable,
    createAddressApi,
    getAddressApiUrl,
    parseLocalApiUrl,
    setAddressApiUrl
} from '../../../modules/core/address_api';
import { prefs } from '../../../modules/core/preferences';
import { fakeConnect } from '../../fake_address_api';

describe('core/address_api', () => {
    /** Where the address is stored */
    const URL_PREF = 'address-validation.api-url';

    beforeEach(() => { prefs(URL_PREF, null); });
    afterEach(() => { prefs(URL_PREF, null); });

    describe('parseLocalApiUrl', () => {
        it.each([
            ['http://127.0.0.1:3001', 'http://127.0.0.1:3001'],
            ['http://localhost:3001/', 'http://localhost:3001'],
            ['http://[::1]:3001', 'http://[::1]:3001'],
            ['localhost:3001', 'http://localhost:3001'],
            [' 127.0.0.1:3001 ', 'http://127.0.0.1:3001'],
            ['http://127.0.0.1@evil.example', null],
            ['http://localhost.evil.example', null],
            ['http://192.168.1.10:3001', null],
            ['http://127.0.0.1:3001/api', null],
            ['ftp://127.0.0.1', null],
            ['http://', null],
            ['', null]
        ])('"%s" is %s', (value, expected) => {
            expect(parseLocalApiUrl(value)).toBe(expected);
        });
    });

    describe('setAddressApiUrl', () => {
        it('stores a local address', () => {
            expect(setAddressApiUrl('localhost:3001')).toBe(true);
            expect(getAddressApiUrl()).toBe('http://localhost:3001');
        });

        it('refuses another address and keeps the stored one', () => {
            setAddressApiUrl('localhost:3001');
            expect(setAddressApiUrl('https://evil.example')).toBe(false);
            expect(getAddressApiUrl()).toBe('http://localhost:3001');
        });

        it('removes the address when empty', () => {
            setAddressApiUrl('localhost:3001');
            expect(setAddressApiUrl(' ')).toBe(true);
            expect(prefs(URL_PREF)).toBeNull();
        });
    });

    describe('createAddressApi', () => {
        /** API connected to `localhost:3001`, with its socket */
        function connectedApi() {
            setAddressApiUrl('localhost:3001');
            const { calls, connect } = fakeConnect();
            const api = createAddressApi(connect);
            api.init();
            const { socket } = calls[0];
            socket.accept();
            return { api, calls, socket };
        }

        it('does not connect without address', () => {
            const { calls, connect } = fakeConnect();
            const api = createAddressApi(connect);
            api.init();
            expect(calls).toHaveLength(0);
            expect(api.status()).toBe('off');
        });

        it('connects to the stored address, by WebSocket only', () => {
            setAddressApiUrl('localhost:3001');
            const { calls, connect } = fakeConnect();
            createAddressApi(connect).init();
            expect(calls.map(({ url, options }) => ({ url, options }))).toEqual([
                { url: 'http://localhost:3001', options: { transports: ['websocket'] } }
            ]);
        });

        it('does not use a stored address which is not local', () => {
            prefs(URL_PREF, 'https://evil.example');
            const { calls, connect } = fakeConnect();
            createAddressApi(connect).init();
            expect(calls).toHaveLength(0);
        });

        it('tells the status of the connection', () => {
            setAddressApiUrl('localhost:3001');
            const { calls, connect } = fakeConnect();
            const api = createAddressApi(connect);
            api.init();
            const statuses = [api.status()];
            api.onStatus(() => statuses.push(api.status()));
            calls[0].socket.refuse();
            calls[0].socket.accept();
            calls[0].socket.lose();
            expect(statuses).toEqual(['connecting', 'unreachable', 'connected', 'unreachable']);
        });

        it('connects again when the address changes before any connection', () => {
            setAddressApiUrl('localhost:3010');
            const { calls, connect } = fakeConnect();
            const api = createAddressApi(connect);
            api.init();
            calls[0].socket.refuse();
            setAddressApiUrl('localhost:3001');
            expect(calls.map(({ url }) => url)).toEqual(['http://localhost:3010', 'http://localhost:3001']);
            expect(api.status()).toBe('connecting');
            expect(api.needsReload()).toBe(false);
            setAddressApiUrl('');
            expect(calls).toHaveLength(2);
            expect(api.status()).toBe('off');
        });

        it.each([
            { description: 'changes', url: 'localhost:3002' },
            { description: 'is removed', url: '' }
        ])('keeps its connection until the page is loaded again when the address $description', ({ url }) => {
            const { api, calls, socket } = connectedApi();
            socket.lose();
            setAddressApiUrl(url);
            socket.accept();
            expect(calls).toHaveLength(1);
            expect(api.status()).toBe('connected');
            expect(api.needsReload()).toBe(true);
            setAddressApiUrl('localhost:3001');
            expect(api.needsReload()).toBe(false);
        });

        it('gives the result of a request', async () => {
            const { api, socket } = connectedApi();
            socket.answer = () => ({ status: 'ok', result: { count: 2 } });
            await expect(api.request('addresses.matched', { zoom: 16 })).resolves.toEqual({ count: 2 });
            expect(socket.requests).toEqual([{ event: 'addresses.matched', arg: { zoom: 16 } }]);
        });

        it('rejects with the error of the server', async () => {
            const { api, socket } = connectedApi();
            socket.answer = () => ({ status: 'error', error: 'No such address' });
            await expect(api.request('addresses.decide', {})).rejects.toThrow('No such address');
        });

        it('sends nothing without connection, even once connected again', async () => {
            const { api, socket } = connectedApi();
            socket.lose();
            await expect(api.request('addresses.decide', {})).rejects.toThrow(AddressApiUnreachable);
            socket.accept();
            expect(socket.requests).toEqual([]);
        });

        it('does not send once connected again a request which failed', async () => {
            const { api, socket } = connectedApi();
            socket.isStale = true;
            const request = api.request('addresses.decide', {});
            socket.lose();
            await expect(request).rejects.toThrow(AddressApiUnreachable);
            socket.accept();
            expect(socket.requests).toEqual([]);
        });

        it('rejects a request without answer when the connection is lost', async () => {
            const { api, socket } = connectedApi();
            socket.answer = () => new Promise(() => {});
            const request = api.request('addresses.decide', {});
            socket.lose();
            await expect(request).rejects.toThrow(AddressApiUnreachable);
        });
    });
});
