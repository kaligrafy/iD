import { actionMoveNode } from '../../../modules/actions/move_node';
import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { addressChoices, createAddress, groupAddresses, rqaPointChoices, separateAddresses, type AddressChoices } from '../../../modules/behavior/address_groups';
import { decidedPlaceOfDoor, decisionChoices } from '../../../modules/behavior/decisions';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { geoSphericalDistance } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmRelation, osmWay, type NodeId, type osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeArea, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/address_groups', () => {
    const at = (east: number, north: number) => metersFrom(FAKE_LOC, east, north);
    const NEXT_LOT = at(20, 0);
    const PLACE = { 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval' };
    const tagsOf = (housenumber: string, tags: Tags = {}): Tags => ({ 'addr:housenumber': housenumber, ...PLACE, ...tags });
    const unit = (id: string, civic = '12', properties: Parameters<typeof fakeUnit>[0] = {}) => (
        fakeUnit({ id, civic, aligned: true, addresses: [fakeAddress(`${civic} Rue A`)], ...properties })
    );
    const rqa = (civic: string, properties: Parameters<typeof fakeRqaPoint>[0] = {}) => fakeRqaPoint({
        ids: [`rqa-${civic}`], loc: at(5, 5), civic, address: fakeAddress(`${civic} Rue A`), osmTags: tagsOf(civic), unitCount: 0, ...properties
    });
    /** RQA address of another street, at the point of the unit */
    const OTHER_STREET = rqa('1250', {
        loc: FAKE_LOC, address: fakeAddress('1250 Rue B', { sources: ['RQA'] }), osmTags: tagsOf('1250', { 'addr:street': 'Rue B' })
    });
    /** RQA address without unit, with this number of units */
    const rqaWithUnits = (unitCount: number) => rqa('12', { ids: Array.from({ length: unitCount + 1 }, (_, i) => `rqa-${i}`), unitCount });
    let map: Awaited<ReturnType<typeof addressMap>>;

    /** Map with OSM nodes, whose ids are n1, n2, etc. */
    async function start(content: Partial<RegistryTile>, nodes: { loc?: Vec2; tags: Tags }[] = []) {
        map = await addressMap({ lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT_LOT })], units: [unit('a')], ...content });
        nodes.forEach(({ loc = FAKE_LOC, tags }, i) => { map.addNode(loc, tags, `n${i + 1}`); });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    const choices = (ids: string[] = [], unitId: string | null = ids.length ? null : 'a') => addressChoices(
        map.context,
        ids.map((id) => map.context.entity(id as NodeId)),
        unitId ? map.service.getError(unitId)!.units : []
    );
    /** All the addresses of OSM, with their location from the unit in tenths of a metre, to the east and to the north */
    const nodes = () => (map.context.history().intersects(new iD.geoExtent(at(-50, -50), at(50, 50))) as osmNode[])
        .filter(({ tags }) => tags['addr:housenumber'])
        .sort((a, b) => a.tags['addr:housenumber'].localeCompare(b.tags['addr:housenumber'], undefined, { numeric: true }));
    const numbers = () => nodes().map(({ tags }) => tags['addr:housenumber']);
    const distances = () => nodes().map(({ loc }) => Math.round(geoSphericalDistance(loc, FAKE_LOC) * 10) / 10);

    const summary = (found: AddressChoices | undefined) => found && {
        ...(found.missing.length > 0 && { missing: found.missing.map(({ civic }) => civic) }),
        ...(found.isCreation && { isCreation: true }),
        ...(found.separate && { separate: found.separate }),
        ...(found.group && { group: found.group }),
        ...(found.hasOtherPostcode && { hasOtherPostcode: true })
    };

    type ChoicesCase = {
        description: string;
        content: Partial<RegistryTile>;
        nodes?: { loc?: Vec2; tags: Tags }[];
        selected?: string[];
        expected: ReturnType<typeof summary>;
    };
    it.each<ChoicesCase>([
        { description: 'one address is missing in OSM', content: { rqaPoints: [rqa('12')] }, expected: { missing: ['12'], isCreation: true } },
        {
            description: 'the address is only on a shop',
            content: { rqaPoints: [rqa('12')] },
            nodes: [{ loc: at(6, 0), tags: tagsOf('12', { shop: 'yes' }) }],
            expected: { missing: ['12'], isCreation: true }
        },
        {
            description: 'an address with units is missing',
            content: { rqaPoints: [rqaWithUnits(3)] },
            expected: { missing: ['12'], isCreation: true, separate: 'units' }
        },
        {
            description: 'suffixes are missing',
            content: { rqaPoints: ['12', '12A', '12B'].map((civic) => rqa(civic)) },
            expected: { missing: ['12', '12A', '12B'], separate: 'suffixes', group: 'suffixes' }
        },
        {
            description: 'civic numbers are missing',
            content: { rqaPoints: ['12', '14'].map((civic) => rqa(civic)) },
            expected: { missing: ['12', '14'], separate: 'numbers', group: 'numbers' }
        },
        {
            description: 'suffixes and civic numbers are missing',
            content: { rqaPoints: ['12', '12A', '14'].map((civic) => rqa(civic)) },
            expected: { missing: ['12', '12A', '14'], separate: 'addresses', group: 'addresses' }
        },
        {
            description: 'the missing addresses are on two postal codes: they cannot be on the same node',
            content: { rqaPoints: [rqa('12'), rqa('14', { osmTags: tagsOf('14', { 'addr:postcode': 'H7X 1A2' }) })] },
            expected: { missing: ['12', '14'], separate: 'numbers', hasOtherPostcode: true }
        },
        {
            description: 'the selected nodes are on two postal codes',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: at(3, 0), tags: tagsOf('14', { 'addr:postcode': 'H7X 1A2' }) }],
            selected: ['n1', 'n2'],
            expected: { hasOtherPostcode: true }
        },
        {
            description: 'one of the selected nodes has no postal code',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: at(3, 0), tags: { 'addr:housenumber': '14', 'addr:street': 'Rue A' } }],
            selected: ['n1', 'n2'],
            expected: { group: 'numbers' }
        },
        {
            description: 'the missing addresses are on two streets and two postal codes: the postal code is not all that differs',
            content: { rqaPoints: [rqa('12'), rqa('14', { osmTags: tagsOf('14', { 'addr:street': 'Rue B', 'addr:postcode': 'H7X 1A2' }) })] },
            expected: { missing: ['12', '14'], separate: 'numbers' }
        },
        {
            description: 'another street has an RQA address at the same point',
            content: { rqaPoints: [rqa('12', { loc: FAKE_LOC }), OTHER_STREET] },
            nodes: [{ tags: tagsOf('12') }],
            selected: ['n1'],
            expected: { missing: ['1250'], separate: 'addresses' }
        },
        {
            description: 'another street has an RQA address at the same point, without unit',
            content: { units: [], rqaPoints: [rqa('12', { loc: FAKE_LOC }), OTHER_STREET] },
            nodes: [{ tags: tagsOf('12') }],
            selected: ['n1'],
            expected: { missing: ['1250'], separate: 'addresses' }
        },
        {
            description: 'another street has an ignored RQA address at the same point',
            content: { rqaPoints: [rqa('12', { loc: FAKE_LOC }), { ...OTHER_STREET, remarks: [{ kind: 'ignore', text: 'Does not exist' }] }] },
            nodes: [{ tags: tagsOf('12') }],
            selected: ['n1'],
            expected: undefined
        },
        {
            description: 'the addresses are separated',
            content: { rqaPoints: ['12', '12A'].map((civic) => rqa(civic)) },
            nodes: [{ tags: tagsOf('12') }, { loc: at(1.2, 0), tags: tagsOf('12A') }],
            selected: ['n2'],
            expected: { group: 'suffixes' }
        },
        {
            description: 'the addresses are grouped',
            content: { rqaPoints: ['12', '12A'].map((civic) => rqa(civic)) },
            nodes: [{ tags: tagsOf('12;12A') }],
            selected: ['n1'],
            expected: { separate: 'suffixes' }
        },
        {
            description: 'OSM only has some of them',
            content: { rqaPoints: ['12', '14'].map((civic) => rqa(civic)) },
            nodes: [{ tags: tagsOf('12') }],
            selected: ['n1'],
            expected: { missing: ['14'], separate: 'numbers', group: 'numbers' }
        },
        {
            description: 'the units are on one node',
            content: { rqaPoints: [rqaWithUnits(1)] },
            nodes: [{ tags: tagsOf('12') }],
            selected: ['n1'],
            expected: { separate: 'units' }
        },
        {
            description: 'the units are separated, on fewer nodes than in the RQA',
            content: { rqaPoints: [rqaWithUnits(3)] },
            nodes: [{ tags: tagsOf('12') }, { loc: at(1.2, 0), tags: tagsOf('12') }],
            selected: ['n1'],
            expected: { group: 'units' }
        },
        {
            description: 'the units and numbers are separated',
            content: { rqaPoints: [rqaWithUnits(2), rqa('14')] },
            nodes: [{ tags: tagsOf('12') }, { loc: at(1.2, 0), tags: tagsOf('12') }, { loc: at(2.4, 0), tags: tagsOf('14') }],
            selected: ['n1'],
            expected: { group: 'addresses' }
        },
        {
            description: 'the address of the entrance of the unit is missing',
            content: { rqaPoints: [rqa('12')] },
            nodes: [{ tags: { entrance: 'main' } }],
            selected: ['n1'],
            expected: { missing: ['12'], isCreation: true }
        },
        {
            description: 'the address of a unit is missing, the one of another building of the lot being too far to be grouped',
            content: { units: [unit('a'), unit('b', '14', { loc: at(6, 0) })], rqaPoints: ['12', '14'].map((civic) => rqa(civic)) },
            nodes: [{ loc: at(6, 0), tags: tagsOf('14') }],
            expected: { missing: ['12'], isCreation: true }
        },
        {
            description: 'an address of the lot which is not the one of the unit is selected',
            content: { rqaPoints: ['12', '12A', '12B'].map((civic) => rqa(civic)) },
            nodes: [{ loc: at(1.2, 0), tags: tagsOf('12A') }],
            selected: ['n1'],
            expected: { missing: ['12', '12B'], separate: 'suffixes', group: 'suffixes' }
        },
        {
            description: 'nodes of the lot are selected, with the corner of a building',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: at(3, 0), tags: tagsOf('14') }, { loc: at(6, 0), tags: tagsOf('16') }, { loc: at(6, 3), tags: {} }],
            selected: ['n1', 'n2', 'n4'],
            expected: { group: 'numbers' }
        }
    ])('are given when $description', async ({ content, nodes: osmNodes, selected, expected }) => {
        await start(content, osmNodes);
        expect(summary(choices(selected))).toEqual(expected);
    });

    it.each<Omit<ChoicesCase, 'expected'>>([
        { description: 'the address without unit is in OSM', content: { rqaPoints: [rqa('12')] }, nodes: [{ tags: tagsOf('12') }], selected: ['n1'] },
        { description: 'the unit is not on its door yet', content: { units: [unit('a', '12', { aligned: null })], rqaPoints: [rqa('12')] } },
        { description: 'the unit is separated from OSM', content: { units: [unit('a', '12', { separated: true })], rqaPoints: [rqa('12')] } },
        { description: 'the unit is postponed', content: { units: [unit('a', '12', { postponed: { reason: null, revalidate: false } })], rqaPoints: [rqa('12')] } },
        { description: 'the RQA does not have the address', content: { rqaPoints: [] } },
        { description: 'the tags of the address are not all known', content: { rqaPoints: [rqa('12', { osmTags: null })] } },
        { description: 'a tower has too many units', content: { rqaPoints: [rqaWithUnits(11)] }, nodes: [{ tags: tagsOf('12') }], selected: ['n1'] },
        {
            description: 'the doors of the units are in two lots',
            content: { rqaPoints: [rqaWithUnits(2)] },
            nodes: [{ tags: tagsOf('12') }, { loc: NEXT_LOT, tags: tagsOf('12') }],
            selected: ['n1']
        },
        {
            description: 'the selected nodes are in two lots',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: NEXT_LOT, tags: tagsOf('14') }],
            selected: ['n1', 'n2']
        },
        {
            description: 'the selected nodes are on two streets',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: at(3, 0), tags: tagsOf('12', { 'addr:street': 'Rue B' }) }],
            selected: ['n1', 'n2']
        },
        {
            description: 'their numbers are too long for a tag',
            content: { rqaPoints: [] },
            nodes: Array.from({ length: 52 }, (_, i) => ({ loc: at(0, i / 10), tags: tagsOf(`${1000 + 2 * i}`) })),
            selected: ['n1']
        },
        {
            description: 'only one of the selected nodes is an address',
            content: {},
            nodes: [{ tags: tagsOf('12') }, { loc: at(3, 0), tags: tagsOf('14', { shop: 'yes' }) }],
            selected: ['n1', 'n2']
        }
    ])('are none when $description', async ({ content, nodes: osmNodes, selected }) => {
        await start(content, osmNodes);
        expect(summary(choices(selected))).toEqual(undefined);
    });

    it('createAddress makes one node, whatever the number of units, and selects it', async () => {
        await start({ rqaPoints: [rqaWithUnits(3)] });
        createAddress(map.context, choices()!);
        expect(nodes().map(({ loc, tags }) => ({ loc, tags }))).toEqual([{ loc: FAKE_LOC, tags: tagsOf('12') }]);
        expect(map.context.selectedIDs()).toEqual([nodes()[0].id]);
    });

    it('createAddress gives the address to the entrance of the unit', async () => {
        await start({ rqaPoints: [rqa('12')] }, [{ tags: { entrance: 'main' } }]);
        createAddress(map.context, choices(['n1'])!);
        expect(nodes().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: tagsOf('12', { entrance: 'main' }) }]);
    });

    it.each([
        { description: 'on the entrance of the unit', nodes: [{ tags: { entrance: 'main' } }], selected: ['n1'], expected: { missing: ['12'], isCreation: true } },
        { description: 'on a unit without entrance', nodes: [], selected: [], expected: undefined },
        {
            description: 'on the entrance of the unit, another node having it',
            nodes: [{ tags: { entrance: 'main' } }, { loc: at(6, 0), tags: tagsOf('12') }],
            selected: ['n1'],
            expected: undefined
        },
        { description: 'on another entrance', nodes: [{ loc: at(6, 0), tags: { entrance: 'main' } }], selected: ['n1'], expected: undefined }
    ])('an address that only an area has, e.g. a park, can be created $description', async ({ nodes: osmNodes, selected, expected }) => {
        await start({ rqaPoints: [rqa('12')] }, osmNodes);
        map.context.history().merge(fakeArea(FAKE_LOC, 40, tagsOf('12', { leisure: 'park' })));
        expect(summary(choices(selected))).toEqual(expected);
        if (!expected) return;
        createAddress(map.context, choices(selected)!);
        expect(map.context.entity('n1' as NodeId).tags).toEqual(tagsOf('12', { entrance: 'main' }));
        expect(choices(selected)).toBeUndefined();
    });

    describe('an address that a building has', () => {
        const HOUSE = { building: 'house' };
        const building = () => map.context.entity('w1').tags;
        const addBuilding = (tags: Tags) => { map.context.history().merge(fakeArea(at(3, -3), 8, { ...HOUSE, ...tags })); };

        it.each([
            { description: 'a new node', osmNodes: [], selected: [], entrance: {} as Tags },
            { description: 'the entrance of the unit', osmNodes: [{ tags: { entrance: 'main' } }], selected: ['n1'], entrance: { entrance: 'main' } }
        ])('is moved to $description with its other tags, in one step to undo', async ({ osmNodes, selected, entrance }) => {
            await start({ rqaPoints: [rqa('12')] }, osmNodes);
            addBuilding({ 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:flats': '1-2' });
            const before = building();
            expect(summary(choices(selected))).toEqual({ missing: ['12'], isCreation: true });
            createAddress(map.context, choices(selected)!);
            expect(building()).toEqual({ ...HOUSE, area: 'yes' });
            expect(nodes().map(({ loc, tags }) => ({ loc, tags }))).toEqual([{ loc: FAKE_LOC, tags: tagsOf('12', { 'addr:flats': '1-2', ...entrance }) }]);
            map.context.undo();
            expect(building()).toEqual(before);
        });

        it('leaves the other numbers on the building', async () => {
            await start({ rqaPoints: [rqa('12')] });
            addBuilding(tagsOf('10;12'));
            createAddress(map.context, choices()!);
            expect(building()['addr:housenumber']).toBe('10');
            expect(numbers()).toEqual(['10', '12']);
        });

        it.each([
            { description: 'separated', perform: separateAddresses, expected: ['12', '12A'] },
            { description: 'grouped', perform: groupAddresses, expected: ['12;12A'] }
        ])('is removed from it when its suffixes are $description', async ({ perform, expected }) => {
            await start({ rqaPoints: [rqa('12'), rqa('12A')] });
            addBuilding(tagsOf('12;12A'));
            perform(map.context, choices()!);
            expect(building()['addr:housenumber']).toBeUndefined();
            expect(numbers()).toEqual(expected);
        });

        it('is moved where an RQA point without unit is', async () => {
            await start({ units: [], rqaPoints: [rqa('14', { loc: at(1, 1) })] });
            addBuilding(tagsOf('14'));
            createAddress(map.context, rqaPointChoices(map.context, map.service.getError('rqa-14')!.rqaPoint!)!);
            expect(building()['addr:housenumber']).toBeUndefined();
            expect(nodes().map(({ loc }) => isSamePoint(loc, at(1, 1)))).toEqual([true]);
        });

        it('is not moved when a node has it too, nor before the unit is on its door', async () => {
            await start({ rqaPoints: [rqa('12')] }, [{ loc: at(6, 0), tags: tagsOf('12') }]);
            addBuilding(tagsOf('12'));
            expect(choices()).toBeUndefined();
            map.remove();
            await start({ units: [unit('a', '12', { aligned: false })], rqaPoints: [rqa('12')] });
            addBuilding(tagsOf('12'));
            expect(choices()).toBeUndefined();
        });
    });

    describe('rqaPointChoices', () => {
        const POINT = at(5, 5);
        const ofPoint = () => rqaPointChoices(map.context, map.service.getError('rqa-14')!.rqaPoint!);

        it.each([
            { description: 'on a new node, without anything there', entrance: undefined },
            { description: 'on the entrance which is there', entrance: 'yes' }
        ])('create the address of an RQA point without unit $description', async ({ entrance }) => {
            await start({ units: [], rqaPoints: [rqa('14'), rqa('16', { loc: at(5, 7) })] }, entrance ? [{ loc: POINT, tags: { entrance } }] : []);
            expect(summary(ofPoint())).toEqual({ missing: ['14'], isCreation: true });
            createAddress(map.context, ofPoint()!);
            const [node, ...others] = nodes();
            expect(others).toEqual([]);
            expect(node.tags).toEqual({ ...tagsOf('14'), ...(entrance && { entrance }) });
            expect(isSamePoint(node.loc, POINT)).toBe(true);
            expect(map.context.selectedIDs()).toEqual([node.id]);
            expect(map.service.pendingCount()).toBe(0);
            expect(decisionChoices(decidedPlaceOfDoor(map.context, node))).toContain('approximate');
            expect(ofPoint()).toBeUndefined();
            map.context.undo();
            expect(nodes()).toEqual([]);
        });

        it.each<{ description: string; properties?: Parameters<typeof fakeRqaPoint>[0]; node?: { loc?: Vec2; tags: Tags }; isLoaded?: boolean }>([
            { description: 'the address is in OSM around', node: { loc: at(22, 0), tags: tagsOf('14') } },
            { description: 'the door there has another address', node: { loc: POINT, tags: tagsOf('18') } },
            { description: 'it is postponed', properties: { postponed: { reason: null, revalidate: false } } },
            { description: 'it is ignored', properties: { remarks: [{ kind: 'ignore', text: 'N’existe pas' }] } },
            { description: 'its tags are not known', properties: { osmTags: null } },
            { description: 'the OSM data is not loaded', isLoaded: false }
        ])('do not create it when $description', async ({ properties, node, isLoaded = true }) => {
            await start({ units: [], rqaPoints: [rqa('14', properties)] }, node ? [node] : []);
            map.isDataLoaded.mockReturnValue(isLoaded);
            expect(ofPoint()).toBeUndefined();
        });
    });

    describe('separateAddresses', () => {
        it.each([
            { description: 'with a unit', units: [unit('a')] },
            { description: 'without unit', units: [] }
        ])('gives its own node to the RQA address of another street at the same point, whose point goes there: $description', async ({ units }) => {
            await start({ units, rqaPoints: [rqa('12', { loc: FAKE_LOC }), OTHER_STREET] }, [{ tags: tagsOf('12') }]);
            separateAddresses(map.context, choices(['n1'])!);
            expect(nodes().map(({ tags }) => tags)).toEqual([tagsOf('12'), OTHER_STREET.osmTags]);
            const [first, other] = nodes();
            expect(first).toMatchObject({ id: 'n1', loc: FAKE_LOC });
            expect(geoSphericalDistance(other.loc, FAKE_LOC)).toBeGreaterThan(1);
            expect(map.rqaPositions()).toEqual({ 'rqa-12': FAKE_LOC, 'rqa-1250': other.loc });
            expect(choices(['n1'])).toBeUndefined();
            map.context.undo();
            expect(numbers()).toEqual(['12']);
            expect(map.rqaPositions()['rqa-1250']).toEqual(FAKE_LOC);
        });

        it('makes one node for each address, the first one where the unit is, and selects it', async () => {
            await start({ rqaPoints: ['12', '12A', '12B'].map((civic) => rqa(civic)) });
            separateAddresses(map.context, choices()!);
            expect(nodes().map(({ tags }) => tags)).toEqual(['12', '12A', '12B'].map((civic) => tagsOf(civic)));
            expect(distances()).toEqual([0, 1.1, 2.2]);
            expect(map.context.selectedIDs()).toEqual([nodes()[0].id]);
            map.context.undo();
            expect(nodes()).toEqual([]);
        });

        it('makes one node for each unit, all with the same tags', async () => {
            await start({ rqaPoints: [rqaWithUnits(3)] });
            separateAddresses(map.context, choices()!);
            expect(nodes().map(({ tags }) => tags)).toEqual(Array.from({ length: 3 }, () => tagsOf('12')));
        });

        it('keeps the node of a group with its first number, and gives its place tags to the others', async () => {
            const content = { units: [unit('a'), unit('b', '14')], rqaPoints: ['12', '14'].map((civic) => rqa(civic)) };
            await start(content, [{ tags: tagsOf('12;14', { 'addr:city': 'Chomedey', note: 'Two doors' }) }]);
            separateAddresses(map.context, choices(['n1'])!);
            expect(nodes().map(({ tags }) => tags)).toEqual([
                tagsOf('12', { 'addr:city': 'Chomedey', note: 'Two doors' }),
                tagsOf('14', { 'addr:city': 'Chomedey' })
            ]);
            expect(nodes()[0]).toMatchObject({ id: 'n1', loc: FAKE_LOC });
            expect(isSamePoint(map.positions().b.loc, nodes()[1].loc)).toBe(true);
            expect(map.positions().a.loc).toEqual(FAKE_LOC);
        });

        it('adds the missing addresses beside the ones of OSM, which stay as they are', async () => {
            await start({ rqaPoints: ['12', '14', '16'].map((civic) => rqa(civic)) }, [{ tags: tagsOf('12') }, { loc: at(0, -1.1), tags: tagsOf('14') }]);
            separateAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12', '14', '16']);
            expect(map.context.history().changes()).toMatchObject({ created: [{ tags: tagsOf('16') }], modified: [], deleted: [] });
            expect(distances()).toEqual([0, 1.1, 2.2]);
        });

        it('puts the missing address of the unit where it is, when another address of the lot is selected', async () => {
            await start({ rqaPoints: ['12', '12A', '12B'].map((civic) => rqa(civic)) }, [{ loc: at(5, 0), tags: tagsOf('12A') }]);
            separateAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12', '12A', '12B']);
            expect(distances()).toEqual([0, 5, 1.1]);
            expect(map.positions().a.loc).toEqual(FAKE_LOC);
            expect(map.context.selectedIDs()).toEqual(['n1']);
        });

        it('keeps the new nodes away from the ones of the selected node', async () => {
            await start({ rqaPoints: ['12', '12A', '12B', '14'].map((civic) => rqa(civic)) }, [{ loc: at(0, -1.1), tags: tagsOf('12A;14') }]);
            separateAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12', '12A', '12B', '14']);
            const locs = nodes().map(({ loc }) => loc);
            const gaps = locs.flatMap((loc, i) => locs.slice(i + 1).map((other) => geoSphericalDistance(loc, other)));
            expect(Math.min(...gaps)).toBeGreaterThan(1);
        });

        it('takes each unit of the registry with the same number to its own node', async () => {
            await start({ units: [unit('a'), unit('b')], rqaPoints: [rqaWithUnits(2)] });
            separateAddresses(map.context, choices()!);
            const { a, b } = map.positions();
            expect(nodes().map(({ loc }) => [a, b].filter((position) => isSamePoint(position.loc, loc)).length)).toEqual([1, 1]);
        });

        it.each([
            { description: 'the north, near its south limit', loc: at(0, 9.5), size: 20, isNorth: true },
            { description: 'the south', loc: FAKE_LOC, size: 20, isNorth: false }
        ])('puts the nodes in the lot: to $description', async ({ loc, size, isNorth }) => {
            await start({ lots: [fakeLot({ loc, size })], rqaPoints: ['12', '14', '16'].map((civic) => rqa(civic)) });
            separateAddresses(map.context, choices()!);
            expect(nodes().slice(1).map(({ loc: [, lat] }) => lat > FAKE_LOC[1])).toEqual([isNorth, isNorth]);
        });
    });

    describe('an address of the unit which the RQA has elsewhere', () => {
        const ELSEWHERE = fakeAddress('2000 Rue B');
        const golf = (properties: Parameters<typeof fakeUnit>[0] = {}) => fakeUnit({
            id: 'a', civic: null, aligned: true, addresses: [fakeAddress('12 Rue A'), ELSEWHERE, fakeAddress('Rue C', { civics: [], street: 'Rue C' })], ...properties
        });
        const ofUnit = () => choices([], 'a');

        it('is separated beside the unit, which stays there, without the one without number', async () => {
            await start({ units: [golf()], rqaPoints: [rqa('12')] }, [{ loc: at(22, 0), tags: tagsOf('12') }]);
            expect(summary(ofUnit())).toEqual({ separate: 'addresses' });
            separateAddresses(map.context, ofUnit()!);
            const [, added] = nodes();
            expect(nodes()).toHaveLength(2);
            expect(added.tags).toEqual({ 'addr:housenumber': '2000', 'addr:street': 'Rue B' });
            expect(distances()).toEqual([22, 1.1]);
            expect(map.context.selectedIDs()).toEqual([added.id]);
            map.context.perform(actionMoveNode(added.id, at(400, 0)), 'move');
            expect(map.positions().a.loc).toEqual(FAKE_LOC);
        });

        it('is separated from the other one on its node, and not from a node without address', async () => {
            await start({ units: [golf()], rqaPoints: [rqa('12')] }, [{ tags: { entrance: 'yes' } }]);
            expect(summary(ofUnit())).toEqual({ missing: ['12'], isCreation: true, separate: 'addresses' });
            separateAddresses(map.context, ofUnit()!);
            expect(nodes().map(({ id, tags }) => [id === 'n1', tags['addr:housenumber']])).toEqual([[true, '12'], [false, '2000']]);
        });

        it('is separated from the entrance of a building in a huge lot, before the OSM data around is loaded', async () => {
            await start({ lots: [fakeLot({ size: 2000 })], units: [golf()], rqaPoints: [rqa('12')] }, [
                { tags: { ...tagsOf('12'), entrance: 'main' } }, { loc: at(-30, 0), tags: {} }, { loc: at(-30, 30), tags: {} }
            ]);
            map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags: { building: 'yes' } })]);
            const load = vi.spyOn(map.context, 'loadTileAtLoc').mockImplementation(() => {});
            map.isDataLoaded.mockImplementation(([, lat]) => lat < at(0, 74)[1]);
            expect(summary(choices(['n1']))).toEqual({ separate: 'addresses' });
            expect(load).toHaveBeenCalledTimes(2);
            separateAddresses(map.context, choices(['n1'])!);
            expect(nodes().map(({ id, tags, loc }) => [id === 'n1', tags['addr:housenumber'], isSamePoint(loc, FAKE_LOC)])).toEqual([
                [true, '12', true], [false, '2000', false]
            ]);
            expect(map.context.entity('n1' as NodeId).tags.entrance).toBe('main');
            expect(map.positions().a.loc).toEqual(FAKE_LOC);
            map.isDataLoaded.mockReturnValue(false);
            expect(choices(['n1'])).toBeUndefined();
        });

        it('is not proposed in a small lot which is not all loaded', async () => {
            await start({ units: [golf()], rqaPoints: [rqa('12')] }, [{ tags: tagsOf('12') }]);
            map.isDataLoaded.mockImplementation(([, lat]) => lat < at(0, 5)[1]);
            expect(choices(['n1'])).toBeUndefined();
        });

        it('is separated from the unit alone in a huge lot, once the OSM data there is loaded', async () => {
            await start({ lots: [fakeLot({ size: 2000 })], units: [golf()], rqaPoints: [rqa('12')] }, [{ loc: at(22, 0), tags: tagsOf('12') }]);
            map.isDataLoaded.mockImplementation(([, lat]) => lat < at(0, 74)[1]);
            expect(summary(ofUnit())).toEqual({ separate: 'addresses' });
            map.isDataLoaded.mockReturnValue(false);
            expect(ofUnit()).toBeUndefined();
        });

        it.each<{ description: string; properties?: Parameters<typeof fakeUnit>[0]; rqaPoints?: RegistryTile['rqaPoints']; node?: Tags }>([
            { description: 'it is in OSM', node: { 'addr:housenumber': '2000', 'addr:street': 'Rue B' } },
            { description: 'the place of its node is confirmed', properties: { remarks: [{ kind: 'confirm_osm_place', text: null }] } },
            { description: 'the unit is not on its door yet', properties: { aligned: null } },
            { description: 'it is the only one of the unit', properties: { addresses: [ELSEWHERE] } },
            {
                description: 'it is ignored',
                rqaPoints: [rqa('2000', { address: ELSEWHERE, remarks: [{ kind: 'ignore', text: 'Does not exist' }] })]
            }
        ])('is not proposed when $description', async ({ properties, rqaPoints = [], node }) => {
            await start(
                { units: [golf(properties)], rqaPoints: [rqa('12'), ...rqaPoints] },
                [{ loc: at(22, 0), tags: tagsOf('12') }, ...(node ? [{ loc: at(30, 0), tags: node }] : [])]
            );
            expect(ofUnit()).toBeUndefined();
        });
    });

    describe('groupAddresses', () => {
        it('makes one node with all the missing addresses', async () => {
            await start({ rqaPoints: ['12', '14'].map((civic) => rqa(civic)) });
            groupAddresses(map.context, choices()!);
            expect(nodes().map(({ tags }) => tags)).toEqual([tagsOf('12;14')]);
            expect(map.context.selectedIDs()).toEqual([nodes()[0].id]);
        });

        it.each([
            { distance: 1.4, expected: ['12;14;16'] },
            { distance: 1.6, expected: ['12', '14', '16'] }
        ])('groups the nodes at $distance m from the next one: $expected', async ({ distance, expected }) => {
            await start({ rqaPoints: [] }, ['12', '14', '16'].map((civic, i) => ({ loc: at(i * distance, 0), tags: tagsOf(civic) })));
            const found = choices(['n1']);
            if (found) groupAddresses(map.context, found);
            expect(numbers()).toEqual(expected);
        });

        it('puts the selected nodes at their center, where their units go, and keeps the others', async () => {
            const units = [unit('a'), unit('b', '14', { loc: at(4, 0) }), unit('c', '16', { loc: at(8, 0) })];
            await start({ units, rqaPoints: [] }, [
                { loc: at(4, 0), tags: tagsOf('14', { 'addr:flats': '1' }) },
                { tags: tagsOf('12', { 'addr:flats': '2', note: 'Blue door' }) },
                { loc: at(8, 0), tags: tagsOf('16') }
            ]);
            groupAddresses(map.context, choices(['n1', 'n2'])!);
            expect(nodes().map(({ id, tags }) => ({ id, tags }))).toEqual([
                { id: 'n1', tags: tagsOf('12;14', { 'addr:flats': '1;2', note: 'Blue door' }) },
                { id: 'n3', tags: tagsOf('16') }
            ]);
            expect(distances()).toEqual([2, 8]);
            const { a, b, c } = map.positions();
            expect([a, b].map(({ loc }) => isSamePoint(loc, nodes()[0].loc))).toEqual([true, true]);
            expect(isSamePoint(c.loc, at(8, 0))).toBe(true);
            expect(map.context.selectedIDs()).toEqual(['n1']);

            map.context.undo();
            expect(numbers()).toEqual(['12', '14', '16']);
            expect(isSamePoint(map.positions().b.loc, at(4, 0))).toBe(true);
        });

        it('gives them to the entrance of the unit, which has no address yet', async () => {
            await start({ rqaPoints: ['12', '14'].map((civic) => rqa(civic)) }, [{ tags: { entrance: 'yes' } }]);
            groupAddresses(map.context, choices(['n1'])!);
            expect(nodes().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: tagsOf('12;14', { entrance: 'yes' }) }]);
        });

        it.each([
            { description: 'separated from OSM', properties: { separated: true } },
            { description: 'not on its door yet', properties: { aligned: null } }
        ])('leaves the unit $description where it is', async ({ properties }) => {
            await start({ units: [unit('a', '12', properties)], rqaPoints: [] }, ['12', '14'].map((civic, i) => ({ loc: at(5, i * 1.2), tags: tagsOf(civic) })));
            groupAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12;14']);
            expect(map.positions().a).toEqual({ loc: FAKE_LOC, aligned: properties.separated ? true : null });
        });

        it('takes the unit to another address of its lot with its missing one, not a unit without any of them', async () => {
            await start({ rqaPoints: ['12', '12A'].map((civic) => rqa(civic)) }, [{ loc: at(1.2, 0), tags: tagsOf('12A') }]);
            groupAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12;12A']);
            expect(isSamePoint(map.positions().a.loc, at(1.2, 0))).toBe(true);
            map.remove();

            await start({ units: [unit('a', '10')], rqaPoints: [] }, ['12', '14'].map((civic, i) => ({ loc: at(5, i * 1.2), tags: tagsOf(civic) })));
            groupAddresses(map.context, choices(['n1'])!);
            expect(numbers()).toEqual(['12;14']);
            expect(map.positions().a.loc).toEqual(FAKE_LOC);
        });

        it('puts them on the entrance, which does not move, and takes the address off the other entrances', async () => {
            await start({ rqaPoints: [] }, [
                { tags: tagsOf('12') },
                { loc: at(4, 0), tags: tagsOf('14', { entrance: 'main' }) },
                { loc: at(8, 0), tags: tagsOf('16', { entrance: 'yes' }) }
            ]);
            groupAddresses(map.context, choices(['n1', 'n2', 'n3'])!);
            expect(nodes().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n2', tags: tagsOf('12;14;16', { entrance: 'main' }) }]);
            expect(map.context.hasEntity('n1')).toBeUndefined();
            expect(map.context.entity('n3').tags).toEqual({ entrance: 'yes' });
            expect(isSamePoint(map.positions().a.loc, at(4, 0))).toBe(true);
        });

        it('gives the unit of a range, the postal code of the missing address and no address to a node in a relation', async () => {
            const units = [unit('a', '12', { civic: null, addresses: [fakeAddress('12 - 16 Rue A', { street: 'Rue A', civics: ['12', '16'] })] })];
            const street = { 'addr:street': 'Rue A' };
            await start({ units, rqaPoints: ['12', '14', '16'].map((civic) => rqa(civic)) }, [
                { loc: at(1.2, 0), tags: { 'addr:housenumber': '14', ...street } },
                { loc: at(2.4, 0), tags: { 'addr:housenumber': '16', ...street } }
            ]);
            map.context.history().merge([new osmRelation({ id: 'r1', members: [{ id: 'n2', type: 'node', role: '' }], tags: { type: 'site' } })]);
            groupAddresses(map.context, choices(['n1'])!);
            expect(nodes().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: tagsOf('12;14;16') }]);
            expect(map.context.entity('n2').tags).toEqual({});
            expect(isSamePoint(map.positions().a.loc, nodes()[0].loc)).toBe(true);
        });

        it('keeps the building with the corner of one of them', async () => {
            await start({ rqaPoints: [] }, [{ tags: tagsOf('12') }, { loc: at(4, 0), tags: tagsOf('14') }, { loc: at(4, 4), tags: {} }]);
            map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n2', 'n3', 'n2'], tags: { building: 'yes' } })]);
            groupAddresses(map.context, choices(['n1', 'n2'])!);
            expect(nodes().map(({ id, loc, tags }) => ({ id, loc, tags }))).toEqual([{ id: 'n2', loc: at(4, 0), tags: tagsOf('12;14') }]);
            expect(map.context.entity('w1').nodes).toEqual(['n2', 'n3', 'n2']);
        });

        it('is undone by separating them again, and the other way', async () => {
            await start({ rqaPoints: ['12', '12A'].map((civic) => rqa(civic)) });
            separateAddresses(map.context, choices()!);
            groupAddresses(map.context, choices([nodes()[1].id])!);
            expect(numbers()).toEqual(['12;12A']);
            expect(summary(choices([nodes()[0].id]))).toEqual({ separate: 'suffixes' });
            separateAddresses(map.context, choices([nodes()[0].id])!);
            expect(numbers()).toEqual(['12', '12A']);
        });
    });
});
