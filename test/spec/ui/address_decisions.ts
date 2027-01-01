import { decidedPlace } from '../../../modules/behavior/decisions';
import type { RegistryTile, RegistryUnit, SavedDecisions } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import { renderDecisions } from '../../../modules/ui/address_decisions';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('ui/address_decisions', () => {
    const DEMOLISHED = 'Building probably demolished';
    const IGNORES = ['ignore_nonexistent', 'ignore_gone', 'ignore_other'];
    const NOTE = { kind: 'note' as const, text: 'A note' };
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;

    afterEach(() => { map.remove(); });

    /**
     * Draw the decisions on the units of the lot and the RQA points there, again at each change
     * @param saved Decisions the API has after the next one, or its error
     */
    async function start(content: Partial<RegistryTile> = {}, saved: Partial<SavedDecisions> | string = {}) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit()], rqaPoints: [fakeRqaPoint()], ...content });
        const { answer } = map.socket;
        const decision = typeof saved === 'string'
            ? { status: 'error', error: saved }
            : { status: 'ok', result: { units: {}, rqa: {}, ...saved } };
        map.socket.answer = (event, arg) => (/\.(decide|undoDecision)$/.test(event) ? decision : answer(event, arg));
        panel = map.container.append('div');
        map.service.onChange(draw);
        draw();
    }

    function draw() {
        const units = map.service.units(new geoExtent(FAKE_LOC).padByMeters(1));
        const rqaPoints = map.service.rqaPoints(new geoExtent(FAKE_LOC).padByMeters(1));
        renderDecisions(map.context, panel, decidedPlace(units, rqaPoints));
    }

    const all = (selector: string) => [...panel.node().querySelectorAll(selector)] as HTMLElement[];
    const saved = () => all('li span').map((node) => node.textContent);
    const choices = () => (all('option') as HTMLOptionElement[]).map(({ value }) => value);
    const select = () => all('select')[0] as HTMLSelectElement;
    const textarea = () => all('textarea')[0] as HTMLTextAreaElement;
    const button = () => all('form button')[0] as HTMLButtonElement;
    const requests = () => map.socket.requests.filter(({ event }) => event !== 'propertyRegistry.tile');

    function choose(choice: string, text?: string) {
        select().value = choice;
        select().dispatchEvent(new Event('change'));
        if (text !== undefined) textarea().value = text;
    }

    const NOT_IN_RQA = { addresses: [fakeAddress('12 Rue A', { sources: ['PR'] })] };
    const WITHOUT_NUMBER = { addresses: [fakeAddress('Rue A', { civics: [] })], civic: null };
    it.each<{ description: string; units: Partial<RegistryUnit>[]; rqaPoints: RegistryTile['rqaPoints']; expected: string[] }>([
        {
            description: 'a unit and its RQA point',
            units: [{}],
            rqaPoints: [fakeRqaPoint()],
            expected: ['', 'note', 'postpone', 'probably_demolished', 'report', 'report_mamh', ...IGNORES]
        },
        {
            description: 'a unit whose RQA point is in another lot',
            units: [{}],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 60, 0) })],
            expected: ['', 'note', 'postpone', 'probably_demolished', 'report', 'report_mamh', ...IGNORES]
        },
        {
            description: 'a unit whose RQA point is not found',
            units: [{}],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 60, 0), civic: '14', address: fakeAddress('14 Rue A') })],
            expected: ['', 'note', 'postpone', 'probably_demolished', 'report_mamh', ...IGNORES]
        },
        {
            description: 'a unit the RQA does not have',
            units: [NOT_IN_RQA],
            rqaPoints: [],
            expected: ['', 'note', 'postpone', 'probably_demolished', 'report_missing', 'report_mamh', ...IGNORES]
        },
        {
            description: 'a RQA point alone',
            units: [],
            rqaPoints: [fakeRqaPoint()],
            expected: ['', 'note', 'postpone', 'report', 'report_mamh', ...IGNORES]
        },
        { description: 'a unit without number', units: [WITHOUT_NUMBER], rqaPoints: [], expected: [] }
    ])('has the choices of $description', async ({ units, rqaPoints, expected }) => {
        await start({ units: units.map((unit) => fakeUnit(unit)), rqaPoints });
        expect(choices()).toEqual(expected);
    });

    it.each([
        { choice: 'note', text: ' A note ', sent: { decision: 'note', text: 'A note' } },
        { choice: 'postpone', text: '', sent: { decision: 'postpone', text: null } },
        { choice: 'postpone', text: 'Building site', sent: { decision: 'postpone', text: 'Building site' } },
        { choice: 'probably_demolished', text: '', sent: { decision: 'postpone', text: DEMOLISHED } },
        { choice: 'probably_demolished', text: 'Seen in 2025', sent: { decision: 'postpone', text: `${DEMOLISHED}: Seen in 2025` } },
        { choice: 'report', text: 'Wrong point', sent: { decision: 'report', text: 'Wrong point' } },
        { choice: 'report_mamh', text: '', sent: { decision: 'report_mamh', text: null } },
        { choice: 'ignore_nonexistent', text: undefined, sent: { decision: 'ignore', text: 'Does not exist' } },
        { choice: 'ignore_gone', text: undefined, sent: { decision: 'ignore', text: 'No longer exists' } },
        { choice: 'ignore_gone', text: 'No longer exists: burnt', sent: { decision: 'ignore', text: 'No longer exists: burnt' } },
        { choice: 'ignore_other', text: 'Vacant lot', sent: { decision: 'ignore', text: 'Vacant lot' } }
    ])('saves $choice with the text "$text" on the units and the RQA addresses', async ({ choice, text, sent }) => {
        await start({ rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'] })] });
        choose(choice, text);
        button().click();
        await vi.waitFor(() => expect(requests()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: ['unit-1'], rqaIds: ['rqa-1', 'rqa-2'], ...sent }
        }]));
    });

    it('postpones an RQA point alone, then lists it', async () => {
        const rqa_postponed = { 'rqa-2': { reason: 'Building site', revalidate: false } };
        await start({ units: [], rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'] })] }, { rqa_postponed });
        choose('postpone', 'Building site');
        button().click();
        await vi.waitFor(() => expect(saved()).toEqual([
            'Postponed: Building site. The address is to validate again once its source changes, or after a year.'
        ]));
        expect(requests()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: [], rqaIds: ['rqa-1', 'rqa-2'], decision: 'postpone', text: 'Building site' }
        }]);
    });

    it('reports an address missing in the RQA', async () => {
        await start({ units: [fakeUnit(NOT_IN_RQA)], rqaPoints: [] });
        choose('report_missing');
        button().click();
        await vi.waitFor(() => expect(requests()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: ['unit-1'], rqaIds: [], decision: 'report', text: null }
        }]));
    });

    it('lists what the API has saved, each text once, then empties the form', async () => {
        const report = { kind: 'report' as const, text: null };
        await start(
            { units: [fakeUnit(), fakeUnit({ id: 'unit-2' })], rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'] })] },
            {
                units: { 'unit-1': { postponed: null, remarks: [NOTE] }, 'unit-2': { postponed: null, remarks: [NOTE] } },
                rqa: { 'rqa-1': [report], 'rqa-2': [report] }
            }
        );
        expect(saved()).toEqual([]);
        choose('note', 'A note');
        button().click();
        expect(button().disabled).toBe(true);
        await vi.waitFor(() => expect(button().disabled).toBe(false));
        expect(saved()).toEqual(['Note: A note', 'Reported to the RQA']);
        expect([select().value, textarea().value]).toEqual(['', '']);
    });

    it.each([
        { description: 'without choice', choice: '', text: 'A note' },
        { description: 'with a note without text', choice: 'note', text: '' },
        { description: 'with an ignored address without reason', choice: 'ignore_other', text: '' },
        { description: 'with an ignored address whose default reason is removed', choice: 'ignore_gone', text: '' }
    ])('saves nothing $description', async ({ choice, text }) => {
        await start();
        choose(choice, text);
        button().click();
        expect(button().disabled).toBe(false);
        expect(requests()).toEqual([]);
    });

    it('keeps what is typed when it fails, and tells it', async () => {
        await start({}, 'read only');
        choose('report', 'Wrong point');
        button().click();
        await vi.waitFor(() => expect(map.message()).toBe('The decision is not saved: read only'));
        await vi.waitFor(() => expect(button().disabled).toBe(false));
        expect([select().value, textarea().value]).toEqual(['report', 'Wrong point']);
        expect(saved()).toEqual([]);
    });

    it('keeps what is typed when it is drawn again', async () => {
        await start();
        choose('note', 'Half a no');
        draw();
        expect([select().value, textarea().value]).toEqual(['note', 'Half a no']);
    });

    it('gives the saved text to change it, but not over another one', async () => {
        await start({ units: [fakeUnit({ remarks: [NOTE], postponed: { reason: 'Building site', revalidate: false } })] });
        choose('note');
        expect(textarea().value).toBe('A note');
        choose('postpone');
        expect(textarea().value).toBe('Building site');
        choose('report');
        expect(textarea().value).toBe('');
        textarea().value = 'Typed';
        choose('note');
        expect(textarea().value).toBe('Typed');
    });

    it('replaces the default text of a choice by the one of another choice, but not what is typed', async () => {
        await start();
        choose('ignore_nonexistent');
        expect(textarea().value).toBe('Does not exist');
        choose('ignore_gone');
        expect(textarea().value).toBe('No longer exists');
        choose('ignore_other');
        expect(textarea().value).toBe('');
        choose('ignore_other', 'Vacant lot');
        choose('ignore_gone');
        expect(textarea().value).toBe('Vacant lot');
    });

    it.each([
        { index: 0, decision: 'postpone' },
        { index: 1, decision: 'note' }
    ])('undoes the decision of the list with its button: $decision', async ({ index, decision }) => {
        await start({ units: [fakeUnit({ remarks: [NOTE], postponed: { reason: null, revalidate: false } })] });
        expect(all('li button')).toHaveLength(2);
        all('li button')[index].click();
        await vi.waitFor(() => expect(saved()).toEqual([]));
        expect(requests()).toEqual([{
            event: 'propertyRegistry.undoDecision',
            arg: { unitIds: ['unit-1'], rqaIds: ['rqa-1'], decision }
        }]);
    });
});
