import { createAddressApi, setAddressApiUrl } from '../../../modules/core/address_api';
import { createRegistryWarnings, type RegistryWarnings } from '../../../modules/core/registry_warnings';
import { fakeConnect, fakeSector, fakeWarning, type FakeSocket } from '../../fake_address_api';

describe('core/registry_warnings', () => {
    const SECTOR = fakeSector();
    const [A, B, C] = ['a', 'b', 'c'].map((id) => fakeWarning({ ids: [id] }));
    let socket: FakeSocket;
    let warnings: RegistryWarnings;
    const onChange = vi.fn();

    beforeEach(() => {
        setAddressApiUrl('localhost:3001');
        const { calls, connect } = fakeConnect();
        const api = createAddressApi(connect);
        api.init();
        ({ socket } = calls[0]);
        socket.accept();
        socket.answer = () => ({ status: 'ok', result: [A, B, C] });
        onChange.mockClear();
        warnings = createRegistryWarnings(api);
        warnings.onChange(onChange);
    });

    afterEach(() => { setAddressApiUrl(''); });

    it('has the warnings of the sector once they are received', async () => {
        const loading = warnings.load(SECTOR);
        expect(warnings.list()).toBeNull();
        await loading;
        expect(warnings.list()).toEqual([A, B, C]);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(socket.requests).toEqual([
            { event: 'propertyRegistry.warnings', arg: { municipalityCode: 65005, name: 'Secteur A' } }
        ]);
    });

    it('asks once at a time for a sector', async () => {
        await Promise.all([warnings.load(SECTOR), warnings.load(SECTOR)]);
        expect(socket.requests).toHaveLength(1);
        expect(warnings.list()).toEqual([A, B, C]);
    });

    it('has none when the API refuses, until they are loaded again', async () => {
        const { answer } = socket;
        socket.answer = () => ({ status: 'error', error: 'down' });
        await warnings.load(SECTOR);
        expect(warnings.list()).toBeNull();
        expect(warnings.error()?.message).toBe('down');
        socket.answer = answer;
        const loading = warnings.load(SECTOR);
        expect(warnings.error()).toBeNull();
        await loading;
        expect(warnings.list()).toEqual([A, B, C]);
        expect(warnings.error()).toBeNull();
    });

    it('leaves the warnings of the former sector, even received last', async () => {
        const former = Promise.withResolvers();
        socket.answer = () => former.promise;
        const loadingFormer = warnings.load(SECTOR);
        socket.answer = () => ({ status: 'ok', result: [B] });
        await warnings.load(fakeSector({ name: 'Secteur B' }));
        former.resolve({ status: 'ok', result: [A] });
        await loadingFormer;
        expect(warnings.list()).toEqual([B]);
    });

    it('goes from the first to the last one, then to the first again', async () => {
        await warnings.load(SECTOR);
        expect([1, 2, 3, 4].map(() => warnings.next([A, B, C]))).toEqual([A, B, C, A]);
        // B is settled meanwhile
        expect(warnings.next([A, C])).toEqual(C);
        expect(warnings.next([])).toBeNull();
    });

    it('no longer has a checked warning', async () => {
        await warnings.load(SECTOR);
        warnings.next([A, B, C]);
        socket.requests = [];
        onChange.mockClear();
        await warnings.check(A);
        expect(socket.requests).toEqual([
            { event: 'propertyRegistry.checkWarning', arg: { kind: 'other_lot', source: 'rqa', ids: ['a'], checked: true } }
        ]);
        expect(warnings.list()).toEqual([B, C]);
        expect(onChange).toHaveBeenCalledTimes(1);
        expect(warnings.next(warnings.list()!)).toEqual(B);
    });

    it('keeps a warning whose check is refused', async () => {
        await warnings.load(SECTOR);
        socket.answer = () => ({ status: 'error', error: 'read only' });
        await expect(warnings.check(A)).rejects.toThrow('read only');
        expect(warnings.list()).toEqual([A, B, C]);
    });
});
