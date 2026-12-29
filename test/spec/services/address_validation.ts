import { setAddressApiUrl } from '../../../modules/core/address_api';
import type { LotClick } from '../../../modules/core/registry_lots';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { QAItem } from '../../../modules/osm';
import {
    answerTiles,
    connectedAddressValidation,
    FAKE_LOC,
    fakeLot,
    fakeProjection,
    fakeUnit,
    metersFrom
} from '../../fake_address_api';

describe('services/address_validation', () => {
    let service: ReturnType<typeof connectedAddressValidation>['service'];
    let socket: ReturnType<typeof connectedAddressValidation>['socket'];

    beforeEach(() => { ({ service, socket } = connectedAddressValidation()); });
    afterEach(() => { setAddressApiUrl(''); });

    const everywhere = new geoExtent([-180, -85], [180, 85]);
    const saves = () => socket.requests.filter(({ event }) => event === 'propertyRegistry.savePoints');

    /** Load the tiles around `FAKE_LOC` with this content, then forget the requests */
    async function load(content: Partial<RegistryTile>) {
        answerTiles(socket, content);
        service.loadTilesAround(FAKE_LOC);
        await vi.waitFor(() => expect(service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
        socket.requests = [];
    }

    describe('tiles', () => {
        it('asks once for each tile of the map and around it', async () => {
            answerTiles(socket, { lots: [] });
            for (let draw = 0; draw < 10; draw++) service.loadTiles(fakeProjection(FAKE_LOC, 18));
            await vi.waitFor(() => expect(service.hasLots()).toBe(true));
            service.loadTiles(fakeProjection(FAKE_LOC, 18));

            expect(socket.requests.every(({ event }) => event === 'propertyRegistry.tile')).toBe(true);
            const bounds = socket.requests.map(({ arg }) => (arg as { bounds: number[] }).bounds);
            expect(new Set(bounds.map(([west, south]) => `${west.toFixed(6)} ${south.toFixed(6)}`)).size).toBe(bounds.length);
            // Tiles of zoom 16, less than 450 m wide here: at least one on each side of the one of the map
            for (const [east, north] of [[0, 0], [300, 0], [-300, 0], [0, 300], [0, -300]]) {
                const loc = metersFrom(FAKE_LOC, east, north);
                expect(bounds.filter(([west, south, eastLimit, northLimit]) => (
                    new geoExtent([west, south], [eastLimit, northLimit]).contains(loc)
                ))).toHaveLength(1);
            }
        });

        it('has a lot on several tiles once', async () => {
            await load({ lots: [fakeLot({ size: 600 })], units: [fakeUnit()] });
            expect(service.lots(everywhere).map(({ number }) => number)).toEqual(['1']);
            expect(service.units(everywhere).map(({ id }) => id)).toEqual(['unit-1']);
        });

        it('gives what is in an extent', async () => {
            const far = metersFrom(FAKE_LOC, 100, 0);
            await load({
                lots: [fakeLot(), fakeLot({ number: '2', loc: far })],
                units: [fakeUnit(), fakeUnit({ id: 'unit-2', loc: far })],
                rqaPoints: [FAKE_LOC, far].map(([lon, lat]) => ({ lon, lat, text: '12 Rue A', category: 'RESI' }))
            });
            const extent = new geoExtent(metersFrom(FAKE_LOC, -30, -30), metersFrom(FAKE_LOC, 30, 30));
            expect(service.lots(extent)).toEqual([fakeLot()]);
            expect(service.units(extent)).toEqual([
                expect.objectContaining({ id: 'unit-1', loc: FAKE_LOC, aligned: null, addresses: ['12 Rue A'] })
            ]);
            expect(service.rqaPoints(extent).map(({ lon }) => lon)).toEqual([FAKE_LOC[0]]);
            expect(service.formerYear()).toBe(2025);
        });

        it('tells whether the API has the cadastre once it answers', async () => {
            expect(service.hasLots()).toBeNull();
            answerTiles(socket, { units: [fakeUnit()] });
            service.loadTilesAround(FAKE_LOC);
            await vi.waitFor(() => expect(service.hasLots()).toBe(false));
            expect(service.units(everywhere)).toHaveLength(1);
        });

        it('asks nothing without connection, then what is missing', () => {
            socket.lose();
            service.loadTilesAround(FAKE_LOC);
            expect(socket.requests).toEqual([]);
            socket.accept();
            service.loadTilesAround(FAKE_LOC);
            expect(socket.requests).toHaveLength(9);
        });

        it('asks again for a tile in error after 10 s, not at once', async () => {
            vi.useFakeTimers({ toFake: ['Date'] });
            try {
                socket.answer = () => ({ status: 'error', error: 'No database' });
                service.loadTilesAround(FAKE_LOC);
                await vi.waitFor(() => expect(service.error()).toBe('No database'));
                socket.requests = [];
                vi.advanceTimersByTime(5000);
                service.loadTilesAround(FAKE_LOC);
                expect(socket.requests).toEqual([]);

                answerTiles(socket, { lots: [] });
                vi.advanceTimersByTime(5000);
                service.loadTilesAround(FAKE_LOC);
                expect(socket.requests).toHaveLength(9);
                await vi.waitFor(() => expect(service.error()).toBeNull());
            } finally {
                vi.useRealTimers();
            }
        });

        it('asks again at once for the tiles lost with the connection', async () => {
            socket.answer = () => new Promise(() => {});
            service.loadTilesAround(FAKE_LOC);
            socket.lose();
            await vi.waitFor(() => expect(service.error()).not.toBeNull());
            socket.requests = [];
            socket.accept();
            expect(service.error()).toBeNull();
            service.loadTilesAround(FAKE_LOC);
            expect(socket.requests).toHaveLength(9);
        });
    });

    describe('lotClick', () => {
        const beside = metersFrom(FAKE_LOC, 5, 0);
        const outside = metersFrom(FAKE_LOC, 30, 0);
        const ids = (click: LotClick) => ('units' in click ? click.units.map(({ id }) => id).sort() : click.blocker);

        it.each([
            { content: 'one unit', units: [fakeUnit()], expected: ['unit-1'] },
            {
                content: 'three units at the same place',
                units: ['a', 'b', 'c'].map((id) => fakeUnit({ id })),
                expected: ['a', 'b', 'c']
            },
            {
                content: 'units at two places',
                units: [fakeUnit(), fakeUnit({ id: 'unit-2', loc: beside })],
                expected: 'several_places'
            },
            { content: 'no unit', units: [fakeUnit({ loc: outside })], expected: 'no_unit' }
        ])('in a lot with $content', async ({ units, expected }) => {
            await load({ lots: [fakeLot()], units });
            expect(ids(service.lotClick(beside))).toEqual(expected);
            expect(socket.requests).toEqual([]);
        });

        it('outside the lots, and in a lot which no longer exists', async () => {
            await load({ lots: [fakeLot({ state: 'gone' })], units: [fakeUnit()] });
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'outside_lots' });
        });

        it('in a small lot over a large one', async () => {
            await load({
                lots: [fakeLot({ number: 'large', size: 60 }), fakeLot({ number: 'small' })],
                units: [fakeUnit(), fakeUnit({ id: 'unit-2', loc: metersFrom(FAKE_LOC, 20, 0) })]
            });
            expect(ids(service.lotClick(beside))).toEqual(['unit-1']);
        });

        it('before the lots are loaded', () => {
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'not_loaded' });
            socket.answer = () => new Promise(() => {});
            service.loadTilesAround(FAKE_LOC);
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'not_loaded' });
        });

        it('in a lot larger than what is loaded: its other tiles are loaded first', async () => {
            const farUnit = fakeUnit({ loc: metersFrom(FAKE_LOC, 1400, 0) });
            answerTiles(socket, { lots: [fakeLot({ size: 3000 })], units: [farUnit] });
            service.loadTilesAround(FAKE_LOC);
            await vi.waitFor(() => expect(service.hasLots()).toBe(true));
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'not_loaded' });
            await vi.waitFor(() => expect(ids(service.lotClick(FAKE_LOC))).toEqual(['unit-1']));
        });

        it('in the lot a unit was moved out of', async () => {
            await load({ lots: [fakeLot()], units: [fakeUnit()] });
            service.replay(service.movesTo(service.units(everywhere), outside), 'to');
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'no_unit' });
            expect(service.units(everywhere).map(({ loc }) => loc[0])).toEqual([expect.closeTo(outside[0], 7)]);
        });
    });

    it('getError: a unit, moved or not, with the others at its place', async () => {
        const door = metersFrom(FAKE_LOC, 5, 0);
        await load({ units: [fakeUnit({ id: 'c' }), fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: door })] });
        expect(service.getError('unknown')).toBeUndefined();
        const item = service.getError('c')!;
        expect(item).toBeInstanceOf(QAItem);
        expect(item).toMatchObject({ id: 'c', service: 'addressValidation', loc: FAKE_LOC });
        expect(item.units.map(({ id }) => id)).toEqual(['a', 'c']);

        service.replay(service.movesTo(item.units.slice(0, 1), door), 'to');
        const { loc } = service.getError('a')!;
        service.replay(service.movesTo(service.getError('b')!.units, loc), 'to');
        expect(service.getError('a')!.units.map(({ id }) => id)).toEqual(['a', 'b']);
        expect(service.getError('c')!.units.map(({ id }) => id)).toEqual(['c']);
    });

    describe('moves', () => {
        const door: Vec2 = [-73.7450001, 45.5350001];

        it('are to a location rounded as in OSM, on the door', async () => {
            await load({ units: [fakeUnit({ aligned: false })] });
            expect(service.movesTo(service.units(everywhere), [-73.745000149, 45.535000051])).toEqual([{
                id: 'unit-1',
                from: { loc: FAKE_LOC, aligned: false },
                to: { loc: [-73.7450001, 45.5350001], aligned: true }
            }]);
        });

        it('leave out a unit already there on its door', async () => {
            await load({ units: [fakeUnit({ id: 'a', aligned: true }), fakeUnit({ id: 'b' })] });
            expect(service.movesTo(service.units(everywhere), FAKE_LOC).map(({ id }) => id)).toEqual(['b']);
        });

        it('are saved by place, and pending until then', async () => {
            await load({
                units: [
                    ...['a', 'b', 'c'].map((id) => fakeUnit({ id })),
                    fakeUnit({ id: 'd', loc: metersFrom(FAKE_LOC, 40, 0) })
                ]
            });
            const units = service.units(everywhere);
            service.replay(service.movesTo(units.filter(({ id }) => id !== 'd'), door), 'to');
            service.replay(service.movesTo(units.filter(({ id }) => id === 'd'), FAKE_LOC), 'to');
            expect(service.pendingCount()).toBe(4);
            expect(socket.requests).toEqual([]);

            const saving = service.save();
            expect(service.isSaving()).toBe(true);
            await saving;
            expect(service.isSaving()).toBe(false);
            expect(saves()).toHaveLength(1);
            expect(saves()[0].arg).toEqual({
                points: [
                    { ids: expect.toSatisfy((ids: string[]) => ids.sort().join() === 'a,b,c'), lon: door[0], lat: door[1], aligned: true },
                    { ids: ['d'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: true }
                ]
            });
            expect(service.pendingCount()).toBe(0);
        });

        it('stay pending when they are refused, for the next save', async () => {
            await load({ units: [fakeUnit()] });
            service.replay(service.movesTo(service.units(everywhere), door), 'to');
            socket.answer = () => ({ status: 'error', error: 'It is a copy' });
            await expect(service.save()).rejects.toThrow('It is a copy');
            expect(service.pendingCount()).toBe(1);
            expect(service.isSaving()).toBe(false);

            socket.lose();
            await expect(service.save()).rejects.toThrow();
            socket.accept();
            socket.answer = () => ({ status: 'ok', result: null });
            await service.save();
            expect(service.pendingCount()).toBe(0);
        });

        it('are sent again as they are now when the connection was lost before the answer', async () => {
            await load({ units: [fakeUnit()] });
            const moves = service.movesTo(service.units(everywhere), door);
            service.replay(moves, 'to');
            socket.answer = () => new Promise(() => {});
            const saving = service.save();
            await vi.waitFor(() => expect(saves()).toHaveLength(1));
            socket.lose();
            await expect(saving).rejects.toThrow();
            service.replay(moves, 'from');
            expect(service.pendingCount()).toBe(1);

            socket.accept();
            socket.answer = () => ({ status: 'ok', result: null });
            await service.save();
            expect(saves()[1].arg).toEqual({
                points: [{ ids: ['unit-1'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: null }]
            });
            expect(service.pendingCount()).toBe(0);
        });

        it.each([
            { description: 'refused', prepare: () => { socket.answer = () => ({ status: 'error', error: 'No' }); } },
            { description: 'not sent, without connection', prepare: () => { socket.lose(); } }
        ])('are no longer pending when they are undone after a save $description', async ({ prepare }) => {
            await load({ units: [fakeUnit()] });
            const moves = service.movesTo(service.units(everywhere), door);
            service.replay(moves, 'to');
            prepare();
            await expect(service.save()).rejects.toThrow();
            service.replay(moves, 'from');
            expect(service.pendingCount()).toBe(0);
        });

        it('are saved one request after the other, each one with what is left', async () => {
            await load({ units: [fakeUnit()] });
            const move = (loc: Vec2) => service.replay(service.movesTo(service.units(everywhere), loc), 'to');
            const answers: PromiseWithResolvers<unknown>[] = [];
            socket.answer = () => {
                const answer = Promise.withResolvers<unknown>();
                answers.push(answer);
                return answer.promise;
            };
            move(door);
            const saved = [service.save(), service.save()];
            await vi.waitFor(() => expect(answers).toHaveLength(1));
            move([-73.7450002, 45.5350002]);
            answers[0].resolve({ status: 'ok', result: null });
            await saved[0];
            await vi.waitFor(() => expect(answers).toHaveLength(2));
            answers[1].resolve({ status: 'ok', result: null });
            await saved[1];
            expect(saves().map(({ arg }: any) => arg.points[0].lon)).toEqual([-73.7450001, -73.7450002]);
            expect(service.pendingCount()).toBe(0);
        });

        it('send nothing when there is none', async () => {
            await load({ units: [fakeUnit()] });
            await service.save();
            expect(socket.requests).toEqual([]);
        });
    });

    it('tells each change', async () => {
        const onChange = vi.fn();
        service.onChange(onChange);
        await load({ units: [fakeUnit()] });
        expect(onChange).toHaveBeenCalledTimes(9);
        service.replay(service.movesTo(service.units(everywhere), metersFrom(FAKE_LOC, 5, 0)), 'to');
        expect(onChange).toHaveBeenCalledTimes(10);
        await service.save();
        // Start and end of the save
        expect(onChange).toHaveBeenCalledTimes(12);
    });
});
