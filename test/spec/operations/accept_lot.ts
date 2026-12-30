import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { warningsLeft } from '../../../modules/behavior/registry_warnings';
import { t } from '../../../modules/core/localizer';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

describe('operations/accept_lot', () => {
    /** Places of the RQA and OSM addresses of the unit, in the lot beside its own, and one without anything */
    const BESIDE = metersFrom(FAKE_LOC, 20, 0);
    const OSM_LOC = metersFrom(FAKE_LOC, 27, 0);
    const ELSEWHERE = metersFrom(FAKE_LOC, 0, 25);
    const RQA = fakeWarning({ loc: BESIDE });
    const OSM = fakeWarning({ source: 'osm', ids: ['node/1'], loc: OSM_LOC });
    const OTHER_UNIT = fakeWarning({ ids: ['rqa-2'], loc: metersFrom(FAKE_LOC, 60, 0), unitId: 'z' });
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start() {
        const warnings = [RQA, OSM, OTHER_UNIT];
        map = await addressMap({
            lots: [fakeLot(), fakeLot({ number: '2', loc: BESIDE })],
            units: [fakeUnit({ aligned: true })],
            rqaPoints: [fakeRqaPoint({ loc: BESIDE })]
        }, fakeSector(), warnings);
        behaviorAddressPoints(map.context)();
        map.addNode(OSM_LOC, { 'addr:housenumber': '12' }, 'n1');
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(map.service.warnings.list()).toEqual(warnings));
    }

    beforeEach(start);
    afterEach(() => { map.remove(); });

    /** The operation in the menu of a right click at a location */
    const operationAt = (loc: Vec2) => editMenuOperations(map.context, map.context.projection(loc)).find(({ id }) => id === 'accept_lot');
    const selectUnit = () => { map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any); };
    const selectNode = () => { map.context.enter(modeSelect(map.context, ['n1']) as any); };

    it.each([
        { description: 'the registry unit of the addresses', select: selectUnit, loc: FAKE_LOC, accepted: [RQA, OSM] },
        { description: 'the OSM address to check', select: selectNode, loc: OSM_LOC, accepted: [OSM] },
        { description: 'the ring of the RQA address, nothing being selected', select: () => {}, loc: metersFrom(BESIDE, 1, 1), accepted: [RQA] }
    ])('accepts the addresses to check from $description, not the others', async ({ select, loc, accepted }) => {
        select();
        const operation = operationAt(loc)!;
        const { answer } = map.socket;
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.checkWarning' ? { status: 'ok', result: null } : answer(event, arg)
        );
        map.socket.requests = [];
        operation();
        await vi.waitFor(() => expect(warningsLeft(map.context)).toEqual([RQA, OSM, OTHER_UNIT].filter((warning) => !accepted.includes(warning))));
        expect(map.socket.requests.filter(({ event }) => event === 'propertyRegistry.checkWarning').map(({ arg }) => arg))
            .toEqual(accepted.map(({ kind, source, ids }) => ({ kind, source, ids, checked: true })));
        expect(operationAt(loc)).toBeUndefined();
    });

    it('is the first one, with its name, without the street-level imageries', () => {
        const [first, ...others] = editMenuOperations(map.context, map.context.projection(BESIDE));
        expect(first.id).toBe('accept_lot');
        expect(first.hasLabel).toBe(true);
        const [title, text] = [first.title, first.tooltip()].map((render) => map.container.append('p').call(render).text());
        expect(title).toBe('Accept the other lot');
        expect(text).toBe('Keep this address in a lot other than the one of its unit: it is no longer to check.');
        expect(others.filter(({ id }) => id.startsWith('street_level_'))).toEqual([]);
    });

    it('is not there elsewhere on the map', () => {
        expect(operationAt(ELSEWHERE)).toBeUndefined();
    });

    it('is not there with several OSM elements selected', () => {
        map.addNode(ELSEWHERE, {}, 'n2');
        map.context.enter(modeSelect(map.context, ['n1', 'n2']) as any);
        expect(operationAt(ELSEWHERE)).toBeUndefined();
    });

    it('is not there when the layer is hidden', () => {
        map.context.layers().layer('address-validation').enabled(false);
        expect(operationAt(BESIDE)).toBeUndefined();
    });

    it('tells when it fails, the addresses being still to check', async () => {
        const { answer } = map.socket;
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.checkWarning' ? { status: 'error', error: 'read only' } : answer(event, arg)
        );
        operationAt(BESIDE)!();
        await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.warning.check_failed', { error: 'read only' })));
        expect(warningsLeft(map.context)).toEqual([RQA, OSM, OTHER_UNIT]);
    });
});
