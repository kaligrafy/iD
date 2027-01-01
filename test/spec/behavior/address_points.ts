import { actionAddEntity } from '../../../modules/actions/add_entity';
import { behaviorAddressPoints, isAligning } from '../../../modules/behavior/address_points';
import { t } from '../../../modules/core/localizer';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile, RegistryUnit, Warning } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeAddPoint, modeSelect } from '../../../modules/modes';
import { osmNode, osmWay, type OsmEntity } from '../../../modules/osm';
import { uiZoom } from '../../../modules/ui/zoom';
import { uiToolSave } from '../../../modules/ui/tools/save';
import { utilDetect } from '../../../modules/util/detect';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

/** Lots of 20 m: with a unit in the center of the map, three units at the same place to the east, units at two places to
 * the north, and none to the west */
const EAST = metersFrom(FAKE_LOC, 40, 0);
const NORTH = metersFrom(FAKE_LOC, 0, 40);
const WEST = metersFrom(FAKE_LOC, -40, 0);
const CONTENT: Partial<RegistryTile> = {
    lots: [fakeLot(), ...[EAST, NORTH, WEST].map((loc, i) => fakeLot({ loc, number: String(i + 2) }))],
    units: [
        fakeUnit({ id: 'a', aligned: false }),
        ...['b', 'c', 'd'].map((id) => fakeUnit({ id, loc: EAST })),
        fakeUnit({ id: 'e', loc: NORTH }),
        fakeUnit({ id: 'f', loc: metersFrom(NORTH, 5, 0) })
    ]
};

/** To the north of the units of the map */
const FAR = metersFrom(FAKE_LOC, 0, 1500);
const SECTOR = fakeSector({ units: [['a', ...FAKE_LOC], ['b', ...EAST], ['e', ...NORTH], ['g', ...FAR]] });

type KeyCase = {
    description: string;
    key: string;
    options?: KeyboardEventInit;
    /** Gives where the key is typed, the page by default */
    prepare?: () => EventTarget | void;
    next: boolean;
    zoom: boolean;
};

type GestureCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void };

describe('behavior/address_points', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = CONTENT, sector = SECTOR, warnings: Warning[] = []) {
        map = await addressMap(content, sector, warnings);
        behaviorAddressPoints(map.context)();
        // Without waiting for the behavior to do it
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(map.service.warnings.list()).not.toBeNull());
        map.socket.requests = [];
        return map.positions();
    }

    afterEach(() => { map.remove(); });

    const shiftClick = (loc: Vec2, options = {}) => map.click(loc, { shiftKey: true, ...options });

    /** Location given by the click, with the decimals of OSM */
    const clicked = (loc: Vec2) => loc.map((degrees) => expect.closeTo(degrees, 6));
    const aligned = (loc: Vec2) => ({ loc: clicked(loc), aligned: true });

    /** Keys with the main modifier of this computer */
    function press(key: string, options: KeyboardEventInit = {}) {
        const isMac = utilDetect().os === 'mac';
        document.dispatchEvent(new KeyboardEvent('keydown', { key, metaKey: isMac, ctrlKey: !isMac, bubbles: true, cancelable: true, ...options }));
    }

    const addNode = (loc: Vec2 = metersFrom(FAKE_LOC, -20, -20)) => {
        const node = new osmNode({ loc, tags: { amenity: 'bench' } });
        map.context.perform(actionAddEntity(node), 'Add a bench');
        return node;
    };

    describe('click on the units of a lot, or on their RQA point', () => {
        const DOOR = metersFrom(FAKE_LOC, 6, 0);
        const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        /** With an RQA point which is drawn, as the texts of the unit do not name its address */
        const startWith = (unit: Partial<RegistryUnit> = {}) => start({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a', ...unit })],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, 0), address: fakeAddress('12 Rue B') })]
        });
        const addDoor = () => { map.addNode(DOOR, ADDRESS, 'n1'); };
        const clickUnit = () => map.click(FAKE_LOC, { on: map.target('a') });
        const selection = () => [map.context.mode()!.id, ...map.context.selectedIDs(), map.context.selectedErrorID()];

        it.each([
            { description: 'the units', click: clickUnit },
            { description: 'their RQA point', click: () => map.click(metersFrom(FAKE_LOC, -5, 0), { on: map.rqaTarget('a') }) }
        ])('selects their OSM address: $description', async ({ click }) => {
            await startWith();
            addDoor();
            click();
            expect(selection()).toEqual(['select', 'n1', null]);
        });

        it('selects their OSM address which is only in iD', async () => {
            await startWith();
            const node = new osmNode({ loc: DOOR, tags: ADDRESS });
            map.context.perform(actionAddEntity(node), 'Add an address');
            clickUnit();
            expect(selection()).toEqual(['select', node.id, null]);
        });

        it('opens the menu of their OSM address with the right button', async () => {
            await startWith();
            addDoor();
            const showMenu = vi.spyOn(map.context.ui(), 'showEditMenu').mockImplementation(() => {});
            const on = map.target('a');
            map.mouse('mousedown', FAKE_LOC, { on, button: 2, buttons: 2 });
            map.mouse('contextmenu', FAKE_LOC, { on, button: 2 });
            map.mouse('mouseup', FAKE_LOC, { on, button: 2 });
            expect(selection()).toEqual(['select', 'n1', null]);
            expect(showMenu).toHaveBeenCalledOnce();
        });

        it.each([
            { description: 'without OSM address', unit: {}, prepare: () => {} },
            { description: 'separated from their OSM address', unit: { separated: true }, prepare: addDoor }
        ])('selects the units $description', async ({ unit, prepare }) => {
            await startWith(unit);
            prepare();
            clickUnit();
            expect(selection()).toEqual(['select-error', 'a']);
        });
    });

    describe('Shift+click', () => {
        it.each([
            { description: 'the unit of the lot', loc: metersFrom(FAKE_LOC, 6, 4), ids: ['a'] },
            { description: 'all the units at the same place in the lot', loc: metersFrom(EAST, -6, 4), ids: ['b', 'c', 'd'] }
        ])('places $description, without request', async ({ loc, ids }) => {
            const before = await start();
            shiftClick(loc);
            expect(map.positions()).toEqual({ ...before, ...Object.fromEntries(ids.map((id) => [id, aligned(loc)])) });
            expect(map.service.pendingCount()).toBe(ids.length);
            expect(map.socket.requests).toEqual([]);
            expect(map.message()).toBe('');
        });

        it('places the RQA point of the lot with the unit, undone with it', async () => {
            await start({ ...CONTENT, rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, 0) })] });
            const before = map.rqaPositions();
            const loc = metersFrom(FAKE_LOC, 6, 4);
            shiftClick(loc);
            expect(map.rqaPositions()).toEqual({ 'rqa-1': clicked(loc) });
            map.context.undo();
            expect(map.rqaPositions()).toEqual(before);
            expect(map.context.history().undoAnnotation()).toBeUndefined();
        });

        it('shows the unit at its place at once', async () => {
            await start();
            const target = () => map.target('a').getAttribute('transform');
            const before = target();
            shiftClick(metersFrom(FAKE_LOC, 6, 4));
            expect(target()).not.toBe(before);
        });

        it.each([
            { blocker: 'outside_lots', loc: metersFrom(FAKE_LOC, 20, 20) },
            { blocker: 'no_unit', loc: WEST },
            { blocker: 'several_places', loc: NORTH }
        ])('moves nothing and tells why: $blocker', async ({ blocker, loc }) => {
            const before = await start();
            shiftClick(loc);
            expect(map.positions()).toEqual(before);
            expect(map.message()).toBe(t(`address_validation.click.${blocker}`));
            expect(map.context.mode()!.id).toBe('browse');
        });

        it('tells when the data is not loaded yet', async () => {
            await start();
            map.socket.answer = () => new Promise(() => {});
            const far = metersFrom(FAKE_LOC, 5000, 0);
            map.context.map().centerZoom(far, 19);
            shiftClick(far);
            expect(map.message()).toBe(t('address_validation.click.not_loaded'));
        });

        /** Click on an element of the OSM data */
        function shiftClickOn(entity: OsmEntity, loc: Vec2) {
            const element = map.context.surface().select('.data-layer.osm').append('circle').datum(entity).node() as Element;
            shiftClick(loc, { on: element });
        }

        it('places the unit without selecting the OSM element under it', async () => {
            await start();
            const loc = metersFrom(FAKE_LOC, 6, 4);
            shiftClickOn(addNode(loc), loc);
            expect(map.positions().a).toEqual(aligned(loc));
            expect(map.context.mode()!.id).toBe('browse');
        });

        it('adds to the selection of OSM elements when there is one', async () => {
            const before = await start();
            const [selected, other] = [addNode(), addNode(FAKE_LOC)];
            map.context.enter(modeSelect(map.context, [selected.id]) as any);
            shiftClickOn(other, FAKE_LOC);
            expect(map.context.selectedIDs()).toEqual([selected.id, other.id]);
            expect(map.positions()).toEqual(before);
        });

        describe('with only the OSM address of units selected, as after a click on them', () => {
            const DOOR = metersFrom(FAKE_LOC, 5, 5);

            async function startSelected() {
                const before = await start();
                map.addNode(DOOR, { 'addr:housenumber': '12' }, 'n1');
                map.context.enter(modeSelect(map.context, ['n1']) as any);
                return before;
            }

            it('places these units and their address', async () => {
                await startSelected();
                const loc = metersFrom(FAKE_LOC, -6, 4);
                shiftClick(loc);
                expect(map.positions().a).toEqual(aligned(loc));
                expect(map.nodeLoc('n1')).toEqual(clicked(loc));
                expect(map.context.selectedIDs()).toEqual(['n1']);
            });

            it('adds a building of another lot to the selection, without placing its units', async () => {
                const before = await startSelected();
                const way = new osmWay({ id: 'w1', nodes: ['n1', 'n1'], tags: { building: 'yes' } });
                map.context.history().merge([way]);
                shiftClickOn(way, EAST);
                expect(map.positions()).toEqual(before);
                expect(map.context.selectedIDs()).toEqual(['n1', 'w1']);
            });

            it('adds another node to the selection', async () => {
                const before = await startSelected();
                const other = addNode(FAKE_LOC);
                shiftClick(FAKE_LOC, { on: map.nodeTarget(other.id) });
                expect(map.context.selectedIDs()).toEqual(['n1', other.id]);
                expect(map.positions()).toEqual(before);
            });
        });

        it.each<GestureCase>([
            { description: 'the cadastre is missing', content: { units: CONTENT.units } },
            {
                description: 'the layer is hidden',
                prepare: () => { map.context.layers().layer('address-validation').enabled(false); }
            },
            { description: 'no API is used', prepare: () => { vi.spyOn(map.service, 'status').mockReturnValue('off'); } }
        ])('selects as iD does when $description', async ({ content, prepare }) => {
            const before = await start(content);
            prepare?.();
            const node = addNode(FAKE_LOC);
            shiftClickOn(node, FAKE_LOC);
            expect(map.context.selectedIDs()).toEqual([node.id]);
            expect(map.positions()).toEqual(before);
            expect(map.message()).toBe('');
        });

        it('leaves the menu of iD to the right click', async () => {
            const before = await start();
            const showMenu = vi.spyOn(map.context.ui(), 'showEditMenu').mockImplementation(() => {});
            map.mouse('mousedown', FAKE_LOC, { shiftKey: true, button: 2, buttons: 2 });
            map.mouse('contextmenu', FAKE_LOC, { shiftKey: true, button: 2 });
            map.mouse('mouseup', FAKE_LOC, { shiftKey: true, button: 2 });
            expect(showMenu).toHaveBeenCalledOnce();
            expect(map.positions()).toEqual(before);
        });

        it('does not place it when a lasso ends where it began', async () => {
            await start();
            const loc = metersFrom(FAKE_LOC, 6, 4);
            map.mouse('mousedown', loc, { shiftKey: true, buttons: 1 });
            for (const offset of [[40, 0], [40, 40], [2, 0]] as Vec2[]) map.mouse('mousemove', loc, { shiftKey: true, buttons: 1, offset });
            map.mouse('mouseup', loc, { shiftKey: true, offset: [2, 0] });
            expect(map.service.pendingCount()).toBe(0);
        });

        it('is one move when the mouse moves a little', async () => {
            await start();
            map.mouse('mousedown', FAKE_LOC, { shiftKey: true, buttons: 1 });
            map.mouse('mousemove', FAKE_LOC, { shiftKey: true, buttons: 1, offset: [2, 0] });
            map.mouse('mouseup', FAKE_LOC, { shiftKey: true, offset: [2, 0] });
            expect(map.positions().a.aligned).toBe(true);
            map.context.undo();
            expect(map.context.history().undoAnnotation()).toBeUndefined();
        });

        it('leaves the lasso of iD to a longer movement', async () => {
            const before = await start();
            const node = addNode(FAKE_LOC);
            const drag = (type: string, offset: Vec2) => map.mouse(type, FAKE_LOC, { shiftKey: true, buttons: 1, offset });
            drag('mousedown', [-30, -30]);
            for (const offset of [[-30, -30], [30, -30], [30, 30], [-30, 30]] as Vec2[]) drag('mousemove', offset);
            drag('mouseup', [-30, 30]);
            expect(map.context.selectedIDs()).toEqual([node.id]);
            expect(map.positions()).toEqual(before);
        });
    });

    describe('Shift+click in the lot of a unit with a door', () => {
        const DOOR = metersFrom(FAKE_LOC, 6, 0);
        const BESIDE_DOOR = metersFrom(DOOR, 0, 1);
        const CLICK = metersFrom(FAKE_LOC, -6, 4);
        const ADDRESS = { 'addr:housenumber': '12' };

        async function startWithDoor(properties: Partial<RegistryUnit> = {}, isOnBuilding = false) {
            await start({
                lots: [fakeLot()],
                units: [fakeUnit({ id: 'a', ...properties })],
                rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, -5, -5) })]
            });
            map.addNode(DOOR, ADDRESS, 'n1');
            if (isOnBuilding) {
                map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n1'], tags: { building: 'yes' } })]);
            }
        }

        /** Where the unit, its RQA point and its door are */
        const locations = () => [map.positions().a.loc, map.rqaPositions()['rqa-1'], map.nodeLoc('n1')];

        it.each<{
            description: string;
            properties?: Partial<RegistryUnit>;
            isOnBuilding?: boolean;
            click: Vec2;
            isOnDoor?: boolean;
            expected: { unit: Vec2; door: Vec2 };
            separated?: string[];
        }>([
            { description: 'the door with it', click: CLICK, expected: { unit: CLICK, door: CLICK } },
            {
                description: 'the door with it, even a little farther',
                click: BESIDE_DOOR,
                expected: { unit: BESIDE_DOOR, door: BESIDE_DOOR }
            },
            {
                description: 'it on the clicked door, which does not move',
                click: BESIDE_DOOR,
                isOnDoor: true,
                expected: { unit: DOOR, door: DOOR }
            },
            {
                description: 'it on the door of a building, which does not move',
                isOnBuilding: true,
                click: CLICK,
                expected: { unit: DOOR, door: DOOR }
            },
            {
                description: 'a separated unit without the door',
                properties: { separated: true },
                click: CLICK,
                expected: { unit: CLICK, door: DOOR },
                separated: ['a']
            },
            {
                description: 'a separated unit on the door, linked again',
                properties: { separated: true },
                click: DOOR,
                isOnDoor: true,
                expected: { unit: DOOR, door: DOOR }
            }
        ])('places $description, as one step', async (
            { properties, isOnBuilding, click, isOnDoor, expected, separated = [] }
        ) => {
            await startWithDoor(properties, isOnBuilding);
            const before = locations();
            shiftClick(click, isOnDoor ? { on: map.nodeTarget('n1') } : {});
            const after = [clicked(expected.unit), clicked(expected.unit), clicked(expected.door)];
            expect(locations()).toEqual(after);
            expect(map.separatedIds()).toEqual(separated);
            expect(map.context.history().hasChanges()).toBe(expected.door !== DOOR);
            expect(map.socket.requests).toEqual([]);

            map.context.undo();
            expect(locations()).toEqual(before);
            expect(map.separatedIds()).toEqual(properties?.separated ? ['a'] : []);
            expect(map.context.history().undoAnnotation()).toBeUndefined();
            map.context.redo();
            expect(locations()).toEqual(after);
        });

        it('puts the unit at exactly the point of the door, which stays its door', async () => {
            await startWithDoor();
            shiftClick(CLICK);
            expect(isSamePoint(map.nodeLoc('n1'), map.positions().a.loc)).toBe(true);
            const { door } = linkedPlace(map.context, map.service.getError('a')!.units);
            expect(door!.id).toBe('n1');
        });

        it.each([
            { description: 'nothing selected', isSelected: false },
            { description: 'the door selected', isSelected: true }
        ])('moves the units already on their door with it, a little beside on the same door, with $description', async ({ isSelected }) => {
            await startWithDoor();
            shiftClick(BESIDE_DOOR, { on: map.nodeTarget('n1') });
            expect(locations()).toEqual([DOOR, DOOR, DOOR].map(clicked));
            if (isSelected) map.click(DOOR, { on: map.nodeTarget('n1') });
            shiftClick(BESIDE_DOOR, { on: map.nodeTarget('n1') });
            expect(locations()).toEqual([BESIDE_DOOR, BESIDE_DOOR, BESIDE_DOOR].map(clicked));
        });

        it('keeps the units on their door when it is on a building, which does not move', async () => {
            await startWithDoor({}, true);
            shiftClick(BESIDE_DOOR, { on: map.nodeTarget('n1') });
            shiftClick(BESIDE_DOOR, { on: map.nodeTarget('n1') });
            expect(locations()).toEqual([DOOR, DOOR, DOOR].map(clicked));
        });

        it('makes no step when everything is already there', async () => {
            await startWithDoor();
            shiftClick(BESIDE_DOOR, { on: map.nodeTarget('n1') });
            shiftClick(DOOR, { on: map.nodeTarget('n1') });
            map.context.undo();
            expect(map.context.history().undoAnnotation()).toBeUndefined();
        });
    });

    describe('undo', () => {
        const place = metersFrom(FAKE_LOC, 6, 4);

        it('undoes and redoes the moves with the OSM edits, in their order', async () => {
            const before = await start();
            shiftClick(place);
            const moved = map.positions();
            const node = addNode();
            const { context } = map;
            context.undo();
            expect(context.hasEntity(node.id)).toBeUndefined();
            expect(map.positions()).toEqual(moved);
            context.undo();
            expect(map.positions()).toEqual(before);
            context.redo();
            expect(map.positions()).toEqual(moved);
            expect(context.hasEntity(node.id)).toBeUndefined();
            context.redo();
            expect(context.hasEntity(node.id)).toBeDefined();
        });

        it('keeps the last move when an unfinished OSM edit after it is undone', async () => {
            await start();
            shiftClick(place);
            const moved = map.positions();
            map.context.perform((graph: any) => graph);
            map.context.undo();
            expect(map.positions()).toEqual(moved);
        });

        it('undoes the move with its step when iD replaces this step', async () => {
            const before = await start();
            shiftClick(place);
            const moved = map.positions();
            const { context } = map;
            // As iD does for the next letters typed in a field, even when the first ones were undone
            context.replace(actionAddEntity(new osmNode({ id: 'n9', loc: place })), 'replaced');
            expect(map.positions()).toEqual(moved);
            context.undo();
            expect(context.hasEntity('n9')).toBeUndefined();
            expect(map.positions()).toEqual(before);
            context.redo();
            expect(map.positions()).toEqual(moved);
        });

        it('keeps the last move when iD replaces an unfinished OSM edit after it, then undoes it', async () => {
            await start();
            shiftClick(place);
            const moved = map.positions();
            const { context } = map;
            // As iD does while a node is dragged
            context.perform((graph: any) => graph);
            context.replace(actionAddEntity(new osmNode({ id: 'n9', loc: place })), 'replaced');
            context.undo();
            expect(map.positions()).toEqual(moved);
        });

        it('makes the unit pending again, as it was, after a save', async () => {
            await start();
            shiftClick(place);
            await map.service.save();
            expect(map.service.pendingCount()).toBe(0);
            map.context.undo();
            expect(map.service.pendingCount()).toBe(1);
            map.socket.requests = [];
            await map.service.save();
            expect(map.socket.requests).toEqual([{
                event: 'propertyRegistry.savePoints',
                arg: { points: [{ ids: ['a'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: false, separated: false, approximate: false, maxErrorM: null }], rqaPoints: [] }
            }]);
        });

        it('has nothing to send to OSM for a move', async () => {
            await start();
            shiftClick(place);
            expect(map.context.history().hasChanges()).toBe(false);
            expect(map.context.history().undoAnnotation()).toBe(t('address_validation.move_annotation'));
        });
    });

    describe('save', () => {
        const savedIds = () => map.socket.requests
            .filter(({ event }) => event === 'propertyRegistry.savePoints')
            .map(({ arg }) => (arg as { points: { ids: string[] }[] }).points.flatMap(({ ids }) => ids));

        it('saves the points only with ⌘⇧S, and the OSM edits only with ⌘S', async () => {
            await start();
            const tool: any = uiToolSave(map.context);
            tool.render(map.container);
            addNode();
            shiftClick(FAKE_LOC);
            const enter = vi.spyOn(map.context, 'enter').mockImplementation(() => {});
            press('S', { shiftKey: true });
            await vi.waitFor(() => expect(map.service.pendingCount()).toBe(0));
            expect(savedIds()).toEqual([['a']]);
            expect(enter).not.toHaveBeenCalled();
            press('s');
            expect(enter).toHaveBeenCalledWith(expect.objectContaining({ id: 'save' }));
            expect(savedIds()).toEqual([['a']]);
        });

        it('never saves the OSM edits with ⌘⇧S, even when no API is used', async () => {
            await start();
            const tool: any = uiToolSave(map.context);
            tool.render(map.container);
            addNode();
            const enter = vi.spyOn(map.context, 'enter').mockImplementation(() => {});
            vi.spyOn(map.service, 'status').mockReturnValue('off');
            // The service tells that it changed
            map.service.replay({ units: [], rqaPoints: [] }, 'to');
            press('S', { shiftKey: true });
            expect(enter).not.toHaveBeenCalled();
            expect(savedIds()).toEqual([]);
            press('s');
            expect(enter).toHaveBeenCalledWith(expect.objectContaining({ id: 'save' }));
        });

        it('keeps the points pending and tells it when the save fails', async () => {
            await start();
            shiftClick(FAKE_LOC);
            map.socket.answer = () => ({ status: 'error', error: 'read only' });
            press('S', { shiftKey: true });
            await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.save_failed', { error: 'read only' })));
            expect(map.service.pendingCount()).toBe(1);
        });

        it.each([
            { description: 'saves the points after the OSM edits', error: null, expected: [['a']] },
            { description: 'does not when these are refused', error: { status: 500, message: 'down' }, expected: [] }
        ])('$description', async ({ error, expected }) => {
            await start();
            addNode();
            shiftClick(FAKE_LOC);
            vi.spyOn(map.context, 'connection').mockReturnValue({
                authenticated: () => true,
                putChangeset: (...[changeset, , done]: any[]) => {
                    done(error, changeset);
                }
            } as any);
            // iD empties its edits 2.5 s later
            vi.useFakeTimers();
            const results: string[] = [];
            const uploader: any = map.context.uploader();
            uploader.on('resultSuccess.test', () => results.push('success')).on('resultErrors.test', () => results.push('error'));
            uploader.save({ id: 'c1' });
            await vi.advanceTimersByTimeAsync(0);
            vi.useRealTimers();
            expect(results).toEqual([error ? 'error' : 'success']);
            expect(savedIds()).toEqual(expected);
        });
    });

    describe('+', () => {
        /** Key without modifier, on an element or else on the page */
        const type = (key: string, options: KeyboardEventInit = {}, on: EventTarget = document.body) => {
            on.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...options }));
        };
        const at = (loc: Vec2) => loc.map((degrees) => expect.closeTo(degrees, 6));
        const events = () => map.socket.requests.map(({ event }) => event);

        async function startWithZoom(...content: Parameters<typeof start>) {
            const before = await start(...content);
            map.container.append('div').call(uiZoom(map.context));
            return before;
        }

        it('goes to the next unit to align, to the north', async () => {
            await startWithZoom();
            type('+');
            await vi.waitFor(() => expect(map.service.sector.upcoming()!.id).toBe('b'));
            expect(map.center()).toEqual(at(FAKE_LOC));
            type('+');
            await vi.waitFor(() => expect(map.center()).toEqual(at(EAST)));
            // Aligned meanwhile
            shiftClick(NORTH);
            map.service.replay(map.service.movesTo({ units: map.service.getError('e')!.units, rqaPoints: [] }, NORTH), 'to');
            type('+');
            await vi.waitFor(() => expect(map.center()).toEqual(at(FAR)));
        });

        it('saves the points without waiting for it, and loads the place after', async () => {
            await startWithZoom();
            shiftClick(FAKE_LOC);
            const { answer } = map.socket;
            map.socket.answer = (event, arg) => (
                event === 'propertyRegistry.savePoints' ? new Promise(() => {}) : answer(event, arg)
            );
            type('+');
            await vi.waitFor(() => expect(map.center()).toEqual(at(EAST)));
            expect(map.service.isSaving()).toBe(true);
            type('+');
            await vi.waitFor(() => expect(map.center()).toEqual(at(NORTH)));
            // The place of the unit after, too far to be loaded with the map
            const isLoaded = map.socket.requests.some(({ event, arg }) => {
                if (event !== 'propertyRegistry.tile') return false;
                const [west, south, east, north] = (arg as { bounds: number[] }).bounds;
                return FAR[0] >= west && FAR[0] < east && FAR[1] >= south && FAR[1] < north;
            });
            expect(isLoaded).toBe(true);
            expect(events()).toContain('propertyRegistry.savePoints');
        });

        it('goes on when the save fails, the points staying pending', async () => {
            await startWithZoom();
            shiftClick(FAKE_LOC);
            const { answer } = map.socket;
            map.socket.answer = (event, arg) => (
                event === 'propertyRegistry.savePoints' ? { status: 'error', error: 'read only' } : answer(event, arg)
            );
            type('+');
            await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.save_failed', { error: 'read only' })));
            expect(map.center()).toEqual(at(EAST));
            expect(map.service.pendingCount()).toBe(1);
        });

        it('stays there and tells when the sector is done', async () => {
            await startWithZoom(CONTENT, fakeSector({ units: [['a', ...FAKE_LOC]] }));
            shiftClick(metersFrom(FAKE_LOC, 5, 5));
            const center = map.center();
            type('+');
            await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.sector_done', { sector: 'Secteur A' })));
            expect(map.center()).toEqual(center);
        });

        describe('once all the units are aligned', () => {
            /** Address of a unit far from it, in the lot of another one, and one to the north */
            const [WARNED, WARNED_NORTH] = [metersFrom(FAKE_LOC, 200, 0), metersFrom(FAKE_LOC, 200, 30)];
            const WARNINGS = [
                fakeWarning({ ids: ['x'], loc: WARNED, unitId: 'z' }),
                fakeWarning({ ids: ['y'], loc: WARNED_NORTH, unitId: 'z' })
            ];
            const content = { ...CONTENT, units: [...CONTENT.units!, fakeUnit({ id: 'z', loc: metersFrom(FAKE_LOC, 220, 0) })] };

            it('goes to the warnings, their unit being selected', async () => {
                await startWithZoom(content, fakeSector(), WARNINGS);
                type('+');
                await vi.waitFor(() => expect(map.center()).toEqual(at(WARNED)));
                await vi.waitFor(() => expect(map.context.mode()!.id).toBe('select-error'));
                expect(map.context.selectedErrorID()).toBe('z');
                type('+');
                await vi.waitFor(() => expect(map.center()).toEqual(at(WARNED_NORTH)));
                expect(map.message()).toBe('');
            });

            it('tells why the warnings are not received, and asks for them again', async () => {
                await startWithZoom(content, fakeSector());
                const { answer } = map.socket;
                map.socket.answer = (event, arg) => (
                    event === 'propertyRegistry.warnings' ? { status: 'error', error: 'down' } : answer(event, arg)
                );
                await map.service.sector.choose('Secteur A');
                // Once refused
                await new Promise((resolve) => { window.setTimeout(resolve); });
                const waiting = t('address_validation.checks_loading', { sector: 'Secteur A' });
                map.socket.requests = [];
                const asked = Promise.withResolvers();
                map.socket.answer = (event, arg) => (event === 'propertyRegistry.warnings' ? asked.promise : answer(event, arg));
                type('+');
                await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.load_failed', { error: 'down' })));
                expect(events()).toContain('propertyRegistry.warnings');
                type('+');
                await vi.waitFor(() => expect(map.message()).toBe(waiting));
                asked.resolve({ status: 'ok', result: [] });
                await vi.waitFor(() => expect(map.service.warnings.list()).toEqual([]));
                type('+');
                await vi.waitFor(() => {
                    expect(map.message()).toBe(t('address_validation.sector_done', { sector: 'Secteur A' }));
                });
            });
        });

        it('goes to the first unit when it is typed several times before the sector is loaded', async () => {
            await startWithZoom();
            const elsewhere = metersFrom(FAKE_LOC, 10000, 0);
            const places = [elsewhere, metersFrom(elsewhere, 0, 20), metersFrom(elsewhere, 0, 40)];
            const answer = Promise.withResolvers();
            map.socket.answer = () => answer.promise;
            map.context.map().centerZoom(metersFrom(elsewhere, 0, 100), 19);
            for (let i = 0; i < 3; i++) type('+');
            const sector = fakeSector({ loc: elsewhere, units: places.map((loc, i) => [`f${i}`, ...loc]) });
            answer.resolve({ status: 'ok', result: sector });
            await vi.waitFor(() => expect(map.center()).toEqual(at(places[0])));
            await new Promise((resolve) => { window.setTimeout(resolve, 50); });
            expect(map.center()).toEqual(at(places[0]));
        });

        it('tells when the sector cannot be loaded', async () => {
            await startWithZoom();
            map.socket.answer = () => ({ status: 'error', error: 'down' });
            const elsewhere = metersFrom(FAKE_LOC, 10000, 0);
            map.context.map().centerZoom(elsewhere, 19);
            type('+');
            await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.load_failed', { error: 'down' })));
            expect(map.center()).toEqual(at(elsewhere));
        });

        it.each([
            { zoom: 17, expected: 19 },
            { zoom: 18.5, expected: 19 },
            { zoom: 18.6, expected: 18.6 },
            { zoom: 20, expected: 20 }
        ])('goes from zoom $zoom to $expected', async ({ zoom, expected }) => {
            await startWithZoom();
            map.context.map().centerZoom(EAST, zoom);
            type('+');
            await vi.waitFor(() => expect(map.center()).toEqual(at(FAKE_LOC)));
            expect(map.context.map().zoom()).toBeCloseTo(expected, 6);
        });

        it.each<KeyCase>([
            { description: 'the key of the numeric pad', key: '+', next: true, zoom: false },
            { description: 'the key of the top row', key: '+', options: { shiftKey: true }, next: true, zoom: false },
            { description: '=', key: '=', next: false, zoom: true },
            {
                description: 'the key of the numeric pad with the layer hidden',
                key: '+',
                prepare: () => { map.context.layers().layer('address-validation').enabled(false); },
                next: false,
                zoom: true
            },
            {
                description: 'the key of the top row with OSM elements selected, which scales them in iD',
                key: '+',
                options: { shiftKey: true },
                prepare: () => { map.context.enter(modeSelect(map.context, [addNode().id]) as any); },
                next: false,
                zoom: false
            },
            {
                description: 'the key of the top row with only the OSM address of units selected',
                key: '+',
                options: { shiftKey: true },
                prepare: () => {
                    map.addNode(metersFrom(FAKE_LOC, 5, 5), { 'addr:housenumber': '12' }, 'n1');
                    map.context.enter(modeSelect(map.context, ['n1']) as any);
                },
                next: true,
                zoom: false
            },
            {
                description: 'a text field',
                key: '+',
                prepare: () => map.container.append('input').node(),
                next: false,
                zoom: false
            }
        ])('with $description: next unit $next, zoom $zoom', async ({ key, options, prepare, next, zoom }) => {
            await startWithZoom();
            map.context.map().center(EAST);
            const zoomIn = vi.spyOn(map.context.map(), 'zoomIn').mockReturnValue(undefined as any);
            type(key, options, prepare?.() || undefined);
            await new Promise((resolve) => { window.setTimeout(resolve, 50); });
            expect(map.center()).toEqual(at(next ? FAKE_LOC : EAST));
            expect(zoomIn).toHaveBeenCalledTimes(zoom ? 1 : 0);
        });
    });

    it('loads the sector of the map once it is moved out of the current one, one at a time', async () => {
        await start();
        const requests = () => map.socket.requests.filter(({ event }) => event === 'propertyRegistry.sectorAt');
        const moveTo = async (east: number) => {
            const loc = metersFrom(FAKE_LOC, east, 0);
            map.context.map().center(loc).pan([0, 0]);
            // The sector is checked 300 ms after the map moves
            await new Promise((resolve) => { window.setTimeout(resolve, 350); });
            return loc;
        };
        await moveTo(1000);
        expect(requests()).toEqual([]);

        const { promise, resolve } = Promise.withResolvers();
        map.socket.answer = () => promise;
        const elsewhere = await moveTo(10000);
        await moveTo(10010);
        expect(requests()).toHaveLength(1);
        resolve({ status: 'ok', result: fakeSector({ name: 'Secteur B', loc: elsewhere }) });
        await vi.waitFor(() => expect(map.service.sector.current()!.name).toBe('Secteur B'));
        expect(requests()).toHaveLength(1);
    });

    it.each([
        { description: 'warns before the page is left with points to save', move: true },
        { description: 'does not warn without', move: false }
    ])('$description', async ({ move }) => {
        await start();
        if (move) shiftClick(FAKE_LOC);
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(move);
    });

    it('isAligning: not while something is drawn', async () => {
        await start();
        expect(isAligning(map.context)).toBe(true);
        map.context.enter(modeAddPoint(map.context, { title: 'Point' }) as any);
        expect(isAligning(map.context)).toBe(false);
    });
});
