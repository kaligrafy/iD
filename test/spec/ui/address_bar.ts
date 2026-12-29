import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import type { Sector } from '../../../modules/core/registry_types';
import { modeAddPoint } from '../../../modules/modes';
import { uiAddressBar } from '../../../modules/ui/address_bar';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeLot, fakeSector, fakeUnit, metersFrom } from '../../fake_address_api';

describe('ui/address_bar', () => {
    const NORTH = metersFrom(FAKE_LOC, 0, 40);
    const UNITS: Sector['units'] = [['a', ...FAKE_LOC], ['b', ...NORTH]];
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function show(sector: Sector) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit({ id: 'a' })] }, sector);
        behaviorAddressPoints(map.context)();
        map.container.append('div').attr('class', 'over-map').call(uiAddressBar(map.context));
        await map.service.sector.follow(FAKE_LOC);
    }

    afterEach(() => { map.remove(); });

    const bar = () => document.querySelector('.address-bar');
    const save = () => bar()!.querySelector<HTMLButtonElement>('.address-bar-save')!;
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
