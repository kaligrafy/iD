import { actionAddEntity } from '../../../modules/actions/add_entity';
import { behaviorAddressPoints, isAligning } from '../../../modules/behavior/address_points';
import { t } from '../../../modules/core/localizer';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeAddPoint, modeSelect } from '../../../modules/modes';
import { osmNode, type OsmEntity } from '../../../modules/osm';
import { uiToolSave } from '../../../modules/ui/tools/save';
import { utilDetect } from '../../../modules/util/detect';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeUnit, metersFrom } from '../../fake_address_api';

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

type GestureCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void };

describe('behavior/address_points', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = CONTENT) {
        map = await addressMap(content);
        behaviorAddressPoints(map.context)();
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
                arg: { points: [{ ids: ['a'], lon: FAKE_LOC[0], lat: FAKE_LOC[1], aligned: false }] }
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
            map.service.replay([], 'to');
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
