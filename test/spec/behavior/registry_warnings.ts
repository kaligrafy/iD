import { actionChangeTags, actionDeleteNode, actionMoveNode } from '../../../modules/actions';
import { behaviorAddressPoints, performMoves } from '../../../modules/behavior/address_points';
import { isSectorComplete, warnedLoc, warningsLeft } from '../../../modules/behavior/registry_warnings';
import { roundedLoc } from '../../../modules/core/registry_doors';
import type { Sector, Warning } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

type SettleCase = { description: string; warning: Warning; settle: () => void; isLeft?: boolean };

describe('behavior/registry_warnings', () => {
    /** Center of the lot beside the one of the unit, where its address is */
    const BESIDE = metersFrom(FAKE_LOC, 20, 0);
    /** Center of the lot of the same owner, on the other side of the one of the unit */
    const SECOND = metersFrom(FAKE_LOC, -20, 0);
    const RQA = fakeWarning({ loc: BESIDE });
    const OSM = fakeWarning({ source: 'osm', ids: ['node/1'], loc: BESIDE });
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(warnings: Warning[], sector: Partial<Sector> = {}) {
        map = await addressMap({
            lots: [fakeLot(), fakeLot({ number: '2', loc: BESIDE }), fakeLot({ number: '3', loc: SECOND, owners: fakeLot().owners })],
            units: [fakeUnit({ aligned: true })],
            rqaPoints: [fakeRqaPoint({ loc: BESIDE })]
        }, fakeSector(sector), warnings);
        behaviorAddressPoints(map.context)();
        map.addNode(BESIDE, { 'addr:housenumber': '12' }, 'n1');
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(map.service.warnings.list()).toEqual(warnings));
    }

    afterEach(() => { map.remove(); });

    const units = () => map.service.getError('unit-1')!.units;
    /** In a function: iD would animate the move of a node alone */
    const moveNode = (loc: Vec2) => {
        map.context.perform((graph) => actionMoveNode('n1', loc)(graph), 'move');
    };
    const rqaPoints = () => map.service.rqaPoints(map.context.map().extent());

    it.each<SettleCase>([
        {
            description: 'settled by its RQA point placed with the unit',
            warning: RQA,
            settle: () => performMoves(map.context, map.service.movesTo({ units: units(), rqaPoints: rqaPoints() }, FAKE_LOC))
        },
        {
            description: 'settled by the unit placed in the lot of the address',
            warning: RQA,
            settle: () => performMoves(map.context, map.service.movesTo({ units: units(), rqaPoints: [] }, BESIDE))
        },
        {
            description: 'settled by its OSM node moved in the lot of the unit',
            warning: OSM,
            settle: () => moveNode(metersFrom(FAKE_LOC, 5, 0))
        },
        {
            description: 'settled by its OSM node moved in the second lot of the unit',
            warning: OSM,
            settle: () => moveNode(SECOND)
        },
        {
            description: 'settled by its OSM node deleted',
            warning: OSM,
            settle: () => { map.context.perform(actionDeleteNode('n1'), 'delete'); }
        },
        {
            description: 'settled by its OSM node with another number',
            warning: OSM,
            settle: () => { map.context.perform(actionChangeTags('n1', { 'addr:housenumber': '14' }), 'tags'); }
        },
        {
            description: 'left with its OSM node moved in the same lot',
            warning: OSM,
            settle: () => moveNode(metersFrom(BESIDE, 5, 0)),
            isLeft: true
        }
    ])('is $description, until it is undone', async ({ warning, settle, isLeft = false }) => {
        await start([warning]);
        expect(warningsLeft(map.context)).toEqual([warning]);
        settle();
        expect(warningsLeft(map.context)).toEqual(isLeft ? [warning] : []);
        map.context.undo();
        expect(warningsLeft(map.context)).toEqual([warning]);
    });

    it.each<{ description: string; warning: Warning; isLoaded?: boolean; expected: Vec2 | undefined }>([
        { description: 'where its RQA point is', warning: { ...RQA, lon: 0, lat: 0 }, expected: roundedLoc(BESIDE) },
        { description: 'where the API has it when its RQA point is not loaded', warning: { ...RQA, ids: ['z'] }, expected: BESIDE },
        { description: 'where its OSM node is', warning: { ...OSM, lon: 0, lat: 0 }, expected: BESIDE },
        {
            description: 'where the API has it when its OSM node is not loaded',
            warning: { ...OSM, ids: ['node/9'] },
            isLoaded: false,
            expected: BESIDE
        },
        { description: 'nowhere when its OSM node no longer exists', warning: { ...OSM, ids: ['node/9'] }, expected: undefined }
    ])('is $description', async ({ warning, isLoaded = true, expected }) => {
        await start([]);
        map.isDataLoaded.mockReturnValue(isLoaded);
        expect(warnedLoc(map.context, warning)).toEqual(expected);
    });

    it('is left when its unit is not loaded', async () => {
        const warning = { ...RQA, unitId: 'z' };
        await start([warning]);
        expect(warningsLeft(map.context)).toEqual([warning]);
    });

    describe('isSectorComplete', () => {
        const TO_ALIGN: Sector['units'] = [['z', ...metersFrom(FAKE_LOC, 0, 40)]];

        it.each<{ description: string; warnings: Warning[]; units?: Sector['units']; expected: boolean }>([
            { description: 'everything aligned and no warning', warnings: [], expected: true },
            { description: 'a warning', warnings: [RQA], expected: false },
            { description: 'a unit to align', warnings: [], units: TO_ALIGN, expected: false }
        ])('$expected with $description', async ({ warnings, units: toAlign = [], expected }) => {
            await start(warnings, { units: toAlign });
            expect(isSectorComplete(map.context)).toBe(expected);
        });

        it.each([
            { description: 'refused', answer: () => ({ status: 'error', error: 'down' }) },
            { description: 'not received yet', answer: () => new Promise(() => {}) }
        ])('false with the warnings $description', async ({ answer }) => {
            await start([]);
            const { answer: answerOthers } = map.socket;
            map.socket.answer = (event, arg) => (
                event === 'propertyRegistry.warnings' ? answer() : answerOthers(event, arg)
            );
            await map.service.sector.choose('Secteur A');
            await new Promise((resolve) => { window.setTimeout(resolve); });
            expect(map.service.warnings.list()).toBeNull();
            expect(isSectorComplete(map.context)).toBe(false);
        });

        it('false without sector', async () => {
            await start([]);
            vi.spyOn(map.service.sector, 'current').mockReturnValue(null);
            expect(isSectorComplete(map.context)).toBe(false);
        });
    });
});
