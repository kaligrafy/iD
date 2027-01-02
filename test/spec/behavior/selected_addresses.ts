import { select as d3_select } from 'd3-selection';

import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { behaviorPresetShortcuts } from '../../../modules/behavior/preset_shortcuts';
import { createSelectedAddresses, groupSelectedAddresses, selectedGroups } from '../../../modules/behavior/selected_addresses';
import { selectedPlaces } from '../../../modules/behavior/selected_units';
import { presetShortcuts } from '../../../modules/core/preset_shortcuts';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeSelect } from '../../../modules/modes/select';
import { modeSelectError } from '../../../modules/modes/select_error';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import type { NodeId, osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeArea, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/selected_addresses', () => {
    const at = (east: number, north: number) => metersFrom(FAKE_LOC, east, north);
    const NEXT_LOT = at(20, 0);
    const tagsOf = (housenumber: string, tags: Tags = {}): Tags => ({ 'addr:housenumber': housenumber, 'addr:street': 'Rue A', ...tags });
    const unit = (id: string, civic: string, loc: Vec2) => fakeUnit({ id, civic, loc, aligned: true, addresses: [fakeAddress(`${civic} Rue A`)] });
    const rqa = (civic: string, loc: Vec2, tags: Tags = {}) => fakeRqaPoint({
        ids: [`rqa-${civic}`], loc, civic, address: fakeAddress(`${civic} Rue A`), osmTags: tagsOf(civic, tags), unitCount: 0
    });
    /** Two lots with two units each at the same place, whose addresses are not in OSM */
    const TWO_LOTS: Partial<RegistryTile> = {
        units: [unit('a', '12', FAKE_LOC), unit('b', '14', FAKE_LOC), unit('c', '20', NEXT_LOT), unit('d', '22', NEXT_LOT)],
        rqaPoints: [rqa('12', FAKE_LOC), rqa('14', FAKE_LOC), rqa('20', NEXT_LOT), rqa('22', NEXT_LOT)]
    };
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile>, nodes: { loc: Vec2; tags: Tags }[] = []) {
        map = await addressMap({ lots: [fakeLot(), fakeLot({ number: '2', loc: NEXT_LOT })], ...content });
        nodes.forEach(({ loc, tags }, i) => { map.addNode(loc, tags, `n${i + 1}`); });
        behaviorAddressPoints(map.context)();
        d3_select(document).call(behaviorPresetShortcuts(map.context) as any);
        map.redraw();
    }

    afterEach(() => {
        d3_select(document).on('.preset-shortcuts', null);
        presetShortcuts.clearAll();
        map.remove();
    });

    /** Draw a lasso around a rectangle, in metres from the first lot */
    function lasso([west, south]: Vec2, [east, north]: Vec2) {
        const corners = [at(west, south), at(east, south), at(east, north), at(west, north)];
        map.mouse('mousedown', corners[0], { shiftKey: true, buttons: 1 });
        for (const corner of corners) map.mouse('mousemove', corner, { shiftKey: true, buttons: 1 });
        map.mouse('mouseup', corners[3], { shiftKey: true });
    }
    const lassoBothLots = () => { lasso([-4, -4], [24, 4]); };

    const numbers = () => (map.context.history().intersects(new iD.geoExtent(at(-50, -50), at(50, 50))) as osmNode[])
        .map(({ tags }) => tags['addr:housenumber']).filter((number) => number).sort();

    it('groups the addresses of the units in a lasso, on one node for each place, as one step to undo', async () => {
        await start(TWO_LOTS);
        lassoBothLots();
        expect(groupSelectedAddresses(map.context)).toBe(true);
        expect(numbers()).toEqual(['12;14', '20;22']);
        expect(map.context.mode()?.id).toBe('browse');
        expect(map.message()).toBe('Address groups made: 2.');
        map.context.undo();
        expect(numbers()).toEqual([]);
    });

    it('moves the addresses of the selected buildings to nodes, except the ones which are not as in the RQA', async () => {
        await start({ units: [unit('a', '12', FAKE_LOC), unit('c', '20', NEXT_LOT)], rqaPoints: [rqa('12', FAKE_LOC), rqa('20', NEXT_LOT, { 'addr:postcode': 'H7X 1A1' })] });
        map.context.history().merge([
            ...fakeArea(FAKE_LOC, 10, tagsOf('12', { building: 'house' })),
            ...fakeArea(NEXT_LOT, 10, tagsOf('20', { building: 'house', 'addr:postcode': 'H7X 1A2' }), 'w2')
        ]);
        lassoBothLots();
        createSelectedAddresses(map.context);
        expect((map.context.history().changes().created as osmNode[]).map(({ tags }) => tags['addr:housenumber'])).toEqual(['12']);
        expect(['w1', 'w2'].map((id) => map.context.entity(id as `w${number}`).tags['addr:housenumber'])).toEqual([undefined, '20']);
    });

    /** One lot with two units at each of three places, as the doors of a row of houses */
    const ROW = [[0, '12', '14'], [6, '16', '18'], [-6, '8', '10']] as [number, string, string][];
    const ROW_OF_PAIRS: Partial<RegistryTile> = {
        units: ROW.flatMap(([east, ...civics]) => civics.map((civic) => unit(`u${civic}`, civic, at(east, 0)))),
        rqaPoints: ROW.flatMap(([east, ...civics]) => civics.map((civic) => rqa(civic, at(east, 0))))
    };

    it('makes one node at each place of the units of a lot, one place after the other', async () => {
        await start(ROW_OF_PAIRS);
        for (const id of ['u12', 'u16', 'u10']) {
            map.context.enter(modeSelectError(map.context, id, 'addressValidation') as any);
            groupSelectedAddresses(map.context);
        }
        expect(numbers()).toEqual(['12;14', '16;18', '8;10']);
    });

    it('makes one node at each place of the units of a lot in a lasso', async () => {
        await start(ROW_OF_PAIRS);
        lasso([-9, -4], [9, 4]);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14', '16;18', '8;10']);
        // They are done: nothing brings them together
        lasso([-9, -4], [9, 4]);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14', '16;18', '8;10']);
    });

    it('groups units whose saved locations only differ by the rounding of their coordinates', async () => {
        const [lon, lat] = FAKE_LOC;
        // As the address API gives them, for two units placed together
        await start({ ...TWO_LOTS, units: [unit('a', '12', FAKE_LOC), unit('b', '14', [lon + 1e-13, lat - 1e-13])] });
        map.context.enter(modeSelectError(map.context, 'a', 'addressValidation') as any);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14']);
    });

    it('groups nodes far from each other when they are selected one by one, not with a lasso', async () => {
        await start({ units: [] }, [{ loc: at(-3, 0), tags: tagsOf('12') }, { loc: at(3, 0), tags: tagsOf('14') }]);
        lasso([-5, -4], [5, 4]);
        expect(selectedGroups(map.context).groups).toEqual([]);
        map.context.enter(modeSelect(map.context, ['n1', 'n2']) as any);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14']);
    });

    it('groups the nodes close to each other in a lasso, and leaves the ones outside', async () => {
        const nodes = [['12', at(0, 0)], ['14', at(1.2, 0)], ['20', NEXT_LOT], ['22', at(21.2, 0)], ['24', at(21.2, 6)]] as [string, Vec2][];
        await start({ units: [] }, nodes.map(([housenumber, loc]) => ({ loc, tags: tagsOf(housenumber) })));
        lassoBothLots();
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14', '20;22', '24']);
    });

    it('leaves addresses with another one close to them out of the lasso', async () => {
        await start({ units: [] }, [
            { loc: at(0, 0), tags: tagsOf('12') },
            { loc: at(1.2, 0), tags: tagsOf('14') },
            { loc: NEXT_LOT, tags: tagsOf('20') },
            { loc: at(20, 1.2), tags: tagsOf('22') }
        ]);
        lasso([-4, -4], [24, 0.6]);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14', '20', '22']);
    });

    it('groups the nodes with the missing addresses of the units in the lasso', async () => {
        await start(TWO_LOTS, [{ loc: FAKE_LOC, tags: tagsOf('12') }]);
        lassoBothLots();
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14', '20;22']);
        expect(map.context.entity('n1').tags['addr:housenumber']).toBe('12;14');
    });

    it('tells how many groups are not made, their postal codes being different', async () => {
        await start({
            ...TWO_LOTS,
            rqaPoints: [
                rqa('12', FAKE_LOC, { 'addr:postcode': 'H7X 1A1' }), rqa('14', FAKE_LOC, { 'addr:postcode': 'H7X 1A2' }),
                rqa('20', NEXT_LOT), rqa('22', NEXT_LOT)
            ]
        });
        lassoBothLots();
        const { groups, blockedCount } = selectedGroups(map.context);
        expect([groups.length, blockedCount]).toEqual([1, 1]);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['20;22']);
        expect(map.message()).toBe('Address groups made: 1. Not grouped, with different postal codes: 1.');
    });

    it.each(['units', 'node'])('groups the only selected place from its %s, then selects its node', async (kind) => {
        await start(TWO_LOTS, kind === 'node' ? [{ loc: FAKE_LOC, tags: tagsOf('12') }] : []);
        const mode: any = kind === 'node' ? modeSelect(map.context, ['n1']) : modeSelectError(map.context, 'a', 'addressValidation');
        map.context.enter(mode);
        groupSelectedAddresses(map.context);
        expect(numbers()).toEqual(['12;14']);
        expect(map.context.selectedIDs().map((id) => map.context.entity(id as NodeId).tags['addr:housenumber'])).toEqual(['12;14']);
    });

    it('tells when nothing can be grouped, and does not apply without selection', async () => {
        await start({ units: [unit('a', '12', FAKE_LOC)] });
        expect(groupSelectedAddresses(map.context)).toBe(false);
        map.context.enter(modeSelectError(map.context, 'a', 'addressValidation') as any);
        expect(groupSelectedAddresses(map.context)).toBe(true);
        expect(map.message()).toBe('No addresses to group in the selection.');
    });

    it('forgets the units of the lasso once something else is selected', async () => {
        await start(TWO_LOTS, [{ loc: at(0, 30), tags: { entrance: 'yes' } }]);
        lassoBothLots();
        expect(selectedGroups(map.context).groups).toHaveLength(2);
        map.context.enter(modeSelect(map.context, ['n1']) as any);
        expect(selectedGroups(map.context).groups).toHaveLength(0);
    });

    describe('Shift+click', () => {
        const select = (id: string) => { map.context.enter(modeSelectError(map.context, id, 'addressValidation') as any); };
        const shiftClick = (loc: Vec2, on?: Element) => { map.click(loc, { on, shiftKey: true }); };
        /** First id of the units of each selected place, and ids of the OSM elements */
        const selection = () => [
            ...(selectedPlaces(map.context) ?? []).map(([{ id }]) => id),
            ...map.context.selectedIDs()
        ];

        it('on units of another lot adds them to the selection without moving anything, then removes them', async () => {
            await start(TWO_LOTS);
            const before = map.positions();
            select('a');
            shiftClick(NEXT_LOT, map.target('c'));
            expect(selection()).toEqual(['a', 'c']);
            // Drawn at once, without moving the map
            expect(map.context.surface().select('.registry-selected').attr('d').match(/M/g)).toHaveLength(2);
            groupSelectedAddresses(map.context);
            expect(numbers()).toEqual(['12;14', '20;22']);
            map.context.undo();

            select('a');
            shiftClick(NEXT_LOT, map.target('c'));
            shiftClick(FAKE_LOC, map.target('a'));
            expect(selection()).toEqual(['c']);
            expect(map.positions()).toEqual(before);
        });

        it('on units of a lot with several places adds them, as nothing can be placed there', async () => {
            await start(ROW_OF_PAIRS);
            const before = map.positions();
            shiftClick(at(0, 0), map.target('u12'));
            shiftClick(at(6, 0), map.target('u16'));
            shiftClick(at(-6, 0), map.target('u10'));
            expect(selection()).toHaveLength(3);
            expect(map.positions()).toEqual(before);
            expect(map.message()).toBe('');
        });

        it('mixes units and OSM nodes, whichever is first', async () => {
            await start({ ...TWO_LOTS, units: TWO_LOTS.units!.slice(0, 2) }, [{ loc: NEXT_LOT, tags: tagsOf('20') }]);
            select('a');
            shiftClick(NEXT_LOT, map.nodeTarget('n1'));
            expect(selection()).toEqual(['a', 'n1']);
            shiftClick(FAKE_LOC, map.target('a'));
            expect(selection()).toEqual(['n1']);
            shiftClick(FAKE_LOC, map.target('a'));
            expect(selection()).toEqual(['a', 'n1']);
            shiftClick(NEXT_LOT, map.nodeTarget('n1'));
            expect(selection()).toEqual(['a']);
        });

        it.each([
            { description: 'another lot', selected: ['a'], loc: at(16, 3) },
            { description: 'the lot of one of several selected places', selected: ['a', 'c'], loc: at(4, 3) }
        ])('on nothing in $description keeps the selection and moves nothing', async ({ selected, loc }) => {
            await start(TWO_LOTS);
            const before = map.positions();
            select('a');
            if (selected.length > 1) shiftClick(NEXT_LOT, map.target('c'));
            shiftClick(loc);
            expect(map.context.selectedErrorID()).toBe('a');
            expect(selectedPlaces(map.context)?.length ?? 1).toBe(selected.length);
            expect(map.positions()).toEqual(before);
            expect(map.message()).toBe('');
        });

        it('in the lot of the selected units places them', async () => {
            await start(TWO_LOTS);
            select('a');
            shiftClick(at(4, 3));
            expect(isSamePoint(map.positions().a.loc, at(4, 3))).toBe(true);
            expect(isSamePoint(map.positions().c.loc, NEXT_LOT)).toBe(true);
        });
    });

    describe('menu of a lasso', () => {
        /** One unit on each lot, whose address is not in OSM */
        const TWO_ADDRESSES: Partial<RegistryTile> = {
            units: [unit('a', '12', FAKE_LOC), unit('c', '20', NEXT_LOT)],
            rqaPoints: [rqa('12', FAKE_LOC), rqa('20', NEXT_LOT)]
        };
        const menu = () => editMenuOperations(map.context, map.context.projection(NEXT_LOT)).filter(({ id }) => id.endsWith('_addresses'));
        const ids = () => menu().map(({ id }) => id);
        const create = () => { menu().find(({ id }) => id === 'create_addresses')(); };
        const rightClick = (loc: Vec2, on?: Element) => {
            vi.spyOn(map.context.ui(), 'showEditMenu').mockImplementation(() => {});
            map.mouse('contextmenu', loc, { on, button: 2 });
        };

        it.each<{ description: string; nodes: { loc: Vec2; tags: Tags }[] }>([
            { description: 'only units', nodes: [] },
            { description: 'units and OSM nodes', nodes: [{ loc: at(10, 0), tags: {} }] }
        ])('stays there with a right click on one of its units, and creates the address of each one: $description', async ({ nodes }) => {
            await start(TWO_ADDRESSES, nodes);
            lassoBothLots();
            map.redraw();
            rightClick(NEXT_LOT, map.target('c'));
            expect(ids()).toEqual(['create_addresses']);
            create();
            expect(numbers()).toEqual(['12', '20']);
            expect(map.message()).toBe('Addresses added to OSM: 2, to send with the changeset. Aligned points still without address: 0.');
            map.context.undo();
            expect(numbers()).toEqual([]);
        });

        it('is only the one of a unit out of the lasso with a right click on it', async () => {
            await start(TWO_ADDRESSES);
            lasso([-4, -4], [4, 4]);
            map.redraw();
            rightClick(NEXT_LOT, map.target('c'));
            create();
            expect(numbers()).toEqual(['20']);
        });

        it('has both actions with several addresses at a place, which are not created', async () => {
            await start({
                units: [unit('a', '12', FAKE_LOC), unit('c', '20', NEXT_LOT), unit('d', '22', NEXT_LOT)],
                rqaPoints: [rqa('12', FAKE_LOC), rqa('20', NEXT_LOT), rqa('22', NEXT_LOT)]
            });
            lassoBothLots();
            expect(ids()).toEqual(['create_addresses', 'group_addresses']);
            create();
            expect(numbers()).toEqual(['12']);
            expect(map.message()).toBe('Addresses added to OSM: 1, to send with the changeset. Aligned points still without address: 1.');
        });

        it('does not create the address that two places have, nor one already in OSM', async () => {
            const row = [unit('a', '12', at(-3, 0)), unit('b', '12', at(3, 0)), unit('c', '20', NEXT_LOT)];
            await start({ ...TWO_ADDRESSES, units: row });
            lassoBothLots();
            create();
            expect(numbers()).toEqual(['20']);
            lassoBothLots();
            expect(ids()).toEqual([]);
        });

        it('gives its address to the selected entrance where the units are', async () => {
            await start(TWO_ADDRESSES, [{ loc: FAKE_LOC, tags: { entrance: 'yes' } }]);
            lassoBothLots();
            create();
            expect(map.context.entity('n1').tags).toEqual({ entrance: 'yes', ...tagsOf('12') });
            expect(numbers()).toEqual(['12', '20']);
        });
    });

    it('marks the units of the lasso on the map', async () => {
        await start(TWO_LOTS);
        lassoBothLots();
        map.redraw();
        const ring = map.context.surface().select('.registry-selected').attr('d');
        expect(ring.match(/M/g)).toHaveLength(2);
    });

    it('runs with the shortcut set by the user', async () => {
        await start(TWO_LOTS);
        presetShortcuts.setShortcut('action/group-addresses', '9');
        lassoBothLots();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: '9', bubbles: true, cancelable: true }));
        await vi.waitFor(() => expect(numbers()).toEqual(['12;14', '20;22']));
    });
});
