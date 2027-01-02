import { select as d3_select } from 'd3-selection';

import { setAddressApiUrl } from '../../../modules/core/address_api';
import { localizer, t } from '../../../modules/core/localizer';
import { prefs } from '../../../modules/core/preferences';
import type { Lot, RegistryTile, RegistryUnit } from '../../../modules/core/registry_types';
import { modeSelectError } from '../../../modules/modes/select_error';
import { osmNode } from '../../../modules/osm';
import { registerCustomStrings } from '../../../modules/presets/custom_strings';
import { services } from '../../../modules/services';
import { uiAddressEditor } from '../../../modules/ui/address_editor';
import { uiSidebar } from '../../../modules/ui/sidebar';
import {
    answerTiles,
    connectedAddressValidation,
    FAKE_LOC,
    fakeAddress,
    fakeDestroyed,
    fakeRemoved,
    fakeLot,
    fakeOsmConnection,
    fakeRqaDetails,
    fakeRqaPoint,
    fakeSector,
    fakeUnit,
    fakeWarning,
    metersFrom
} from '../../fake_address_api';

describe('ui/address_editor', () => {
    let api: ReturnType<typeof connectedAddressValidation>;
    let container: d3.Selection<HTMLElement>;
    let context: iD.Context;

    beforeAll(() => { registerCustomStrings(localizer); });

    beforeEach(() => {
        api = connectedAddressValidation();
        services.addressValidation = api.service;
        context = iD.coreContext().assetPath('../dist/').init();
        vi.spyOn(context, 'connection').mockReturnValue(fakeOsmConnection());
        container = d3_select(document.body).append('div') as any;
    });

    afterEach(() => {
        prefs('disclosure.rqa_addresses.expanded', null);
        container.remove();
        setAddressApiUrl('');
        delete (services as Partial<typeof services>).addressValidation;
    });

    /** Load units, then give the item of the first one */
    async function load(units: RegistryUnit[], lots: Lot[] | null = [fakeLot()], content: Partial<RegistryTile> = {}) {
        answerTiles(api.socket, { units, lots, ...content });
        api.service.loadTilesAround(FAKE_LOC);
        await vi.waitFor(() => expect(api.service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
        return api.service.getError(units[0].id)!;
    }

    async function show(units: RegistryUnit[], lots?: Lot[] | null, content?: Partial<RegistryTile>) {
        const item = await load(units, lots, content);
        const editor = uiAddressEditor(context).error(item);
        container.call(editor as any);
        return editor;
    }

    const all = (selector: string) => [...container.node()!.querySelectorAll<HTMLElement>(selector)];
    const texts = (selector: string) => all(selector).map((node) => node.textContent);
    /** Rows of an element: their title, without the group of the translations, and their value */
    const rows = (parent: string) => all(`${parent} tr`)
        .map((row) => [row.querySelector('th')!.textContent, row.querySelector('td')!.textContent]);
    const title = (key: string) => t(`address_validation.unit.${key}`);

    it('draws the decisions first, then the button creating the address, even when the OSM data is loaded after the panel', async () => {
        const connection = fakeOsmConnection();
        const isDataLoaded = vi.spyOn(connection, 'isDataLoaded').mockReturnValue(false);
        vi.spyOn(context, 'connection').mockReturnValue(connection);
        const osmTags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        const unit = fakeUnit({ aligned: true });
        const editor = await show([unit], [fakeLot()], { rqaPoints: [fakeRqaPoint({ osmTags })], destroyedAddresses: [fakeDestroyed()] });
        expect(all('.registry-groups')).toEqual([]);
        isDataLoaded.mockReturnValue(true);
        editor.error(api.service.getError(unit.id)!);
        const drawn = all('.registry-groups, .registry-destroyed, .registry-decisions, .registry-unit').map((node) => node.className);
        expect(drawn).toEqual(['registry-decisions', 'registry-groups', 'registry-destroyed', 'registry-unit']);
    });

    it('shows a unit, with the number of its lot but not its owners', async () => {
        const unit = fakeUnit({
            addresses: [fakeAddress('Rue B', { civics: [], sources: [] }), fakeAddress('12 Rue A', { sources: ['PR', 'RQA', 'DGEQ'] }), fakeAddress('14 RUE A', { sources: [] })],
            useCode: 1541,
            useDescription: 'Maison pour retraités',
            flats: 6,
            rentalRooms: 3,
            otherSpaces: 2,
            levels: 3,
            builtYear: 1990,
            levelsAreaM2: 1234.4,
            landAreaM2: 5000,
            buildingValue: 1250000,
            approximate: true,
            maxErrorM: 42
        });
        await show([unit], [fakeLot({ number: '1 234 567', owners: ['Proprio A'] })]);
        expect(rows('.registry-lot')).toEqual([['Lot', '1 234 567']]);
        expect(container.text()).not.toContain('Proprio');
        expect(texts('.registry-unit h3')).toEqual(['12 Rue APR RQA DGEQ', '14 RUE A', 'Rue B']);
        expect(texts('.registry-sources')).toEqual(['PR RQA DGEQ']);
        expect(rows('.registry-unit')).toEqual([
            [title('position'), `${title('to_align')}, ${t('address_validation.unit.approximate_within', { distance: 42 })}`],
            [title('use'), 'Maison pour retraités (1541)'],
            [title('flats'), '6'],
            [title('rental_rooms'), '3'],
            [title('other_spaces'), '2'],
            [title('levels'), '3'],
            [title('built_year'), '1990'],
            [title('levels_area'), '1,234 m²'],
            [title('land_area'), '5,000 m²'],
            [title('building_value'), '1,250,000 $']
        ]);
        expect(texts('button:not(.close)')).toEqual(['', 'Confirm']);
    });

    it('shows the destroyed RQA addresses of the lot, and the form adding to OSM the address the RQA has no more', async () => {
        const unit = fakeUnit({ aligned: true, addresses: [fakeAddress('12 Rue A', { sources: ['PR'] })] });
        // The last one is beside this lot in the shape of a triangle
        const corners = [[-10, -10], [10, -10], [-10, 15], [-10, -10]].map(([east, north]) => metersFrom(FAKE_LOC, east, north));
        const others = [fakeDestroyed({ id: 'rqa-8', text: '8 Rue A' }), fakeDestroyed({ id: 'rqa-7', loc: metersFrom(FAKE_LOC, 8, 8) })];
        await show([unit], [fakeLot({ shape: [[corners]] })], { destroyedAddresses: [fakeDestroyed(), ...others] });
        expect(texts('.registry-destroyed')).toEqual(['8 Rue A', '10 Rue A'].map((address) => (
            t('address_validation.destroyed.panel', { address, date: '2026-02-01' })
        )));
        expect(all('form.registry-add-address')).toHaveLength(1);
    });

    it('shows the addresses of the lot removed from the RQA once its history is shown', async () => {
        const removedAddresses = [
            fakeRemoved(),
            fakeRemoved({ id: 'rqa-8', text: '8 Rue A', firstVersion: '2026-02-01', destroyedOn: '2026-02-15' })
        ];
        const editor = await show([fakeUnit()], undefined, { removedAddresses });
        expect(texts('.registry-destroyed')).toEqual([]);
        api.service.showHistory(true);
        editor.error(api.service.getError('unit-1')!);
        expect(texts('.registry-destroyed')).toEqual([
            '6 Rue A, in this lot, was removed from the RQA. It was there from … to 2026-03-01. The RQA does not tell why: the building can still be there.',
            '8 Rue A, in this lot, was removed from the RQA. It was there from 2026-02-01 to 2026-03-01. Destroyed according to the RQA on 2026-02-15.'
        ]);
        api.service.showHistory(false);
    });

    it('has the buttons making the OSM nodes of the addresses the RQA has, in the lot of the unit', async () => {
        const rqaPoints = ['12', '12A'].map((civic) => fakeRqaPoint({
            ids: [civic],
            civic,
            address: fakeAddress(`${civic} Rue A`),
            osmTags: { 'addr:housenumber': civic, 'addr:street': 'Rue A' }
        }));
        await show([fakeUnit({ aligned: true })], undefined, { rqaPoints });
        expect(texts('.registry-groups button')).toEqual([
            'Separate the suffixes into distinct address nodes',
            'Group the suffixes into a single address node'
        ]);
    });

    it('has neither of them for an address the RQA has', async () => {
        await show([fakeUnit({ aligned: true })]);
        expect(all('.registry-destroyed, .registry-add-address')).toEqual([]);
    });

    it('has the actions and notes on its addresses and on the RQA ones, with what is saved', async () => {
        const rqaPoint = fakeRqaPoint({ remarks: [{ kind: 'report', text: 'Wrong point' }] });
        await show([fakeUnit({ aligned: true, postponed: { reason: 'Demolished', revalidate: false } })], undefined, { rqaPoints: [rqaPoint] });
        expect(texts('.registry-decisions li span')).toEqual([
            'Postponed: Demolished. The address is to validate again once its source changes, or after a year.',
            'Reported to the RQA: Wrong point'
        ]);
        expect(texts('.registry-decisions option')).toHaveLength(13);
    });

    it('shows the former number of a new lot, which the RQA can still have', async () => {
        await show([fakeUnit()], [fakeLot({ number: '6 700 001', state: 'new' }), fakeLot({ number: '1 234 567', size: 60, state: 'gone' })]);
        expect(rows('.registry-lot')).toEqual([['Lot', '6 700 001'], ['Former lot', '1 234 567']]);
    });

    it('shows the lot from which the unit was put on its door in another one', async () => {
        const link = { unitId: 'unit-1', lot: '2', osmNodeId: null };
        await show([fakeUnit()], undefined, { rqaPoints: [fakeRqaPoint({ link })] });
        expect(rows('.registry-lot')).toEqual([['Lot', '1'], ['Original lot', '2']]);
    });

    it('shows the address of an RQA point alone instead of the units, then the units again', async () => {
        const rqaPoint = fakeRqaPoint({ civic: '14', address: fakeAddress('14 Rue A', { sources: ['RQA'] }) });
        const editor = await show([fakeUnit()], undefined, { rqaPoints: [rqaPoint] });
        const titles = () => [texts('h2'), texts('.rqa-address h3'), texts('.registry-unit h3')];
        const ofUnits = [['Property registry'], [], ['12 Rue APR RQA']];
        expect(titles()).toEqual(ofUnits);
        editor.error(api.service.getError('rqa-1')!);
        expect(titles()).toEqual([['RQA address'], ['14 Rue ARQA'], []]);
        expect(rows('.registry-lot')).toEqual([['Lot', '1']]);
        expect(texts('.registry-decisions option')).toHaveLength(11);
        editor.error(api.service.getError('unit-1')!);
        expect(titles()).toEqual(ofUnits);
    });

    it('has what the RQA knows of an RQA point alone, asked once its section is expanded', async () => {
        const rqaPoint = fakeRqaPoint({ civic: '14', address: fakeAddress('14 Rue A', { sources: ['RQA'] }) });
        const editor = await show([fakeUnit()], undefined, { rqaPoints: [rqaPoint] });
        const { answer } = api.socket;
        api.socket.answer = (event, arg) => (event === 'propertyRegistry.addressDetails'
            ? { status: 'ok', result: { rqa: [fakeRqaDetails({ civic: '14' })], dgeq: [] } }
            : answer(event, arg));
        const requests = () => api.socket.requests.filter(({ event }) => event === 'propertyRegistry.addressDetails');
        editor.error(api.service.getError('rqa-1')!);
        expect(texts('.section:not(.hide) .hide-toggle-text')).toEqual([t('address_validation.details.rqa')]);
        expect(requests()).toEqual([]);
        all('.section-rqa-addresses summary')[0].click();
        await vi.waitFor(() => expect(rows('.section-rqa-addresses')).toContainEqual([t('address_validation.details.address'), '14 Rue A']));
        expect(requests().map(({ arg }) => arg)).toEqual([{ unitIds: [], rqaIds: ['rqa-1'], civics: ['14'] }]);
    });

    it('has no row for a missing value, nor lot without cadastre', async () => {
        await show([fakeUnit({
            addresses: [],
            useCode: null,
            useDescription: null,
            flats: null,
            levels: null,
            builtYear: null,
            levelsAreaM2: null,
            landAreaM2: null,
            buildingValue: null
        })], null);
        expect(all('.registry-lot tr')).toEqual([]);
        expect(texts('.registry-unit h3')).toEqual([title('no_address')]);
        expect(rows('.registry-unit')).toEqual([[title('position'), title('to_align')]]);
    });

    it('says that an address is in OSM', async () => {
        const tags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        context.history().merge([new osmNode({ id: 'n1', loc: metersFrom(FAKE_LOC, 5, 0), tags })]);
        await show([fakeUnit()]);
        expect(texts('.registry-sources')).toEqual(['OSM PR RQA']);
    });

    it.each<{ description: string; tags?: Tags; separated?: boolean; expected: string[] }>([
        { description: 'linked to its door', tags: { 'addr:housenumber': '12' }, expected: ['linked'] },
        {
            description: 'separated, whatever is in its lot',
            tags: { 'addr:housenumber': '12' },
            separated: true,
            expected: ['separated']
        },
        { description: 'nothing with the door of another number', tags: { 'addr:housenumber': '14' }, expected: [] },
        { description: 'nothing without door', expected: [] }
    ])('says about OSM: $description', async ({ tags, separated = false, expected }) => {
        if (tags) context.history().merge([new osmNode({ id: 'n1', loc: metersFrom(FAKE_LOC, 5, 0), tags })]);
        await show([fakeUnit({ separated })]);
        const osmRows = rows('.registry-unit').filter(([key]) => key === title('osm'));
        expect(osmRows.map(([, value]) => value)).toEqual(expected);
    });

    describe('with an address in the lot of another number', () => {
        const WARNING = fakeWarning({ ids: ['z'], loc: metersFrom(FAKE_LOC, 200, 0), text: '12 Rue <A>' });

        beforeEach(async () => {
            answerTiles(api.socket, {}, null, [WARNING, { ...WARNING, unitId: 'z' }]);
            await api.service.warnings.load(fakeSector());
        });

        const button = () => all('.registry-warning button')[0] as HTMLButtonElement;

        it('shows it, with a button to keep it as it is', async () => {
            const editor = await show([fakeUnit()]);
            expect(texts('.registry-warning p')).toEqual(['12 Rue <A> (RQA) is in the lot of another number.']);
            expect(button().textContent).toBe('Checked, keep as is');
            api.socket.requests = [];
            button().click();
            await vi.waitFor(() => expect(api.service.warnings.list()).toHaveLength(1));
            expect(api.socket.requests.map(({ event }) => event)).toEqual(['propertyRegistry.checkWarning']);
            editor.error(api.service.getError('unit-1')!);
            expect(all('.registry-warning')).toEqual([]);
        });

        it('keeps it and tells it when the API refuses', async () => {
            container.append('div').attr('class', 'flash-wrap');
            vi.spyOn(context, 'container').mockReturnValue(container);
            await show([fakeUnit()]);
            api.socket.answer = () => ({ status: 'error', error: 'read only' });
            button().click();
            const message = t('address_validation.warning.check_failed', { error: 'read only' });
            await vi.waitFor(() => expect(texts('.flash-text')).toEqual([message]));
            expect(texts('.registry-warning p')).toHaveLength(1);
        });
    });

    it.each([
        { count: 50, shown: 50, others: [] },
        { count: 53, shown: 50, others: ['+3'] }
    ])('shows $shown units of $count at the same place, by civic number', async ({ count, shown, others }) => {
        await show(Array.from({ length: count }, (_, i) => fakeUnit({ id: `u${i}`, addresses: [fakeAddress(`${count - i} Rue A`, { sources: [] })] })));
        expect(texts('.registry-unit h3')).toEqual(Array.from({ length: shown }, (_, i) => `${i + 1} Rue A`));
        expect(texts('.registry-other-units')).toEqual(others);
    });

    it('follows the unit once moved', async () => {
        const editor = await show([fakeUnit()], [fakeLot(), fakeLot({
            number: '2',
            loc: metersFrom(FAKE_LOC, 40, 0)
        })]);
        const { units } = api.service.getError('unit-1')!;
        api.service.replay(api.service.movesTo({ units, rqaPoints: [] }, metersFrom(FAKE_LOC, 40, 0)), 'to');
        editor.error(api.service.getError('unit-1')!);
        expect(rows('.registry-unit')[0]).toEqual([title('position'), title('aligned')]);
        expect(rows('.registry-lot')).toEqual([['Lot', '2']]);
    });

    describe('in iD', () => {
        let app: any;

        beforeEach(() => { app = context; });

        it('is the panel of a hovered unit', async () => {
            const item = await load([fakeUnit()]);
            vi.spyOn(app, 'container').mockReturnValue(container);
            const sidebar: any = uiSidebar(app);
            container.call(sidebar);
            sidebar.hover([item]);
            expect(texts('.registry-unit h3')).toEqual(['12 Rue APR RQA']);
        });

        it('is not the panel of a hovered unit with an OSM address: the one of iD is', async () => {
            const item = await load([fakeUnit()]);
            app.history().merge([new osmNode({ id: 'n1', loc: metersFrom(FAKE_LOC, 5, 0), tags: { 'addr:housenumber': '12' } })]);
            vi.spyOn(app, 'container').mockReturnValue(container);
            const sidebar: any = uiSidebar(app);
            container.call(sidebar);
            sidebar.hover([item]);
            expect(all('.address-editor')).toEqual([]);
            expect(all('.inspector-hover .entity-editor')).toHaveLength(1);
        });

        it('is the panel of the selected unit, and follows it', async () => {
            const { id, units } = await load([fakeUnit()]);
            container.call(app.map());
            app.map().centerZoom(FAKE_LOC, 18);
            app.ui().sidebar.show = (panel: any) => { container.append('div').call(panel); };
            app.selectedErrorID(id);
            const mode: any = modeSelectError(app, id, 'addressValidation');
            mode.enter();
            expect(rows('.registry-unit')[0]).toEqual([title('position'), title('to_align')]);
            api.service.replay(api.service.movesTo({ units, rqaPoints: [] }, FAKE_LOC), 'to');
            await vi.waitFor(() => expect(rows('.registry-unit')[0]).toEqual([title('position'), title('aligned')]));
            mode.exit();
        });
    });
});
