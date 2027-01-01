import { actionDeleteNode } from '../../../modules/actions';
import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { RegistryTile, Sector, Warning } from '../../../modules/core/registry_types';
import { modeAddPoint } from '../../../modules/modes';
import { uiAddressBar } from '../../../modules/ui/address_bar';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

describe('ui/address_bar', () => {
    const NORTH = metersFrom(FAKE_LOC, 0, 40);
    const UNITS: Sector['units'] = [['a', ...FAKE_LOC], ['b', ...NORTH]];
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function show(sector: Sector, warnings: Warning[] = [], content: Partial<RegistryTile> = {}) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit({ id: 'a' })], ...content }, sector, warnings);
        behaviorAddressPoints(map.context)();
        map.container.append('div').attr('class', 'over-map').call(uiAddressBar(map.context));
        await map.service.sector.follow(FAKE_LOC);
    }

    afterEach(() => { map.remove(); });

    const bar = () => document.querySelector('.address-bar');
    const save = () => bar()!.querySelector<HTMLButtonElement>('.address-bar-save')!;
    const toCheckButton = () => bar()!.querySelector<HTMLButtonElement>('.address-bar-to-check')!;
    const shiftClick = () => map.click(FAKE_LOC, { shiftKey: true });

    it('shows the sector, what is left there and what is to save', async () => {
        await show(fakeSector({ units: UNITS }));
        expect(bar()!.querySelector('.address-bar-sector')!.textContent).toBe('Secteur A');
        expect(bar()!.querySelector('select')).toBeNull();
        expect(bar()!.querySelector('.address-bar-remaining')!.textContent).toBe('2 to align');
        expect([save().textContent, save().disabled]).toEqual(['Save the points (0)', true]);
        shiftClick();
        expect(bar()!.querySelector('.address-bar-remaining')!.textContent).toBe('1 to align');
        expect([save().textContent, save().disabled]).toEqual(['Save the points (1)', false]);
    });

    it('shows how many addresses are to check, once they are received', async () => {
        await show(fakeSector(), [
            fakeWarning({ source: 'osm', ids: ['node/1'], loc: NORTH }),
            fakeWarning({ source: 'osm', ids: ['node/2'], loc: NORTH })
        ]);
        const toCheck = () => toCheckButton().textContent;
        map.addNode(NORTH, { 'addr:housenumber': '12' }, 'n1');
        map.addNode(NORTH, { 'addr:housenumber': '12' }, 'n2');
        await vi.waitFor(() => expect(toCheck()).toBe('2 to check'));
        // Settled by an edit of OSM
        map.context.perform(actionDeleteNode('n1'), 'delete');
        expect(toCheck()).toBe('1 to check');
        map.socket.answer = () => new Promise(() => {});
        map.service.warnings.load(fakeSector());
        map.context.undo();
        expect(toCheck()).toBe('? to check');
    });

    it('goes to the addresses to check one after the other, even with units left to align', async () => {
        const [first, second] = [NORTH, metersFrom(FAKE_LOC, 40, 40)];
        await show(fakeSector({ units: UNITS }), [
            fakeWarning({ ids: ['x'], loc: first, unitId: 'a' }),
            fakeWarning({ ids: ['y'], loc: second, unitId: 'a' })
        ]);
        await vi.waitFor(() => expect(toCheckButton().disabled).toBe(false));
        for (const loc of [first, second, first]) {
            toCheckButton().click();
            expect(map.center()).toEqual(loc.map((degrees) => expect.closeTo(degrees, 6)));
            expect(map.context.selectedErrorID()).toBe('a');
        }
        expect(map.service.pendingCount()).toBe(0);
    });

    it('has no address to go to without any to check', async () => {
        await show(fakeSector({ units: UNITS }));
        await vi.waitFor(() => expect(toCheckButton().textContent).toBe('0 to check'));
        expect(toCheckButton().disabled).toBe(true);
    });

    it('goes to the next address to process', async () => {
        await show(fakeSector({ units: [['b', ...NORTH]] }));
        const button = bar()!.querySelector<HTMLButtonElement>('.address-bar-next')!;
        expect(button.textContent).toBe('Next address');
        button.click();
        await vi.waitFor(() => expect(map.center()).toEqual(NORTH.map((degrees) => expect.closeTo(degrees, 6))));
    });

    it('adds the addresses of the aligned units to OSM', async () => {
        const osmTags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        await show(fakeSector(), [], { units: [fakeUnit({ id: 'a', aligned: true })], rqaPoints: [fakeRqaPoint({ osmTags })] });
        const button = bar()!.querySelector<HTMLButtonElement>('.address-bar-add')!;
        expect(button.textContent).toBe('Add the addresses');
        button.click();
        expect(map.context.history().changes().created.map(({ tags }) => tags)).toEqual([osmTags]);
    });

    it('completes the addresses of OSM', async () => {
        const tags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        await show(fakeSector(), [], { rqaPoints: [fakeRqaPoint({ osmTags: { ...tags, 'addr:city': 'Laval' } })] });
        map.addNode(FAKE_LOC, tags, 'n1');
        bar()!.querySelector<HTMLButtonElement>('.address-bar-complete')!.click();
        expect(map.context.entity('n1').tags).toEqual({ ...tags, 'addr:city': 'Laval' });
    });

    it('saves the points, once at a time', async () => {
        await show(fakeSector({ units: UNITS }));
        shiftClick();
        let answer = () => {};
        map.socket.answer = () => new Promise((resolve) => {
            answer = () => resolve({ status: 'ok', result: null });
        });
        map.socket.requests = [];
        save().click();
        expect(save().disabled).toBe(true);
        await vi.waitFor(() => expect(map.socket.requests.map(({ event }) => event)).toEqual(['propertyRegistry.savePoints']));
        answer();
        await vi.waitFor(() => expect(save().textContent).toBe('Save the points (0)'));
    });

    it('goes to the first unit of another sector of the municipality', async () => {
        await show(fakeSector({ units: UNITS, others: ['Secteur B', 'Secteur C'] }));
        const select = bar()!.querySelector('select')!;
        expect([...select.options].map(({ value }) => value)).toEqual(['Secteur A', 'Secteur B', 'Secteur C']);
        expect(select.value).toBe('Secteur A');
        expect(select.getAttribute('aria-label')).toBe('Sector');
        const there = metersFrom(FAKE_LOC, 300, 0);
        map.answer({ units: [fakeUnit({ id: 'z', loc: there })] }, fakeSector({ name: 'Secteur C', units: [['z', ...there]] }));
        select.value = 'Secteur C';
        select.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(map.center()).toEqual(there.map((degrees) => expect.closeTo(degrees, 6))));
        expect(bar()!.querySelector('.address-bar-sector')!.textContent).toBe('Secteur C');
    });

    it('stays in the frozen sector out of it, then follows the map again at once', async () => {
        const far = metersFrom(FAKE_LOC, 10000, 0);
        await show(fakeSector({ units: UNITS }));
        const checkbox = bar()!.querySelector<HTMLInputElement>('.address-bar-freeze input')!;
        const name = () => bar()!.querySelector('.address-bar-sector')!.textContent;
        expect([checkbox.disabled, checkbox.checked]).toEqual([false, false]);
        checkbox.click();
        map.answer({ units: [fakeUnit({ id: 'a' })] }, fakeSector({ name: 'Secteur B', loc: far }));
        map.context.map().center(far);
        bar()!.querySelector<HTMLButtonElement>('.address-bar-next')!.click();
        await vi.waitFor(() => expect(map.center()).toEqual(FAKE_LOC.map((degrees) => expect.closeTo(degrees, 6))));
        expect([name(), checkbox.checked]).toEqual(['Secteur A', true]);
        map.context.map().center(far);
        checkbox.click();
        await vi.waitFor(() => expect(name()).toBe('Secteur B'));
        expect(checkbox.checked).toBe(false);
    });

    it('shows the active sector again when the chosen one cannot be loaded', async () => {
        await show(fakeSector({ units: UNITS, others: ['Secteur B'] }));
        const select = bar()!.querySelector('select')!;
        map.socket.answer = () => ({ status: 'error', error: 'down' });
        select.value = 'Secteur B';
        select.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(select.value).toBe('Secteur A'));
    });

    it('is only there when the gestures apply', async () => {
        await show(fakeSector({ units: UNITS }));
        const { context } = map;
        context.enter(modeAddPoint(context, { title: 'Point' }) as any);
        expect(bar()).toBeNull();
        context.enter(iD.modeBrowse(context) as any);
        expect(bar()).not.toBeNull();
        context.layers().layer('address-validation').enabled(false);
        expect(bar()).toBeNull();
    });
});
