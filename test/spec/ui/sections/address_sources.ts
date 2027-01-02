import { actionDeleteNode } from '../../../../modules/actions';
import { t } from '../../../../modules/core/localizer';
import { prefs } from '../../../../modules/core/preferences';
import type { AddressDetails, RegistryTile, RqaChange, Warning } from '../../../../modules/core/registry_types';
import { uiEntityEditor } from '../../../../modules/ui/entity_editor';
import { uiSectionsAddressSources } from '../../../../modules/ui/sections/address_sources';
import { addressMap } from '../../../address_map';
import {
    FAKE_LOC,
    fakeAddress,
    fakeDestroyed,
    fakeDgeqDetails,
    fakeLot,
    fakeRqaDetails,
    fakeRqaPoint,
    fakeUnit,
    fakeWarning,
    metersFrom
} from '../../../fake_address_api';

const DOOR = metersFrom(FAKE_LOC, 5, 0);
const EVERYWHERE = { addresses: [fakeAddress('12 Rue A', { sources: ['PR', 'RQA', 'DGEQ'] })] };

describe('ui/sections/address_sources', () => {
    let map: Awaited<ReturnType<typeof addressMap>>;
    let panel: any;
    let sections: any[];

    afterEach(() => {
        vi.useRealTimers();
        for (const key of ['registry_units', 'rqa_addresses', 'dgeq_addresses']) prefs(`disclosure.${key}.expanded`, null);
        map.remove();
    });

    async function start({ content, details = {}, warnings }: {
        content?: Partial<RegistryTile>;
        details?: Partial<AddressDetails>;
        warnings?: Warning[];
    } = {}) {
        map = await addressMap({ lots: [fakeLot()], units: [fakeUnit(EVERYWHERE)], rqaPoints: [fakeRqaPoint()], ...content }, undefined, warnings);
        map.addNode(DOOR, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1');
        map.addNode(metersFrom(FAKE_LOC, 300, 0), { amenity: 'bench' }, 'n2');
        const answer = map.socket.answer;
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.addressDetails'
                ? { status: 'ok', result: { rqa: [], dgeq: [], ...details } }
                : answer(event, arg)
        );
        panel = map.container.append('div');
        const { first, others } = uiSectionsAddressSources(map.context);
        sections = [...first, ...others];
        show(['n1']);
    }

    function show(ids: string[]) {
        for (const section of sections) section.entityIDs(ids).render(panel);
    }

    const all = (selector: string) => [...panel.node().querySelectorAll(selector)] as HTMLElement[];
    const texts = (selector: string) => all(selector).map((node) => node.textContent);
    const titles = () => texts('.section:not(.hide) .hide-toggle-text');
    const expand = (name: string) => { all(`.section-${name} summary`)[0].click(); };
    const rows = (name: string) => all(`.section-${name} tr`)
        .map((row) => [row.querySelector('th')!.textContent, row.querySelector('td')!.textContent]);
    const detailsRequests = () => map.socket.requests.filter(({ event }) => event === 'propertyRegistry.addressDetails');
    const title = (key: string) => t(`address_validation.details.${key}`);

    it('tells what is left to do for an OSM address far from its unit', async () => {
        const far = metersFrom(FAKE_LOC, 60, 0);
        await start({ content: { lots: [fakeLot()], units: [fakeUnit({ ...EVERYWHERE, aligned: true })], rqaPoints: [fakeRqaPoint()] } });
        const { answer } = map.socket;
        const [lon, lat] = FAKE_LOC;
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.addressesToProcess'
                ? { status: 'ok', result: [{ unitId: 'unit-1', rqaId: null, lon, lat, problem: 'to_correct_in_osm' }] }
                : answer(event, arg)
        );
        map.addNode(far, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n3');
        await map.service.sector.follow(FAKE_LOC);
        show(['n3']);
        await vi.waitFor(() => expect(texts('.registry-to-process')).toEqual([
            t('address_validation.next_address_to_correct_in_osm', { addresses: '12 Rue A' })
        ]));
    });

    it('has a collapsed section for each source with the address, without request', async () => {
        await start();
        expect(titles()).toEqual(['Actions and notes', 'Property registry', 'RQA', 'DGEQ']);
        expect(all('details').map((node) => (node as HTMLDetailsElement).open)).toEqual([true, false, false, false]);
        expect(all('table')).toEqual([]);
        expect(detailsRequests()).toEqual([]);
    });

    it('shows the destroyed RQA addresses of the lot, not collapsed', async () => {
        await start({ content: { destroyedAddresses: [fakeDestroyed()] } });
        expect(texts('.registry-destroyed')).toEqual([t('address_validation.destroyed.panel', { address: '10 Rue A', date: '2026-02-01' })]);
        show(['n2']);
        expect(texts('.section:not(.hide) .registry-destroyed')).toEqual([]);
    });

    it('has the changes of the RQA addresses, the last ones first, only while the history is shown', async () => {
        const change = (properties: Partial<RqaChange>): RqaChange => (
            { version: '2026-03-01', address: '12 Rue A', kind: 'point', oldValue: null, newValue: null, ...properties }
        );
        await start({ details: { rqa: [fakeRqaDetails()], rqaChanges: [
            change({ version: '2026-02-01', kind: 'added' }),
            change({ newValue: '25' }),
            change({ kind: 'lot', oldValue: '1234567', newValue: null }),
            change({ version: '2026-04-01', kind: 'postal_code', oldValue: 'H7X1A1', newValue: 'H7X1A2' })
        ] } });
        expand('rqa-addresses');
        await vi.waitFor(() => expect(rows('rqa-addresses')).not.toEqual([]));
        expect(texts('.address-changes li')).toEqual([]);
        map.service.showHistory(true);
        show(['n1']);
        expect(texts('.address-changes li')).toEqual([
            '2026-04-01 · 12 Rue A · postal code: H7X 1A1 → H7X 1A2',
            '2026-03-01 · 12 Rue A · declared lot: 1 234 567 → –',
            '2026-03-01 · 12 Rue A · point moved: 25 m',
            '2026-02-01 · 12 Rue A · added to the RQA'
        ]);
        map.service.showHistory(false);
        show(['n1']);
        expect(texts('.address-changes li')).toEqual([]);
    });

    it('has the form adding an address the RQA does not have to the entrance of its unit', async () => {
        const unit = fakeUnit({ aligned: true, addresses: [fakeAddress('12 Rue A', { sources: ['PR'] })] });
        await start({ content: { units: [unit], rqaPoints: [] } });
        const forms = () => all('.section-registry-add-address:not(.hide) form');
        expect(all('.section-registry-add-address:not(.hide)')).toEqual([]);
        map.context.perform(actionDeleteNode('n1'), 'delete');
        map.addNode(FAKE_LOC, { entrance: 'main' }, 'n3');
        show(['n3']);
        expect(forms()).toHaveLength(1);
        forms()[0].querySelector('input')!.value = 'H7X 1A1';
        forms()[0].querySelector('button')!.click();
        expect(map.context.entity('n3').tags).toMatchObject({ entrance: 'main', 'addr:housenumber': '12', 'addr:postcode': 'H7X 1A1' });
        show(['n3']);
        expect(forms()).toEqual([]);
    });

    it('has the actions and notes, not collapsed, with what is saved on the units and the RQA addresses', async () => {
        await start({ content: {
            units: [fakeUnit({ ...EVERYWHERE, remarks: [{ kind: 'note', text: 'A note' }] })],
            rqaPoints: [fakeRqaPoint({ remarks: [{ kind: 'report', text: null }] })]
        } });
        const saved = () => texts('.section:not(.hide) .registry-decisions li span');
        expect(saved()).toEqual(['Note: A note', 'Reported to the RQA']);
        show(['n2']);
        expect(saved()).toEqual([]);
    });

    it('has the decisions of another RQA address at the same point, apart from the ones of the door', async () => {
        const other = fakeRqaPoint({ ids: ['rqa-2'], loc: DOOR, civic: '1250', address: fakeAddress('1250 Rue B', { sources: ['RQA'] }) });
        await start({ content: { units: [fakeUnit({ ...EVERYWHERE, loc: DOOR, aligned: true })], rqaPoints: [fakeRqaPoint({ loc: DOOR }), other] } });
        expect(texts('.registry-place h3')).toEqual(['12 Rue A', '1250 Rue B']);
        const form = all('.registry-place form')[1];
        form.querySelector('select')!.value = 'ignore_nonexistent';
        form.querySelector('select')!.dispatchEvent(new Event('change'));
        form.querySelector('button')!.click();
        const decisions = () => map.socket.requests.filter(({ event }) => event === 'propertyRegistry.decide');
        await vi.waitFor(() => expect(decisions()).toEqual([{
            event: 'propertyRegistry.decide',
            arg: { unitIds: [], rqaIds: ['rqa-2'], decision: 'ignore', text: 'N\'existe pas' }
        }]));
        expect(map.context.hasEntity('n1')).toBeDefined();
    });

    it.each([
        { description: 'in its lot', loc: FAKE_LOC },
        { description: 'out of its lot', loc: metersFrom(DOOR, 60, 0) }
    ])('has the decisions of each RQA address of a node with several numbers, $description', async ({ loc }) => {
        const rqaPoints = ['12', '14'].map((civic) => fakeRqaPoint({ ids: [`rqa-${civic}`], loc, civic, address: fakeAddress(`${civic} Rue A`) }));
        await start({ content: { units: [], rqaPoints } });
        await vi.waitFor(() => expect(map.service.getError('rqa-12')).toBeDefined());
        map.addNode(DOOR, { 'addr:housenumber': '12;14', 'addr:street': 'Rue A' }, 'n3');
        show(['n3']);
        expect(texts('.registry-place h3')).toEqual(['12 Rue A', '14 Rue A']);
    });

    it('shows what the RQA and the DGEQ know of each address apart', async () => {
        await start({ details: {
            rqa: [fakeRqaDetails({ id: 'a', category: 'SACO' }), fakeRqaDetails({ id: 'b', civic: '14' }), fakeRqaDetails({ id: 'c', civic: '14' })],
            dgeq: [fakeDgeqDetails({ id: 1, civic: '12' }), fakeDgeqDetails({ id: 2, civic: '14' })]
        } });
        expand('rqa-addresses');
        expand('dgeq-addresses');
        const shown = (name: string, key: string) => rows(name).filter(([title_]) => title_ === title(key)).map(([, value]) => value);
        await vi.waitFor(() => expect(shown('rqa-addresses', 'address')).toEqual(['12 Rue A', '14 Rue A']));
        expect(shown('rqa-addresses', 'category')).toEqual(['SACO (No match)', 'RESI (Residential)']);
        expect(shown('rqa-addresses', 'id')).toEqual(['a', 'b, c']);
        expect(all('.section-rqa-addresses table')).toHaveLength(2);
        expect(shown('dgeq-addresses', 'id')).toEqual(['1', '2']);
    });

    it('shows the code alone of an RQA category which is not known', async () => {
        await start({ details: { rqa: [fakeRqaDetails({ category: 'ABCD' })] } });
        expand('rqa-addresses');
        await vi.waitFor(() => expect(rows('rqa-addresses')).toContainEqual([title('category'), 'ABCD']));
    });

    it('has no title for the only address of the door', async () => {
        await start();
        expect(texts('.registry-place h3')).toEqual([]);
    });

    it.each([
        { description: 'the one around with its address', meters: 60, expected: ['Actions and notes'] },
        { description: 'not one too far to be the same', meters: 155, expected: [] }
    ])('takes the decisions of an address whose RQA point is out of its lot on $description', async ({ meters, expected }) => {
        await start({ content: { units: [], rqaPoints: [fakeRqaPoint({ loc: metersFrom(DOOR, meters, 0) })] } });
        await vi.waitFor(() => expect(map.service.getError('rqa-1')).toBeDefined());
        show(['n1']);
        expect(titles()).toEqual(expected);
    });

    it('makes the point of an OSM address without unit approximate, in its tag, then exact', async () => {
        await start({ content: { units: [], rqaPoints: [fakeRqaPoint({ loc: metersFrom(DOOR, 60, 0) })] } });
        await vi.waitFor(() => expect(map.service.getError('rqa-1')).toBeDefined());
        panel.html('');
        const editor = uiEntityEditor(map.context) as any;
        editor.state('select').entityIDs(['n1'])(panel);
        const form = all('.registry-decisions form')[0] as HTMLFormElement;
        const accuracy = () => map.context.entity('n1').tags['accuracy:meters'];

        form.querySelector('select')!.value = 'approximate';
        form.querySelector('select')!.dispatchEvent(new Event('change'));
        const input = form.querySelector('input')!;
        expect(input.valueAsNumber).toBeGreaterThan(0);
        input.value = '40';
        input.dispatchEvent(new Event('input'));
        form.querySelector('button')!.click();
        expect(accuracy()).toBe('40');
        await vi.waitFor(() => expect(texts('.registry-decisions li span')).toEqual(['Approximate point: at most 40 m from the right place']));
        all('.registry-decisions li button')[0].click();
        expect(accuracy()).toBeUndefined();
        map.context.undo();
        expect(accuracy()).toBe('40');
    });

    it('is at the end of the panel of iD', async () => {
        await start();
        panel.html('');
        (uiEntityEditor(map.context) as any).state('select').entityIDs(['n1'])(panel);
        expect(titles().slice(-3)).toEqual(['Property registry', 'RQA', 'DGEQ']);
    });

    it.each([
        {
            description: 'the property registry',
            content: { units: [fakeUnit({ addresses: [fakeAddress('12 Rue A', { sources: ['PR'] })] })], rqaPoints: [] },
            expected: ['Actions and notes', 'Property registry']
        },
        { description: 'the RQA', content: { units: [] }, expected: ['Actions and notes', 'RQA'] },
        { description: 'none of them', content: { units: [], rqaPoints: [] }, expected: [] }
    ])('has only the sections of $description when the others do not have the address', async ({ content, expected }) => {
        await start({ content });
        expect(titles()).toEqual(expected);
    });

    it.each([
        { description: 'another element', ids: ['n2'] },
        { description: 'several elements', ids: ['n1', 'n2'] },
        { description: 'nothing', ids: [] }
    ])('has no section for $description', async ({ ids }) => {
        await start();
        show(ids);
        expect(titles()).toEqual([]);
    });

    it('shows the units and the number of their lot, and follows them', async () => {
        await start();
        expand('registry-units');
        expect(texts('.section-registry-units .registry-unit h3')).toEqual(['12 Rue AOSM PR RQA DGEQ']);
        expect(rows('registry-units')[0]).toEqual(['Lot', '1']);
        const position = () => rows('registry-units')[1][1];
        expect(position()).toBe('to align');
        const { service } = map;
        service.replay(service.movesTo({ units: service.getError('unit-1')!.units, rqaPoints: [] }, DOOR), 'to');
        await vi.waitFor(() => expect(position()).toBe('on its door'));
    });

    it('shows what the RQA knows of the address, asked once', async () => {
        await start({
            details: {
                rqa: [fakeRqaDetails({
                    postalCode: 'G4T6A6',
                    municipality: 'Laval',
                    borough: 'Sainte-Rose',
                    unitCount: 1,
                    lots: '1234567,2345678',
                    assessmentId: '804847398510000000',
                    createdOn: '2020-01-31',
                    modifiedOn: '2026-02-01'
                })]
            }
        });
        expand('rqa-addresses');
        expect(texts('.section-rqa-addresses .address-details-state')).toEqual([title('loading')]);
        await vi.waitFor(() => expect(rows('rqa-addresses')).toEqual([
            [title('address'), '12 Rue A'],
            [title('postal_code'), 'G4T 6A6'],
            [title('municipality'), 'Laval'],
            [title('borough'), 'Sainte-Rose'],
            [title('state'), 'Certifiée'],
            [title('positioning'), 'Géocodée'],
            [title('category'), 'RESI (Residential)'],
            [title('unit_count'), '1'],
            [title('lots'), '1 234 567, 2 345 678'],
            [title('assessment_id'), '804847398510000000'],
            [title('created_on'), '2020-01-31'],
            [title('modified_on'), '2026-02-01'],
            [title('id'), 'rqa-1']
        ]));
        expect(all('.address-details-state')).toEqual([]);
        expand('dgeq-addresses');
        show(['n1']);
        expect(detailsRequests().map(({ arg }) => arg)).toEqual([{ unitIds: ['unit-1'], rqaIds: ['rqa-1'], civics: ['12'] }]);
    });

    it('writes once the values shared by the units of a building, and the first ones of the others', async () => {
        const dgeq = Array.from({ length: 25 }, (_, i) => fakeDgeqDetails({ id: i, unitNumber: `${101 + i}`, category: 'C', categoryDescription: 'Commerciale' }));
        await start({ details: { dgeq } });
        expand('dgeq-addresses');
        const units = Array.from({ length: 20 }, (_, i) => 101 + i).join(', ');
        await vi.waitFor(() => expect(rows('dgeq-addresses').slice(0, 3)).toEqual([
            [title('address'), '12'],
            [title('unit_number'), `${units}, +5`],
            [title('category'), 'Commerciale (C)']
        ]));
    });

    it('does not show the answer about an address left since', async () => {
        await start({ details: { rqa: [fakeRqaDetails()] } });
        expand('rqa-addresses');
        show(['n2']);
        await new Promise((resolve) => { window.setTimeout(resolve, 20); });
        expect(all('.section-rqa-addresses tr')).toEqual([]);
        show(['n1']);
        await vi.waitFor(() => expect(rows('rqa-addresses')).not.toEqual([]));
    });

    it('tells why nothing comes, and asks again the next time', async () => {
        await start({ details: { rqa: [fakeRqaDetails()] } });
        const { answer } = map.socket;
        map.socket.answer = () => ({ status: 'error', error: 'no table' });
        expand('rqa-addresses');
        const state = () => texts('.section-rqa-addresses .address-details-state');
        await vi.waitFor(() => expect(state()).toEqual([t('address_validation.load_failed', { error: 'no table' })]));
        map.socket.answer = answer;
        show(['n2']);
        show(['n1']);
        await vi.waitFor(() => expect(rows('rqa-addresses')).not.toEqual([]));
    });

    it('tells to start the API again when it does not know this request', async () => {
        await start();
        vi.useFakeTimers();
        map.socket.answer = () => new Promise(() => {});
        expand('dgeq-addresses');
        await vi.advanceTimersByTimeAsync(10_000);
        expect(texts('.section-dgeq-addresses .address-details-state')).toEqual([t('address_validation.load_failed', { error: title('no_answer') })]);
    });

    it('shows the addresses to check of the units, with the button to keep them', async () => {
        const warning = fakeWarning({ ids: ['z'], loc: metersFrom(FAKE_LOC, 200, 0) });
        await start({ warnings: [warning] });
        await map.service.sector.follow(FAKE_LOC);
        const shown = () => texts('.section-registry-warnings:not(.hide) .registry-warning p');
        await vi.waitFor(() => expect(shown()).toEqual(['12 Rue A (RQA) is in the lot of another number.']));
        all('.registry-warning button')[0].click();
        await vi.waitFor(() => expect(shown()).toEqual([]));
    });
});
