import { omit } from 'es-toolkit';

import { setAddressApiUrl } from '../../../modules/core/address_api';
import { roundedLoc } from '../../../modules/core/registry_doors';
import { shapeContains, type LotClick, type PlacedUnit } from '../../../modules/core/registry_lots';
import type { UnitPosition } from '../../../modules/core/registry_moves';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmNode, QAItem } from '../../../modules/osm';
import {
    answerTiles,
    connectedAddressValidation,
    FAKE_LOC,
    fakeAddress,
    fakeDestroyed,
    fakeRemoved,
    fakeLot,
    fakeProjection,
    fakeRqaPoint,
    fakeUnit,
    metersFrom,
    rectangleRing
} from '../../fake_address_api';

describe('services/address_validation', () => {
    let service: ReturnType<typeof connectedAddressValidation>['service'];
    let socket: ReturnType<typeof connectedAddressValidation>['socket'];

    beforeEach(() => { ({ service, socket } = connectedAddressValidation()); });
    afterEach(() => { setAddressApiUrl(''); });

    const everywhere = new geoExtent([-180, -85], [180, 85]);
    const saves = () => socket.requests.filter(({ event }) => event === 'propertyRegistry.savePoints');

    /** Units with the RQA points following them */
    const placeOf = (units: PlacedUnit[]) => ({ units, rqaPoints: service.rqaPointsOf(units) });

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
                rqaPoints: [fakeRqaPoint(), fakeRqaPoint({ ids: ['rqa-2'], loc: far })]
            });
            const extent = new geoExtent(metersFrom(FAKE_LOC, -30, -30), metersFrom(FAKE_LOC, 30, 30));
            expect(service.lots(extent)).toEqual([fakeLot()]);
            expect(service.units(extent)).toEqual([
                expect.objectContaining({ id: 'unit-1', loc: FAKE_LOC, aligned: null, addresses: [fakeAddress('12 Rue A')] })
            ]);
            expect(service.rqaPoints(extent)).toEqual([
                expect.objectContaining({ id: 'rqa-1', loc: FAKE_LOC, link: null, address: fakeAddress('12 Rue A') })
            ]);
            expect(service.formerYear()).toBe(2025);
        });

        it('gives the destroyed RQA addresses of an extent', async () => {
            const far = fakeDestroyed({ id: 'rqa-7', loc: metersFrom(FAKE_LOC, 100, 0) });
            await load({ lots: [fakeLot()], units: [fakeUnit()], destroyedAddresses: [fakeDestroyed(), far] });
            const extent = new geoExtent(metersFrom(FAKE_LOC, -30, -30), metersFrom(FAKE_LOC, 30, 30));
            expect(service.destroyedAddresses(extent)).toEqual([fakeDestroyed()]);
        });

        it('gives the addresses removed from the RQA of an extent only while its history is shown', async () => {
            const far = fakeRemoved({ id: 'rqa-7', loc: metersFrom(FAKE_LOC, 100, 0) });
            await load({ lots: [fakeLot()], units: [fakeUnit()], removedAddresses: [fakeRemoved(), far] });
            const extent = new geoExtent(metersFrom(FAKE_LOC, -30, -30), metersFrom(FAKE_LOC, 30, 30));
            const onChange = vi.fn();
            service.onChange(onChange);
            expect(service.isHistoryShown()).toBe(false);
            expect(service.removedAddresses(extent)).toEqual([]);
            service.showHistory(true);
            expect(service.isHistoryShown()).toBe(true);
            expect(service.removedAddresses(extent)).toEqual([fakeRemoved()]);
            service.showHistory(false);
            expect(service.removedAddresses(extent)).toEqual([]);
            expect(onChange).toHaveBeenCalledTimes(2);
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
            service.replay(service.movesTo(placeOf(service.units(everywhere)), outside), 'to');
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'no_unit' });
            expect(service.units(everywhere).map(({ loc }) => loc[0])).toEqual([expect.closeTo(outside[0], 7)]);
        });
    });

    describe('second lot of a house', () => {
        /** Lots of 20 m from west to east, all of the same owner but the last one: of a house, beside it, and beside this one */
        const [HOME, SECOND, THIRD, OTHER] = [0, 20, 40, 60].map((x) => metersFrom(FAKE_LOC, x, 0));
        const owners = ['Proprio A'];
        const LOTS = [
            fakeLot({ owners }),
            fakeLot({ number: '2', loc: SECOND, owners }),
            fakeLot({ number: '3', loc: THIRD, owners }),
            fakeLot({ number: '4', loc: OTHER })
        ];
        const unit = fakeUnit({ id: 'a' });
        const propertyNumber = (loc: Vec2) => service.propertyAt(loc)?.number;

        it('is with the one of its unit, not the ones farther nor of another owner', async () => {
            await load({ lots: LOTS, units: [unit] });
            expect([HOME, SECOND, THIRD, OTHER].map(propertyNumber)).toEqual(['1', '1', '3', '4']);
            const { shape } = service.propertyAt(SECOND)!;
            expect([HOME, SECOND, THIRD].map((loc) => shapeContains(shape, loc))).toEqual([true, true, false]);
            expect(service.lotPlace(SECOND)).toEqual(service.lotPlace(HOME));
            expect(service.lotClick(SECOND)).toEqual({ units: [expect.objectContaining({ id: 'a' })] });
            expect(service.lotsAt(SECOND).existing!.number).toBe('2');
        });

        it.each<{ description: string; content: Partial<RegistryTile> }>([
            { description: 'with a unit', content: { units: [unit, fakeUnit({ id: 'b', loc: SECOND, civic: null })] } },
            { description: 'between two houses', content: { units: [unit, fakeUnit({ id: 'c', loc: THIRD })] } },
            { description: 'with the RQA point of another number', content: { rqaPoints: [fakeRqaPoint({ loc: SECOND, civic: '14' })] } },
            {
                description: 'longer than 100 m, from west to east',
                content: { lots: [LOTS[0], fakeLot({ number: '2', shape: [[rectangleRing(metersFrom(FAKE_LOC, 61, 0), 102, 20)]], owners })] }
            },
            {
                description: 'longer than 100 m, from south to north',
                content: { lots: [LOTS[0], fakeLot({ number: '2', shape: [[rectangleRing(SECOND, 20, 102)]], owners })] }
            }
        ])('is a lot of its own $description', async ({ content }) => {
            await load({ lots: LOTS, units: [unit], ...content });
            expect([HOME, SECOND].map(propertyNumber)).toEqual(['1', '2']);
            expect(shapeContains(service.propertyAt(HOME)!.shape, SECOND)).toBe(false);
        });

        it('is with the unit once it is moved there', async () => {
            await load({ lots: LOTS.slice(0, 2), units: [unit], rqaPoints: [fakeRqaPoint()] });
            service.replay(service.movesTo(placeOf(service.units(everywhere)), SECOND), 'to');
            expect([HOME, SECOND].map(propertyNumber)).toEqual(['2', '2']);
        });

        it('has the RQA point following the unit, which tells nothing more than it', async () => {
            await load({ lots: LOTS, units: [unit], rqaPoints: [fakeRqaPoint({ loc: SECOND })] });
            const [point] = service.rqaPointsOf(service.units(everywhere));
            expect(point.id).toBe('rqa-1');
            expect(service.isRepeated(point)).toBe(true);
        });
    });

    describe('lot with the door of the house of another one', () => {
        const NEXT = metersFrom(FAKE_LOC, 20, 0);
        const DOOR = metersFrom(NEXT, -6, 0);
        const link = { unitId: 'a', lot: '1', osmNodeId: null };
        const content = {
            lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT })],
            units: [fakeUnit({ id: 'a', loc: DOOR }), fakeUnit({ id: 'b', loc: NEXT, civic: '14' })],
            rqaPoints: [fakeRqaPoint({ loc: DOOR, link }), fakeRqaPoint({ ids: ['rqa-2'], loc: NEXT, civic: '14' })]
        };

        it('keeps its own units, with their RQA point', async () => {
            await load(content);
            expect(service.lotClick(DOOR)).toEqual({ units: [expect.objectContaining({ id: 'b' })] });
            expect(service.lotPlace(DOOR)!.units.map(({ id }) => id)).toEqual(['b']);
            const rqaIds = ['a', 'b'].map((id) => service.rqaPointsOf(service.getError(id)!.units).map((point) => point.id));
            expect(rqaIds).toEqual([['rqa-1'], ['rqa-2']]);
        });

        it('has the units of this door when it has no other one', async () => {
            await load({ ...content, units: content.units.slice(0, 1) });
            expect(service.lotClick(NEXT)).toEqual({ units: [expect.objectContaining({ id: 'a' })] });
        });

        it.each([
            { description: 'no longer exists', lots: [fakeLot({ state: 'gone' }), content.lots[1]] },
            { description: 'is not in the cadastre', lots: [content.lots[1]] }
        ])('has the units of both when the lot they were in $description', async ({ lots }) => {
            await load({ ...content, lots });
            expect(service.lotClick(NEXT)).toEqual({ blocker: 'several_places' });
        });
    });

    it('lotsAt: the existing lot, and the one which no longer exists there', async () => {
        const [divided, first, second] = [
            fakeLot({ number: 'divided', size: 60, state: 'gone' }),
            fakeLot({ state: 'new' }),
            fakeLot({ number: '2', loc: metersFrom(FAKE_LOC, 40, 0) })
        ];
        await load({ lots: [divided, first, second] });
        const numbersAt = (x: number) => {
            const { existing, former } = service.lotsAt(metersFrom(FAKE_LOC, x, 0));
            return [existing?.number, former?.number];
        };
        expect([0, 20, 40].map(numbersAt)).toEqual([['1', 'divided'], [undefined, 'divided'], ['2', undefined]]);
    });

    it('getError: a unit, moved or not, with the others at its place', async () => {
        const door = metersFrom(FAKE_LOC, 5, 0);
        await load({ units: [fakeUnit({ id: 'c' }), fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: door })] });
        expect(service.getError('unknown')).toBeUndefined();
        const item = service.getError('c')!;
        expect(item).toBeInstanceOf(QAItem);
        expect(item).toMatchObject({ id: 'c', service: 'addressValidation', loc: FAKE_LOC });
        expect(item.units.map(({ id }) => id)).toEqual(['a', 'c']);

        service.replay(service.movesTo(placeOf(item.units.slice(0, 1)), door), 'to');
        const { loc } = service.getError('a')!;
        service.replay(service.movesTo(placeOf(service.getError('b')!.units), loc), 'to');
        expect(service.getError('a')!.units.map(({ id }) => id)).toEqual(['a', 'b']);
        expect(service.getError('c')!.units.map(({ id }) => id)).toEqual(['c']);
    });

    describe('RQA points', () => {
        /** Next to the lot of `FAKE_LOC` */
        const NEXT = metersFrom(FAKE_LOC, 20, 0);
        const LOTS = [fakeLot(), fakeLot({ number: '2', loc: NEXT })];
        const beside = metersFrom(FAKE_LOC, 5, 0);
        const link = { unitId: 'a', lot: '1', osmNodeId: null };
        const [unit12, unit14] = [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: NEXT, civic: '14' })];

        it.each<{ description: string; content: Partial<RegistryTile>; of?: string; expected: string[] }>([
            {
                description: 'the one of the lot with its number, elsewhere in the lot',
                content: { rqaPoints: [fakeRqaPoint({ loc: beside })] },
                expected: ['rqa-1']
            },
            {
                description: 'the one of several flats',
                content: { units: [unit12, fakeUnit({ id: 'c' })], rqaPoints: [fakeRqaPoint()] },
                expected: ['rqa-1']
            },
            {
                description: 'two names of street at the same place',
                content: { rqaPoints: [fakeRqaPoint(), fakeRqaPoint({ ids: ['rqa-2'], address: fakeAddress('12 Rue B') })] },
                expected: ['rqa-1', 'rqa-2']
            },
            {
                description: 'none with another number',
                content: { rqaPoints: [fakeRqaPoint({ civic: '14' })] },
                expected: []
            },
            {
                description: 'none of two places in the lot',
                content: { rqaPoints: [fakeRqaPoint(), fakeRqaPoint({ ids: ['rqa-2'], loc: beside })] },
                expected: []
            },
            {
                description: 'none with units at two places in the lot',
                content: { units: [unit12, fakeUnit({ id: 'c', loc: beside })], rqaPoints: [fakeRqaPoint()] },
                expected: []
            },
            {
                description: 'none for units with several numbers',
                content: { units: [fakeUnit({ id: 'a', civic: null })], rqaPoints: [fakeRqaPoint()] },
                expected: []
            },
            {
                description: 'none out of the lots',
                content: { lots: [LOTS[1]], rqaPoints: [fakeRqaPoint()] },
                expected: []
            },
            {
                description: 'none without cadastre',
                content: { lots: undefined, rqaPoints: [fakeRqaPoint()] },
                expected: []
            },
            {
                description: 'the one declaring the lot, in the lot of another number',
                content: { rqaPoints: [fakeRqaPoint({ civic: '14', declaredLots: ['2'] })] },
                of: 'b',
                expected: ['rqa-1']
            },
            {
                description: 'its own one, with the one of another number in its lot',
                content: {
                    rqaPoints: [fakeRqaPoint({ loc: beside }), fakeRqaPoint({ ids: ['rqa-2'], civic: '14', declaredLots: ['2'] })]
                },
                expected: ['rqa-1']
            },
            {
                description: 'none in the lot of another number which declares no lot',
                content: { rqaPoints: [fakeRqaPoint({ civic: '14' })] },
                of: 'b',
                expected: []
            },
            {
                description: 'none declaring the lot at more than 100 m',
                content: { rqaPoints: [fakeRqaPoint({ civic: '14', loc: metersFrom(NEXT, 0, 101), declaredLots: ['2'] })] },
                of: 'b',
                expected: []
            },
            {
                description: 'none declaring the lot, but in the one of another unit with its number',
                content: { units: [fakeUnit({ id: 'a', civic: '14' }), unit14], rqaPoints: [fakeRqaPoint({ civic: '14', declaredLots: ['2'] })] },
                of: 'b',
                expected: []
            },
            {
                description: 'the one placed with the unit, even out of its lot and with another one there',
                content: { rqaPoints: [fakeRqaPoint({ loc: NEXT, link }), fakeRqaPoint({ ids: ['rqa-2'] })] },
                expected: ['rqa-1']
            },
            {
                description: 'none placed with another unit',
                content: { rqaPoints: [fakeRqaPoint({ link: { ...link, unitId: 'other' } })] },
                expected: []
            }
        ])('following units: $description', async ({ content, of = 'a', expected }) => {
            await load({ lots: LOTS, units: [unit12, unit14], ...content });
            const points = service.rqaPointsOf(service.getError(of)!.units);
            expect(points.map(({ id }) => id).sort()).toEqual(expected);
        });

        it('are alone in a lot larger than what is loaded, e.g. the one of a railway', async () => {
            answerTiles(socket, { lots: [fakeLot({ size: 3000 })], rqaPoints: [fakeRqaPoint()] });
            service.loadTilesAround(FAKE_LOC);
            await vi.waitFor(() => expect(service.rqaPoints(everywhere)).toHaveLength(1));
            await vi.waitFor(() => expect(service.isAlone(service.rqaPoints(everywhere)[0])).toBe(true));
            expect(service.lotClick(FAKE_LOC)).toEqual({ blocker: 'not_loaded' });
        });

        it('are not alone in such a lot with a unit having their number', async () => {
            answerTiles(socket, { lots: [fakeLot({ size: 3000 })], units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 5, 0) })], rqaPoints: [fakeRqaPoint()] });
            service.loadTilesAround(FAKE_LOC);
            await vi.waitFor(() => expect(service.getError('unit-1')).toBeDefined());
            await new Promise((resolve) => { setTimeout(resolve); });
            expect(service.isAlone(service.rqaPoints(everywhere)[0])).toBe(false);
        });

        it('following units: none before all of their lot is loaded', async () => {
            answerTiles(socket, { lots: [fakeLot({ size: 3000 })], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()] });
            service.loadTilesAround(FAKE_LOC);
            await vi.waitFor(() => expect(service.getError('unit-1')).toBeDefined());
            expect(service.rqaPointsOf(service.getError('unit-1')!.units)).toEqual([]);
        });

        const door: Vec2 = [-73.7450001, 45.5350001];
        const original = { loc: FAKE_LOC, link: null };

        it.each([
            { description: 'a door of OSM', id: 'n123' as const, osmNodeId: 123 },
            { description: 'a door not sent to OSM yet', id: 'n-1' as const, osmNodeId: null },
            { description: 'no door', id: undefined, osmNodeId: null }
        ])('are moved and saved with their units and $description', async ({ id, osmNodeId }) => {
            await load({
                lots: LOTS,
                units: [fakeUnit({ id: 'b' }), fakeUnit({ id: 'a' })],
                rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'] })]
            });
            const moves = service.movesTo(placeOf(service.getError('b')!.units), door, {
                separated: true,
                door: id ? new osmNode({ id, loc: door }) : undefined
            });
            const moved = { loc: door, link: { unitId: 'a', lot: '1', osmNodeId } };
            expect(moves.rqaPoints).toEqual([{ id: 'rqa-1', from: original, to: moved }]);
            service.replay(moves, 'to');
            expect(service.rqaPoints(everywhere)).toEqual([expect.objectContaining(moved)]);
            expect(service.pendingCount()).toBe(3);

            await service.save();
            expect(saves()[0].arg).toEqual({
                points: [{ ids: expect.arrayContaining(['a', 'b']), lon: door[0], lat: door[1], aligned: true, separated: true, approximate: false, maxErrorM: null }],
                rqaPoints: [{ ids: ['rqa-1', 'rqa-2'], moved: { lon: door[0], lat: door[1], link: moved.link } }]
            });
            expect(service.pendingCount()).toBe(0);

            service.replay(moves, 'from');
            await service.save();
            expect(saves()[1].arg).toEqual({
                points: [{ ids: expect.arrayContaining(['a', 'b']), lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: null, separated: false, approximate: false, maxErrorM: null }],
                rqaPoints: [{ ids: ['rqa-1', 'rqa-2'], moved: null }]
            });
        });

        it('keep the lot they were placed from', async () => {
            await load({ lots: LOTS, units: [unit12], rqaPoints: [fakeRqaPoint()] });
            const move = (loc: Vec2) => {
                service.replay(service.movesTo(placeOf(service.getError('a')!.units), loc), 'to');
                return service.rqaPoints(everywhere)[0];
            };
            expect(move(NEXT)).toMatchObject({ link });
            expect(move(door)).toMatchObject({ loc: door, link });
        });

        it('stay pending with their units when the save is refused', async () => {
            await load({ lots: LOTS, units: [unit12], rqaPoints: [fakeRqaPoint()] });
            const moves = service.movesTo(placeOf(service.units(everywhere)), door);
            service.replay(moves, 'to');
            socket.answer = () => ({ status: 'error', error: 'It is a copy' });
            await expect(service.save()).rejects.toThrow('It is a copy');
            expect(service.pendingCount()).toBe(2);
            service.replay(moves, 'from');
            expect(service.pendingCount()).toBe(0);
        });
    });

    describe('moves', () => {
        const door: Vec2 = [-73.7450001, 45.5350001];

        it('are to a location rounded as in OSM, on the door', async () => {
            await load({ units: [fakeUnit({ aligned: false })] });
            expect(service.movesTo(placeOf(service.units(everywhere)), [-73.745000149, 45.535000051])).toEqual({
                units: [{
                    id: 'unit-1',
                    from: { loc: FAKE_LOC, aligned: false, separated: false, approximate: false, maxErrorM: null },
                    to: { loc: [-73.7450001, 45.5350001], aligned: true, separated: false, approximate: false, maxErrorM: null }
                }],
                rqaPoints: []
            });
        });

        it('keep whether the unit is separated from its door, unless told', async () => {
            await load({ units: [fakeUnit({ separated: true })] });
            const place = placeOf(service.units(everywhere));
            expect(service.movesTo(place, door).units[0].to.separated).toBe(true);
            expect(service.movesTo(place, door, { separated: false }).units[0].to.separated).toBe(false);
        });

        it('are only those still in place after another change', async () => {
            await load({ lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()] });
            const moves = service.movesTo(placeOf(service.units(everywhere)), door);
            service.replay(moves, 'to');
            expect(service.inPlace(moves)).toEqual(moves);
            service.replay({ units: moves.units, rqaPoints: [] }, 'from');
            expect(service.inPlace(moves)).toEqual({ units: [], rqaPoints: moves.rqaPoints });
        });

        it('leave out a unit already there on its door', async () => {
            await load({ units: [fakeUnit({ id: 'a', aligned: true }), fakeUnit({ id: 'b' })] });
            expect(service.movesTo(placeOf(service.units(everywhere)), FAKE_LOC).units.map(({ id }) => id)).toEqual(['b']);
        });

        it('are saved by place, and pending until then', async () => {
            await load({
                units: [
                    ...['a', 'b', 'c'].map((id) => fakeUnit({ id })),
                    fakeUnit({ id: 'd', loc: metersFrom(FAKE_LOC, 40, 0) })
                ]
            });
            const units = service.units(everywhere);
            service.replay(service.movesTo(placeOf(units.filter(({ id }) => id !== 'd')), door), 'to');
            service.replay(service.movesTo(placeOf(units.filter(({ id }) => id === 'd')), FAKE_LOC), 'to');
            expect(service.pendingCount()).toBe(4);
            expect(socket.requests).toEqual([]);

            const saving = service.save();
            expect(service.isSaving()).toBe(true);
            await saving;
            expect(service.isSaving()).toBe(false);
            expect(saves()).toHaveLength(1);
            expect(saves()[0].arg).toEqual({
                points: [
                    { ids: expect.toSatisfy((ids: string[]) => ids.sort().join() === 'a,b,c'), lon: door[0], lat: door[1], aligned: true, separated: false, approximate: false, maxErrorM: null },
                    { ids: ['d'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: true, separated: false, approximate: false, maxErrorM: null }
                ],
                rqaPoints: []
            });
            expect(service.pendingCount()).toBe(0);
        });

        it('stay pending when they are refused, for the next save', async () => {
            await load({ units: [fakeUnit()] });
            service.replay(service.movesTo(placeOf(service.units(everywhere)), door), 'to');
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
            const moves = service.movesTo(placeOf(service.units(everywhere)), door);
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
                points: [{ ids: ['unit-1'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: null, separated: false, approximate: false, maxErrorM: null }],
                rqaPoints: []
            });
            expect(service.pendingCount()).toBe(0);
        });

        it.each([
            { description: 'refused', prepare: () => { socket.answer = () => ({ status: 'error', error: 'No' }); } },
            { description: 'not sent, without connection', prepare: () => { socket.lose(); } }
        ])('are no longer pending when they are undone after a save $description', async ({ prepare }) => {
            await load({ units: [fakeUnit()] });
            const moves = service.movesTo(placeOf(service.units(everywhere)), door);
            service.replay(moves, 'to');
            prepare();
            await expect(service.save()).rejects.toThrow();
            service.replay(moves, 'from');
            expect(service.pendingCount()).toBe(0);
        });

        describe('kept by another page', () => {
            const content = { lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()] };
            const locs = () => [...service.units(everywhere), ...service.rqaPoints(everywhere)].map(({ loc }) => loc);

            /** Moves of a page left before they were saved */
            async function movesBefore() {
                await load(content);
                const moves = service.movesTo(placeOf(service.units(everywhere)), door);
                service.replay(moves, 'to');
                const kept = service.pendingMoves();
                ({ service, socket } = connectedAddressValidation());
                return { moves, kept };
            }

            it('are shown once their tile is loaded, and undone', async () => {
                const { moves, kept } = await movesBefore();
                const again = service.keptMoves(kept);
                expect(again).toEqual(moves);
                service.replay(again, 'to');
                await load(content);
                expect(locs()).toEqual([door, door]);
                service.replay(again, 'from');
                expect(locs()).toEqual([FAKE_LOC, FAKE_LOC]);
                expect(service.pendingCount()).toBe(0);
            });

            it('are from where the points are now', async () => {
                const { moves: { units: [{ to }] }, kept } = await movesBefore();
                const loc = metersFrom(FAKE_LOC, 3, 0);
                await load({ ...content, units: [fakeUnit({ loc })] });
                expect(service.keptMoves(kept).units).toEqual([{ id: 'unit-1', from: { loc: roundedLoc(loc), aligned: null, separated: false, approximate: false, maxErrorM: null }, to }]);
            });

            it.each(['before', 'after'])('keep the approximation they do not have, shown %s their tile is loaded', async (order) => {
                const { kept: { units: [{ id, from, to }], rqaPoints } } = await movesBefore();
                const older = (position: UnitPosition) => omit(position, ['approximate', 'maxErrorM']) as UnitPosition;
                const kept = { units: [{ id, from: older(from), to: older(to) }], rqaPoints };
                const tile = { ...content, units: [fakeUnit({ approximate: true, maxErrorM: 42 })] };
                if (order === 'after') await load(tile);
                service.replay(service.keptMoves(kept), 'to');
                if (order === 'before') await load(tile);
                expect(service.units(everywhere)).toMatchObject([{ loc: door, approximate: true, maxErrorM: 42 }]);
            });

            it('are none for a point saved there since', async () => {
                const { moves, kept } = await movesBefore();
                await load({ ...content, units: [fakeUnit({ loc: door, aligned: true })] });
                expect(service.keptMoves(kept)).toEqual({ units: [], rqaPoints: moves.rqaPoints });
            });
        });

        it('are saved one request after the other, each one with what is left', async () => {
            await load({ units: [fakeUnit()] });
            const move = (loc: Vec2) => service.replay(service.movesTo(placeOf(service.units(everywhere)), loc), 'to');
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
        service.replay(service.movesTo(placeOf(service.units(everywhere)), metersFrom(FAKE_LOC, 5, 0)), 'to');
        expect(onChange).toHaveBeenCalledTimes(10);
        await service.save();
        // Start and end of the save
        expect(onChange).toHaveBeenCalledTimes(12);
    });
});
