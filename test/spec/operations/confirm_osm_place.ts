import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { AddressToProcess, RegistryTile } from '../../../modules/core/registry_types';
import { modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import type { NodeId } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('operations/confirm_osm_place', () => {
    const DOOR = metersFrom(FAKE_LOC, 22, 0);
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    let map: Awaited<ReturnType<typeof addressMap>>;

    afterEach(() => { map.remove(); });

    /** Map with the address in OSM out of its door, which has this problem for the API */
    async function start(content: Partial<RegistryTile>, address: Partial<AddressToProcess> = {}) {
        map = await addressMap(content);
        map.addNode(DOOR, TAGS, 'n1');
        behaviorAddressPoints(map.context)();
        await map.service.sector.follow(FAKE_LOC);
        const { answer } = map.socket;
        const [lon, lat] = FAKE_LOC;
        map.socket.answer = (event, arg) => {
            if (event === 'propertyRegistry.addressesToProcess') {
                return { status: 'ok', result: [{ unitId: 'unit-1', rqaId: null, lon, lat, problem: 'to_correct_in_osm', ...address }] };
            }
            if (event === 'propertyRegistry.decide') {
                const remarks = [{ kind: 'confirm_osm_place', text: null }];
                return { status: 'ok', result: { units: { 'unit-1': { postponed: null, remarks } }, rqa: { 'rqa-1': remarks } } };
            }
            return answer(event, arg);
        };
        await map.service.toProcess.load(map.service.sector.current()!);
    }

    const operation = () => editMenuOperations(map.context, map.context.projection(FAKE_LOC))
        .find(({ id }) => id === 'confirm_osm_place');
    const UNIT = { units: [fakeUnit({ aligned: true })], rqaPoints: [] };
    const RQA_ALONE = { units: [], rqaPoints: [fakeRqaPoint({ ids: ['rqa-1'], loc: DOOR })] };
    const TO_CORRECT_RQA = { unitId: null, rqaId: 'rqa-1' };

    it.each<{ description: string; content: Partial<RegistryTile>; address?: Partial<AddressToProcess>; selected: string; unitIds: string[]; rqaIds: string[] }>([
        { description: 'a unit', content: UNIT, selected: 'unit-1', unitIds: ['unit-1'], rqaIds: [] },
        {
            description: 'an RQA address without unit',
            content: { units: [], rqaPoints: [fakeRqaPoint({ ids: ['rqa-1'] })] },
            address: TO_CORRECT_RQA,
            selected: 'rqa-1',
            unitIds: [],
            rqaIds: ['rqa-1']
        }
    ])('is in the menu of $description until it is confirmed', async ({ content, address, selected, unitIds, rqaIds }) => {
        await start(content, address);
        map.context.enter(modeSelectError(map.context, selected, 'addressValidation') as any);
        map.socket.requests = [];
        operation()();
        await vi.waitFor(() => expect(operation()).toBeUndefined());
        expect(map.socket.requests).toEqual([
            { event: 'propertyRegistry.decide', arg: { unitIds, rqaIds, decision: 'confirm_osm_place', text: null } }
        ]);
        expect(map.context.hasEntity('n1')?.loc).toEqual(DOOR);
    });

    it('is not in the menu of an address with another problem, nor of an OSM node on its door', async () => {
        await start(UNIT, { problem: 'to_validate' });
        map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any);
        expect(operation()).toBeUndefined();
        map.remove();
        await start(RQA_ALONE, TO_CORRECT_RQA);
        map.context.enter(modeSelect(map.context, ['n1' as NodeId]) as any);
        expect(operation()).toBeUndefined();
    });
});
