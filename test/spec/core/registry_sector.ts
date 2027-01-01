import { createAddressApi, setAddressApiUrl } from '../../../modules/core/address_api';
import type { UnitPosition } from '../../../modules/core/registry_moves';
import { createRegistrySector, type RegistrySector } from '../../../modules/core/registry_sector';
import type { Sector } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { fakeConnect, FAKE_LOC, fakeSector, metersFrom, type FakeSocket } from '../../fake_address_api';

describe('core/registry_sector', () => {
    /** Places from south to north, with two units at the first one */
    const [SOUTH, MIDDLE, NORTH] = [0, 10, 20].map((north) => metersFrom(FAKE_LOC, 0, north));
    const UNITS: Sector['units'] = [['a1', ...SOUTH], ['a2', ...SOUTH], ['b', ...MIDDLE], ['c', ...NORTH]];
    /** Out of the area of the sector */
    const FAR = metersFrom(FAKE_LOC, 10000, 0);

    let positions: Map<string, UnitPosition>;
    let postponed: Set<string>;
    let socket: FakeSocket;
    let sector: RegistrySector;

    beforeEach(() => {
        setAddressApiUrl('localhost:3001');
        const { calls, connect } = fakeConnect();
        const api = createAddressApi(connect);
        api.init();
        ({ socket } = calls[0]);
        socket.accept();
        socket.answer = () => ({ status: 'ok', result: fakeSector({ units: UNITS }) });
        positions = new Map();
        postponed = new Set();
        sector = createRegistrySector(api, (id) => positions.get(id), (id) => postponed.has(id));
    });

    afterEach(() => { setAddressApiUrl(''); });

    /** Put a unit at a location: it is then loaded, with this alignment */
    const place = (id: string, loc: Vec2, aligned: boolean | null = true) => { positions.set(id, { loc, aligned, separated: false, approximate: false }); };
    /** Ids of the next units */
    const advance = (times: number) => Array.from({ length: times }, () => sector.advance()?.id);

    it('goes from south to north, one unit by place, then back to the south', async () => {
        await sector.follow(FAKE_LOC);
        expect(sector.upcoming()).toEqual({ id: 'a1', loc: SOUTH });
        expect(sector.advance()).toEqual({ id: 'a1', loc: SOUTH });
        expect(sector.upcoming()).toEqual({ id: 'b', loc: MIDDLE });
        expect(advance(3)).toEqual(['b', 'c', 'a1']);
    });

    it('skips the aligned units, saved or not', async () => {
        await sector.follow(FAKE_LOC);
        place('a1', SOUTH);
        place('a2', SOUTH);
        place('b', MIDDLE, false);
        expect(sector.remaining()).toBe(2);
        expect(advance(3)).toEqual(['b', 'c', 'b']);
    });

    it('skips the postponed units', async () => {
        await sector.follow(FAKE_LOC);
        postponed.add('b');
        expect(sector.remaining()).toBe(3);
        expect(advance(3)).toEqual(['a1', 'c', 'a1']);
    });

    it('goes to the other units of a place once none is left elsewhere', async () => {
        await sector.follow(FAKE_LOC);
        expect(advance(1)).toEqual(['a1']);
        place('a1', SOUTH);
        place('b', MIDDLE);
        place('c', NORTH);
        expect(advance(2)).toEqual(['a2', 'a2']);
    });

    it('goes where the unit is now', async () => {
        await sector.follow(FAKE_LOC);
        place('a1', NORTH, false);
        expect(sector.advance()).toEqual({ id: 'a1', loc: NORTH });
    });

    it('is at its end once all are aligned, until a move is undone', async () => {
        await sector.follow(FAKE_LOC);
        for (const [id, ...loc] of UNITS) place(id, loc);
        expect([sector.remaining(), sector.upcoming(), sector.advance()]).toEqual([0, null, null]);
        place('b', MIDDLE, null);
        expect([sector.remaining(), sector.advance()?.id]).toEqual([1, 'b']);
    });

    it('has nothing before it is loaded', () => {
        expect([sector.current(), sector.remaining(), sector.advance()]).toEqual([null, 0, null]);
    });

    it('is loaded once in its area, then again out of it', async () => {
        const onChange = vi.fn();
        sector.onChange(onChange);
        await sector.follow(FAKE_LOC);
        await sector.follow(NORTH);
        expect(socket.requests).toEqual([
            { event: 'propertyRegistry.sectorAt', arg: { lon: FAKE_LOC[0], lat: FAKE_LOC[1] } }
        ]);
        expect(onChange).toHaveBeenCalledTimes(1);
        advance(2);

        const other = fakeSector({ name: 'Other', loc: FAR, units: [['d', ...FAR]] });
        socket.answer = () => ({ status: 'ok', result: other });
        await sector.follow(FAR);
        expect(sector.current()).toEqual(other);
        expect(advance(1)).toEqual(['d']);
        expect(onChange).toHaveBeenCalledTimes(2);
    });

    it('stays the same once frozen, until another one is chosen or it follows the map again', async () => {
        sector.freeze(true);
        expect(sector.isFrozen()).toBe(false);
        await sector.follow(FAKE_LOC);
        sector.freeze(true);
        socket.answer = () => ({ status: 'ok', result: fakeSector({ name: 'Other' }) });
        await sector.follow(FAR);
        expect([sector.current()!.name, socket.requests.length]).toEqual(['Secteur A', 1]);
        await sector.choose('Other');
        expect([sector.current()!.name, sector.isFrozen()]).toEqual(['Other', true]);
        sector.freeze(false);
        socket.answer = () => ({ status: 'ok', result: fakeSector({ name: 'Far', loc: FAR }) });
        await sector.follow(FAR);
        expect(sector.current()!.name).toBe('Far');
    });

    it('is not replaced by the one being loaded when it is frozen', async () => {
        await sector.follow(FAKE_LOC);
        const answer = Promise.withResolvers();
        socket.answer = () => answer.promise;
        const loading = sector.follow(FAR);
        sector.freeze(true);
        answer.resolve({ status: 'ok', result: fakeSector({ name: 'Far', loc: FAR }) });
        await loading;
        expect(sector.current()!.name).toBe('Secteur A');
    });

    it('is empty out of Quebec, without telling it at each map movement', async () => {
        await sector.follow(FAKE_LOC);
        const onChange = vi.fn();
        sector.onChange(onChange);
        socket.answer = () => ({ status: 'ok', result: null });
        await sector.follow(FAR);
        await sector.follow(FAR);
        expect(sector.current()).toBeNull();
        expect(onChange).toHaveBeenCalledTimes(1);
    });

    it('is another one of the municipality when it is chosen', async () => {
        await sector.follow(FAKE_LOC);
        socket.answer = () => ({ status: 'ok', result: fakeSector({ name: 'Other', units: UNITS }) });
        await sector.choose('Other');
        expect(socket.requests.at(-1)).toEqual({
            event: 'propertyRegistry.sector',
            arg: { municipalityCode: 65005, name: 'Other' }
        });
        expect(sector.current()!.name).toBe('Other');
    });

    it('is the last one asked for, whatever the order of the answers', async () => {
        const answers = [Promise.withResolvers(), Promise.withResolvers()];
        socket.answer = () => answers[socket.requests.length - 1].promise;
        const answer = (index: number, result: Sector) => answers[index].resolve({ status: 'ok', result });
        const [first, second] = [sector.follow(FAKE_LOC), sector.follow(FAR)];
        let isFirstDone = false;
        first.then(() => { isFirstDone = true; });
        answer(0, fakeSector({ name: 'First' }));
        await new Promise((resolve) => { window.setTimeout(resolve, 0); });
        // Told only once there is a sector to show
        expect([isFirstDone, sector.current()]).toEqual([false, null]);
        answer(1, fakeSector({ name: 'Second', loc: FAR }));
        await Promise.all([first, second]);
        expect(sector.current()!.name).toBe('Second');
    });

    it('is asked for once for the same location', async () => {
        const answer = Promise.withResolvers();
        socket.answer = () => answer.promise;
        const loading = [sector.follow(FAKE_LOC), sector.follow(FAKE_LOC)];
        answer.resolve({ status: 'error', error: 'down' });
        const results = await Promise.allSettled(loading);
        expect(results.map(({ status }) => status)).toEqual(['rejected', 'rejected']);
        expect(socket.requests).toHaveLength(1);
        // Again after an error
        socket.answer = () => ({ status: 'ok', result: fakeSector() });
        await sector.follow(FAKE_LOC);
        expect(sector.current()).not.toBeNull();
    });

    it('stays the current one when the API refuses', async () => {
        await sector.follow(FAKE_LOC);
        socket.answer = () => ({ status: 'error', error: 'down' });
        await expect(sector.follow(FAR)).rejects.toThrow('down');
        expect(sector.current()!.name).toBe('Secteur A');
    });
});
