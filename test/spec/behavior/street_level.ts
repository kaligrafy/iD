import { headingFromStreet } from '../../../modules/behavior/street_level';
import { STREET_LEVEL_CUSTOM_URL_PREF, STREET_LEVEL_SELECTED_PREF } from '../../../modules/core/street_level_imagery';
import { prefs } from '../../../modules/core/preferences';
import * as pictures from '../../../modules/core/street_level_pictures';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeAddPoint, modeSelect, modeSelectError } from '../../../modules/modes';
import { editMenuOperations } from '../../../modules/operations/edit_menu';
import { operationsStreetLevel } from '../../../modules/operations/street_level';
import { osmNode, osmWay } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeUnit, metersFrom } from '../../fake_address_api';

const CUSTOM_URL = 'https://x/?at={lat},{lon}&heading={heading}';

describe('behavior/street_level', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;
    let open: ReturnType<typeof vi.fn>;
    let showMenu: ReturnType<typeof vi.spyOn>;

    async function start(content: Partial<RegistryTile> = {}) {
        prefs(STREET_LEVEL_CUSTOM_URL_PREF, CUSTOM_URL);
        prefs(STREET_LEVEL_SELECTED_PREF, null);
        map = await addressMap({ lots: [fakeLot()], ...content });
        showMenu = vi.spyOn(map.context.ui(), 'showEditMenu').mockImplementation(() => {});
        open = vi.fn(() => ({ opener: window }));
        vi.stubGlobal('open', open);
    }

    afterEach(() => {
        map.remove();
        vi.unstubAllGlobals();
        prefs(STREET_LEVEL_CUSTOM_URL_PREF, null);
        prefs(STREET_LEVEL_SELECTED_PREF, null);
    });

    /** Add a street to the OSM data, between two locations */
    function addStreet(locs: [Vec2, Vec2], highway: string) {
        const nodes = locs.map((loc) => new osmNode({ loc }));
        map.context.history().merge([...nodes, new osmWay({ nodes: nodes.map(({ id }) => id), tags: { highway } })]);
    }

    /** Place and direction given to the custom imagery at its last opening */
    function opened() {
        const [, lat, lon, heading] = open.mock.lastCall![0].match(/at=(.*),(.*)&heading=(.*)$/)!;
        return { loc: [Number(lon), Number(lat)], heading: Number(heading) };
    }

    describe('direction drawn with the right button', () => {
        /** The menu of a right click comes when the button is pressed on macOS and Linux, once released on Windows */
        function rightDrag(offset: Vec2, menuAt: 'press' | 'release', loc = FAKE_LOC) {
            map.mouse('mousedown', loc, { button: 2, buttons: 2 });
            if (menuAt === 'press') map.mouse('contextmenu', loc, { button: 2, buttons: 2 });
            map.mouse('mousemove', loc, { buttons: 2, offset });
            const lines = map.container.selectAll('.street-level-heading line').size();
            map.mouse('mouseup', loc, { button: 2, offset });
            if (menuAt === 'release') map.mouse('contextmenu', loc, { button: 2, offset });
            return lines;
        }

        it.each([
            { description: 'north', offset: [0, -50] as Vec2, menuAt: 'press' as const, expected: 0 },
            { description: 'east', offset: [50, 0] as Vec2, menuAt: 'press' as const, expected: 90 },
            { description: 'southwest', offset: [-50, 50] as Vec2, menuAt: 'press' as const, expected: 225 },
            { description: 'nearly north, from the west', offset: [-0.1, -50] as Vec2, menuAt: 'press' as const, expected: 0 },
            { description: 'east on Windows', offset: [50, 0] as Vec2, menuAt: 'release' as const, expected: 90 }
        ])('opens the imagery from where it starts, to the $description', async ({ offset, menuAt, expected }) => {
            await start();
            expect(rightDrag(offset, menuAt)).toBe(1);
            expect(open).toHaveBeenCalledOnce();
            expect(opened().heading).toBe(expected);
            expect(opened().loc).toEqual(FAKE_LOC.map((degrees) => expect.closeTo(degrees, 6)));
            expect(showMenu).not.toHaveBeenCalled();
            expect(map.container.selectAll('.street-level-heading').size()).toBe(0);
        });

        it.each([
            { description: 'without moving', offset: [0, 0] as Vec2, menuAt: 'press' as const },
            { description: 'moving a little', offset: [6, 0] as Vec2, menuAt: 'press' as const },
            { description: 'without moving on Windows', offset: [0, 0] as Vec2, menuAt: 'release' as const }
        ])('leaves the menu to a right click $description', async ({ offset, menuAt }) => {
            await start();
            expect(rightDrag(offset, menuAt)).toBe(0);
            expect(showMenu).toHaveBeenCalledOnce();
            expect(open).not.toHaveBeenCalled();
        });

        it('leaves the menu to the next right click', async () => {
            await start();
            rightDrag([50, 0], 'release');
            rightDrag([0, 0], 'release');
            expect(showMenu).toHaveBeenCalledOnce();
        });

        it('leaves the menu to a click with Ctrl on macOS', async () => {
            await start();
            map.mouse('mousedown', FAKE_LOC, { ctrlKey: true, buttons: 1 });
            map.mouse('contextmenu', FAKE_LOC, { ctrlKey: true, buttons: 1 });
            expect(showMenu).toHaveBeenCalledOnce();
        });

        it('stops when the button was released elsewhere', async () => {
            await start();
            map.mouse('mousedown', FAKE_LOC, { button: 2, buttons: 2 });
            map.mouse('mousemove', FAKE_LOC, { buttons: 2, offset: [50, 0] });
            map.mouse('mousemove', FAKE_LOC, { buttons: 0, offset: [60, 0] });
            map.mouse('mouseup', FAKE_LOC, { button: 2, offset: [60, 0] });
            expect(map.container.selectAll('.street-level-heading').size()).toBe(0);
            expect(open).not.toHaveBeenCalled();
        });

        it('opens nothing when the selected imagery has no direction, and tells it', async () => {
            await start();
            prefs(STREET_LEVEL_CUSTOM_URL_PREF, 'https://x/?at={lat},{lon}');
            prefs(STREET_LEVEL_SELECTED_PREF, 'custom');
            rightDrag([50, 0], 'press');
            expect(open).not.toHaveBeenCalled();
            expect(map.message()).toMatch(/^Custom: .*\{heading\}/);
        });

        it.each([
            { description: 'the nearest picture, once found', url: 'https://picture', expected: 'https://picture' },
            { description: 'the map of the imagery there without any picture', url: undefined, expected: expect.stringMatching(/^https:\/\/www\.mapillary\.com\/app\/\?lat=45\.53/) }
        ])('opens in the new tab $description', async ({ url, expected }) => {
            await start();
            prefs(STREET_LEVEL_SELECTED_PREF, 'mapillary');
            const search = vi.spyOn(pictures, 'pictureUrl').mockResolvedValue(url);
            const tab = { opener: window as unknown, location: { href: '' } };
            open.mockReturnValue(tab);
            rightDrag([50, 0], 'press');
            // At once: a browser blocks a tab opened after the answer
            expect(open.mock.calls).toEqual([['', '_blank']]);
            expect(tab.opener).toBeNull();
            expect(search).toHaveBeenCalledWith('mapillary', FAKE_LOC.map((degrees) => expect.closeTo(degrees, 6)), 90);
            await vi.waitFor(() => expect(tab.location.href).toEqual(expected));
        });

        it('tells when the browser refuses the new tab', async () => {
            await start();
            open.mockReturnValue(null);
            rightDrag([50, 0], 'press');
            expect(map.message()).toMatch(/pop-ups/);
        });
    });

    describe('choices of the menu', () => {
        /** Imageries of the menu of a right click in the center of the map */
        function choices() {
            const operations = operationsStreetLevel(map.context);
            operations.forEach((operation) => { operation.point(map.context.projection(FAKE_LOC)); });
            return Object.fromEntries(operations.map((operation) => [operation.id.replace('street_level_', ''), operation]));
        }

        /** Draw a line from a location, by its movement in pixels */
        function drawLine(loc: Vec2, offset: Vec2, button = 0) {
            const buttons = button === 2 ? 2 : 1;
            map.mouse('mousedown', loc, { button, buttons });
            map.mouse('mousemove', loc, { buttons, offset });
            map.mouse('mouseup', loc, { button, offset });
        }

        const isWaiting = () => map.container.classed('tracing-heading');

        const IMAGERIES = ['street_level_panoramax', 'street_level_mapillary', 'street_level_custom'];
        const operationIds = (): string[] => editMenuOperations(map.context, map.context.projection(FAKE_LOC)).map(({ id }) => id);
        const selectNode = (tags: Tags) => {
            map.context.enter(modeSelect(map.context, [map.addNode(FAKE_LOC, tags).id]) as any);
        };

        it.each([
            { description: 'on nothing', enter: () => {}, others: ['paste'] },
            {
                description: 'on an OSM shop',
                enter: () => selectNode({ shop: 'bakery', 'addr:housenumber': '12' }),
                others: expect.arrayContaining(['copy', 'delete'])
            }
        ])('are the three imageries, before the other operations, $description', async ({ enter, others }) => {
            await start({ units: [fakeUnit()] });
            enter();
            expect(operationIds().slice(0, 3)).toEqual(IMAGERIES);
            expect(operationIds().slice(3)).toEqual(others);
        });

        it.each([
            {
                description: 'an OSM address',
                enter: () => selectNode({ 'addr:housenumber': '12' }),
                expected: expect.arrayContaining(['copy', 'delete'])
            },
            {
                description: 'a registry unit',
                enter: () => { map.context.enter(modeSelectError(map.context, 'unit-1', 'addressValidation') as any); },
                expected: ['postpone', 'probably_demolished']
            }
        ])('are not on $description', async ({ enter, expected }) => {
            await start({ units: [fakeUnit()] });
            enter();
            expect(operationIds()).toEqual(expected);
            expect(operationIds().filter((id) => IMAGERIES.includes(id))).toEqual([]);
        });

        it.each([
            { description: 'left', button: 0 },
            { description: 'right', button: 2 }
        ])('ask for the direction, then open the imagery where the line of the $description button starts', async ({ button }) => {
            await start();
            choices().custom();
            expect(open).not.toHaveBeenCalled();
            expect(isWaiting()).toBe(true);
            expect(map.message()).toMatch(/draw a line/);

            const elsewhere = metersFrom(FAKE_LOC, 15, 10);
            const [center, mode] = [map.center(), map.context.mode()!.id];
            drawLine(elsewhere, [50, 0], button);
            expect(open).toHaveBeenCalledOnce();
            expect(opened()).toEqual({ loc: elsewhere.map((degrees) => expect.closeTo(degrees, 6)), heading: 90 });
            expect(isWaiting()).toBe(false);
            expect(map.message()).toBe('');
            expect([map.center(), map.context.mode()!.id]).toEqual([center, mode]);
        });

        it('leave the left button to iD once the line is drawn', async () => {
            await start();
            choices().custom();
            drawLine(FAKE_LOC, [50, 0]);
            const { id } = map.addNode(FAKE_LOC, { 'addr:housenumber': '12' });
            map.click(FAKE_LOC, { on: map.nodeTarget(id) });
            expect(open).toHaveBeenCalledOnce();
            expect(map.context.selectedIDs()).toEqual([id]);
        });

        it('still wait for the line after a click', async () => {
            await start();
            choices().custom();
            const { id } = map.addNode(FAKE_LOC, { 'addr:housenumber': '12' });
            map.click(FAKE_LOC, { on: map.nodeTarget(id) });
            expect(map.context.mode()!.id).toBe('browse');
            expect(isWaiting()).toBe(true);
            drawLine(FAKE_LOC, [50, 0]);
            expect(open).toHaveBeenCalledOnce();
        });

        it.each([
            { description: 'Escape', cancel: () => {
                document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            } },
            { description: 'another right click', cancel: () => {
                map.mouse('mousedown', FAKE_LOC, { button: 2, buttons: 2 });
                map.mouse('contextmenu', FAKE_LOC, { button: 2, buttons: 2 });
                map.mouse('mouseup', FAKE_LOC, { button: 2 });
            } },
            { description: 'another mode', cancel: () => { map.context.enter(modeAddPoint(map.context, { id: 'point' } as any) as any); } }
        ])('no longer wait for the line after $description', async ({ cancel }) => {
            await start();
            choices().custom();
            cancel();
            expect(isWaiting()).toBe(false);
            expect(map.message()).toBe('');
            drawLine(FAKE_LOC, [50, 0]);
            expect(open).not.toHaveBeenCalled();
        });

        it('keep the selection when Escape cancels the line, not the next time', async () => {
            await start();
            const { id } = map.addNode(FAKE_LOC, { 'addr:housenumber': '12' });
            map.context.enter(modeSelect(map.context, [id]) as any);
            choices().custom();
            const escape = () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            escape();
            expect(map.context.selectedIDs()).toEqual([id]);
            escape();
            expect(map.context.mode()!.id).toBe('browse');
        });

        it('open at once, where the menu is, an imagery without direction', async () => {
            await start();
            prefs(STREET_LEVEL_CUSTOM_URL_PREF, 'https://x/?at={lat},{lon}&heading=');
            choices().custom();
            expect(open).toHaveBeenCalledOnce();
            expect(opened().loc).toEqual(FAKE_LOC.map((degrees) => expect.closeTo(degrees, 6)));
            expect(isWaiting()).toBe(false);
            expect(map.message()).toBe('');
        });

        it('select the imagery for the next line drawn with the right button', async () => {
            await start();
            const iconOf = (id: string) => choices()[id].icon();
            expect([iconOf('custom'), iconOf('mapillary')]).toEqual(['#iD-icon-apply', '#iD-operation-street_level']);
            choices().mapillary();
            expect([iconOf('custom'), iconOf('mapillary')]).toEqual(['#iD-operation-street_level', '#iD-icon-apply']);
        });
    });

    describe('headingFromStreet', () => {
        /** Street to the south, from west to east */
        const STREET: [Vec2, Vec2] = [metersFrom(FAKE_LOC, -200, -20), metersFrom(FAKE_LOC, 200, -20)];
        const SIDEWALK: [Vec2, Vec2] = [metersFrom(FAKE_LOC, -50, 15), metersFrom(FAKE_LOC, 50, 15)];

        it.each<{ description: string; ways: [locs: [Vec2, Vec2], highway: string][]; expected: number }>([
            { description: 'from the nearest street', ways: [[STREET, 'residential']], expected: 0 },
            { description: 'from the street, not from a nearer sidewalk', ways: [[STREET, 'residential'], [SIDEWALK, 'footway']], expected: 0 },
            { description: 'from the other side', ways: [[SIDEWALK, 'residential']], expected: 180 },
            { description: 'to the north without any street', ways: [[SIDEWALK, 'footway']], expected: 0 }
        ])('looks at a place $description', async ({ ways, expected }) => {
            await start();
            ways.forEach(([locs, highway]) => addStreet(locs, highway));
            expect(headingFromStreet(map.context, FAKE_LOC)).toBe(expected);
        });
    });
});
