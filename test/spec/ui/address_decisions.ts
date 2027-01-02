import { decidedPlace } from '../../../modules/behavior/decisions';
import type { RegistryTile, RegistryUnit, SavedDecisions } from '../../../modules/core/registry_types';
import { t } from '../../../modules/core/localizer';
import { behaviorErrorLine } from '../../../modules/behavior/error_line';
import { geoExtent, geoSphericalDistance } from '../../../modules/geo';
import { modeBrowse } from '../../../modules/modes';
import { renderDecisions } from '../../../modules/ui/address_decisions';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeArea, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, metersFrom } from '../../fake_address_api';

describe('ui/address_decisions', () => {
    const DEMOLISHED = 'Bâtiment probablement démoli';
    const IGNORES = ['ignore_nonexistent', 'ignore_gone', 'ignore_no_place', 'ignore_other'];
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
    const distance = () => all('input')[0] as HTMLInputElement;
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
            expected: ['', 'note', 'approximate', 'postpone', 'probably_demolished', 'report', 'report_mamh', 'no_postal_code', 'confirm_osm_place', ...IGNORES]
        },
        {
            description: 'a unit whose RQA point is in another lot',
            units: [{}],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 60, 0) })],
            expected: ['', 'note', 'approximate', 'postpone', 'probably_demolished', 'report', 'report_mamh', 'no_postal_code', 'confirm_osm_place', ...IGNORES]
        },
        {
            description: 'a unit whose RQA point is not found',
            units: [{}],
            rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 60, 0), civic: '14', address: fakeAddress('14 Rue A') })],
            expected: ['', 'note', 'approximate', 'postpone', 'probably_demolished', 'report_mamh', 'confirm_osm_place', ...IGNORES]
        },
        {
            description: 'a unit the RQA does not have',
            units: [NOT_IN_RQA],
            rqaPoints: [],
            expected: ['', 'note', 'approximate', 'postpone', 'probably_demolished', 'report_missing', 'report_mamh', 'confirm_osm_place', ...IGNORES]
        },
        {
            description: 'a RQA point alone',
            units: [],
            rqaPoints: [fakeRqaPoint()],
            expected: ['', 'note', 'postpone', 'report', 'report_mamh', 'no_postal_code', 'confirm_osm_place', ...IGNORES]
        },
        { description: 'a unit without number', units: [WITHOUT_NUMBER], rqaPoints: [], expected: [] }
    ])('has the choices of $description', async ({ units, rqaPoints, expected }) => {
        await start({ units: units.map((unit) => fakeUnit(unit)), rqaPoints });
        expect(choices()).toEqual(expected);
    });

    describe('on a unit with several addresses', () => {
        const MISSING = { text: '20 Rue B', reason: 'N\'existe pas' };
        const WITH_BOTH = {
            units: [fakeUnit({
                addresses: [fakeAddress('12 Rue A'), fakeAddress('20 Rue B', { sources: ['PR'] }), fakeAddress('Rue C', { civics: [] })],
                civic: null,
                ignoredAddresses: []
            })]
        };
        const toIgnore = () => all('select')[1] as HTMLSelectElement;
        const sent = () => requests().map(({ arg }) => arg);

        async function ignore(address: string) {
            choose('ignore_nonexistent');
            toIgnore().value = address;
            button().click();
            await vi.waitFor(() => { expect(requests()).toHaveLength(1); });
        }

        it('asks which one to ignore, among those with a number', async () => {
            await start(WITH_BOTH);
            expect(toIgnore().disabled).toBe(true);
            choose('ignore_nonexistent');
            expect(toIgnore().disabled).toBe(false);
            expect([...toIgnore().options].map(({ value }) => value)).toEqual(['', '12 Rue A', '20 Rue B', 'all']);
        });

        it('ignores only this one, then lists it and no longer has it', async () => {
            await start(WITH_BOTH, { units: { 'unit-1': { postponed: null, remarks: [], ignoredAddresses: [MISSING] } } });
            await ignore('20 Rue B');
            expect(sent()).toEqual([{ unitIds: ['unit-1'], rqaIds: [], decision: 'ignore', text: MISSING.reason, address: '20 Rue B' }]);
            await vi.waitFor(() => { expect(saved()).toEqual(['Ignored: 20 Rue B (N\'existe pas)']); });
            const [unit] = map.service.units(new geoExtent(FAKE_LOC).padByMeters(1));
            expect(unit.addresses.map(({ text }) => text)).toEqual(['12 Rue A', 'Rue C']);
            expect(unit.civic).toBe('12');
            expect(toIgnore().options).toHaveLength(0);
        });

        it('ignores all of them', async () => {
            await start(WITH_BOTH);
            await ignore('all');
            expect(sent()).toEqual([{ unitIds: ['unit-1'], rqaIds: ['rqa-1'], decision: 'ignore', text: MISSING.reason }]);
        });

        it('no longer ignores one, which the unit has again', async () => {
            await start({ units: [{ ...WITH_BOTH.units[0], ignoredAddresses: [MISSING] }] });
            expect(saved()).toEqual(['Ignored: 20 Rue B (N\'existe pas)']);
            all('li button')[0].click();
            await vi.waitFor(() => { expect(saved()).toEqual([]); });
            expect(sent()).toEqual([{ unitIds: ['unit-1'], rqaIds: [], decision: 'ignore', address: '20 Rue B' }]);
            const [unit] = map.service.units(new geoExtent(FAKE_LOC).padByMeters(1));
            expect(unit.addresses).toHaveLength(3);
        });

        it('does not ask with an API which would ignore all of them', async () => {
            await start({ units: [{ ...WITH_BOTH.units[0], ignoredAddresses: undefined }] });
            choose('ignore_nonexistent');
            expect(toIgnore().disabled).toBe(true);
        });
    });

    it.each([
        { choice: 'note', text: ' A note ', sent: { decision: 'note', text: 'A note' } },
        { choice: 'postpone', text: '', sent: { decision: 'postpone', text: null } },
        { choice: 'postpone', text: 'Building site', sent: { decision: 'postpone', text: 'Building site' } },
        { choice: 'probably_demolished', text: '', sent: { decision: 'postpone', text: DEMOLISHED } },
        { choice: 'probably_demolished', text: 'Seen in 2025', sent: { decision: 'postpone', text: `${DEMOLISHED}: Seen in 2025` } },
        { choice: 'report', text: 'Wrong point', sent: { decision: 'report', text: 'Wrong point' } },
        { choice: 'report_mamh', text: '', sent: { decision: 'report_mamh', text: null } },
        { choice: 'confirm_osm_place', text: '', sent: { decision: 'confirm_osm_place', text: null } },
        { choice: 'ignore_nonexistent', text: undefined, sent: { decision: 'ignore', text: 'N\'existe pas' } },
        { choice: 'ignore_gone', text: undefined, sent: { decision: 'ignore', text: 'N\'existe plus' } },
        { choice: 'ignore_gone', text: 'N\'existe plus: incendie', sent: { decision: 'ignore', text: 'N\'existe plus: incendie' } },
        { choice: 'ignore_no_place', text: undefined, sent: { decision: 'ignore', text: 'Pas de porte ni de lieu précis' } },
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

    it.each([
        { description: 'only on an area', hasNode: false, choice: 'Accept the address of the area Parc A, without node', label: 'Address accepted on the area Parc A' },
        { description: 'on a node too', hasNode: true, choice: 'Confirm the position of the address node', label: 'Position of the address node confirmed' }
    ])('names what is confirmed for an address $description', async ({ hasNode, choice, label }) => {
        await start({ units: [fakeUnit({ remarks: [{ kind: 'confirm_osm_place', text: null }] })] });
        const tags = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        map.context.history().merge(fakeArea(FAKE_LOC, 40, { ...tags, leisure: 'park', name: 'Parc A' }));
        if (hasNode) map.addNode(FAKE_LOC, tags, 'n1');
        draw();
        expect(saved()).toEqual([label]);
        expect(all('option[value=confirm_osm_place]').map((node) => node.textContent)).toEqual([choice]);
    });

    describe('address on the nodes of two units', () => {
        const OTHER = metersFrom(FAKE_LOC, 30, 0);
        const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        const CONFIRMED = [{ kind: 'confirm_osm_place' as const, text: null }];
        const WARNING = '12 Rue A is on several OSM nodes, each on the door of its own units: possible duplicate. Delete the extra node, or confirm that they are right.';
        const warnings = () => all('.registry-to-process').map((node) => node.textContent);

        /** Without the list of the sector, which is not loaded before Next address */
        async function startWithOther(
            unit: Partial<RegistryUnit> = {},
            other: Partial<RegistryUnit> = {},
            [tags, otherTags]: Record<string, string>[] = [{}, {}]
        ) {
            await start({ units: [fakeUnit({ aligned: true, ...unit }), fakeUnit({ id: 'other', loc: OTHER, aligned: true, ...other })] });
            map.addNode(FAKE_LOC, { ...TAGS, ...tags }, 'n1');
            map.addNode(OTHER, { ...TAGS, ...otherTags }, 'n2');
            draw();
        }

        it.each<{ description: string; unit?: Partial<RegistryUnit>; other?: Partial<RegistryUnit>; tags?: Record<string, string>[]; expected: string[] }>([
            { description: 'not confirmed', expected: [WARNING] },
            { description: 'confirmed', unit: { remarks: CONFIRMED }, expected: [] },
            { description: 'confirmed at the other node', other: { remarks: CONFIRMED }, expected: [] },
            { description: 'postponed', unit: { postponed: { reason: null, revalidate: false } }, expected: [] },
            { description: 'with the same unit number', tags: [{ 'addr:unit': '1' }, { 'addr:unit': '1' }], expected: [WARNING] },
            { description: 'with other unit numbers', tags: [{ 'addr:unit': '1' }, { 'addr:unit': '2' }], expected: [] }
        ])('warns of a possible duplicate until it is settled: $description', async ({ unit, other, tags, expected }) => {
            await startWithOther(unit, other, tags);
            expect(warnings()).toEqual(expected);
        });

        it('is named in the action and once it is confirmed', async () => {
            await startWithOther({ remarks: CONFIRMED });
            expect(saved()).toEqual(['Nodes with the same address confirmed: not duplicates']);
            expect(all('option[value=confirm_osm_place]').map((node) => node.textContent))
                .toEqual(['Confirm that the nodes with the same address are not duplicates']);
        });
    });

    describe('approximate point', () => {
        /** To the farthest corner of the lot of 20 m, from its center */
        const PROPOSED = 15;
        const LABEL = 'Approximate point: at most 40 m from the right place';
        const line = () => map.context.surface().node()!.querySelector('.registry-error-line');
        const unit = () => map.service.getError('unit-1')!.units[0];
        /** Length of the line on the ground, in metres */
        function lineMeters() {
            const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((name) => Number(line()!.querySelector('line')!.getAttribute(name)));
            const { projection } = map.context;
            return geoSphericalDistance(projection.invert([x1, y1]), projection.invert([x2, y2]));
        }
        function type(value: string) {
            distance().value = value;
            distance().dispatchEvent(new Event('input'));
        }

        beforeEach(async () => {
            await start();
            behaviorErrorLine(map.context)();
        });

        it('proposes the distance to the farthest corner of the lot, with its line, without changing anything', () => {
            expect(line()).toBeNull();
            expect(distance().disabled).toBe(true);
            choose('approximate');
            expect(distance().value).toBe(String(PROPOSED));
            expect(textarea().classList.contains('hide')).toBe(true);
            expect(lineMeters()).toBeCloseTo(PROPOSED, 0);
            expect(unit().approximate).toBe(false);
            choose('note');
            expect(line()).toBeNull();
            expect(textarea().classList.contains('hide')).toBe(false);
        });

        it('saves the typed distance, lists it, then undoes it', () => {
            choose('approximate');
            type('40');
            expect(lineMeters()).toBeCloseTo(40, 0);
            button().click();
            expect(unit()).toMatchObject({ aligned: true, approximate: true, maxErrorM: 40 });
            expect([saved(), line(), select().value, distance().value]).toEqual([[LABEL], null, 'approximate', '40']);
            distance().dispatchEvent(new Event('focus'));
            expect(lineMeters()).toBeCloseTo(40, 0);
            (all('li button')[0] as HTMLButtonElement).click();
            expect(unit()).toMatchObject({ approximate: false, maxErrorM: null });
            map.context.enter(modeBrowse(map.context) as any);
            expect([line(), select().value]).toEqual([null, '']);
        });

        it.each(['', '0', '1.5'])('does not save the distance "%s"', (value) => {
            choose('approximate');
            type(value);
            button().click();
            expect(unit().approximate).toBe(false);
        });

        it('changes the distance with the end of the line, kept when the panel is drawn again', () => {
            choose('approximate');
            const end = metersFrom(FAKE_LOC, 29.5, 0);
            const center = map.center();
            map.mouse('mousedown', FAKE_LOC, { on: line()!.querySelector('.handle')!, buttons: 1 });
            map.mouse('mousemove', end, { buttons: 1 });
            map.mouse('mouseup', end);
            map.mouse('mousemove', FAKE_LOC);
            draw();
            expect(distance().value).toBe('30');
            expect(lineMeters()).toBeCloseTo(30, 0);
            expect(map.center()).toEqual(center);
            expect(map.context.mode()!.id).toBe('browse');
        });

        it('gives the choice up with the next selection', () => {
            choose('approximate');
            map.context.enter(modeBrowse(map.context) as any);
            draw();
            expect([line(), select().value]).toEqual([null, '']);
        });

        it('keeps its line when another panel is drawn', () => {
            choose('approximate');
            const units = map.service.units(new geoExtent(FAKE_LOC).padByMeters(1));
            renderDecisions(map.context, map.container.append('div'), { units, rqaPoints: [] });
            expect(lineMeters()).toBeCloseTo(PROPOSED, 0);
        });
    });

    it('removes a postponed address still in OSM with its button', async () => {
        await start({ units: [fakeUnit({ postponed: { reason: null, revalidate: false } })] });
        const stillInOsm = () => all('.registry-still-in-osm')[0];
        expect(stillInOsm()).toBeUndefined();
        const { id } = map.addNode(metersFrom(FAKE_LOC, 5, 0), { 'addr:housenumber': '12', 'addr:street': 'Rue A' });
        draw();
        stillInOsm().querySelector('button')!.click();
        expect(map.context.hasEntity(id)).toBeUndefined();
        expect(stillInOsm()).toBeUndefined();
        expect(requests()).toEqual([]);
    });

    it('tells what is left to do for an address of the list of the sector, until it is done', async () => {
        await start({ units: [], rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'] })] });
        const { answer } = map.socket;
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.addressesToProcess'
                ? { status: 'ok', result: [{ unitId: null, rqaId: 'rqa-2', lon: FAKE_LOC[0], lat: FAKE_LOC[1], problem: 'to_validate' }] }
                : answer(event, arg)
        );
        const left = () => all('.registry-to-process').map((node) => node.textContent);
        expect(left()).toEqual([]);
        // The list is loaded by the panel, drawn again once it is received
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(left()).toEqual([t('address_validation.next_address_to_validate', { addresses: '12 Rue A' })]));
        draw();
        expect(map.socket.requests.filter(({ event }) => event === 'propertyRegistry.addressesToProcess')).toHaveLength(1);
        map.addNode(FAKE_LOC, { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1' });
        draw();
        expect(left()).toEqual([]);
    });

    it.each([
        { aligned: false, expected: ['12 Rue A is not aligned yet: put its point on its door.'] },
        { aligned: true, expected: [] }
    ])('tells whether a unit of the sector is to align, without its list: aligned $aligned', async ({ aligned, expected }) => {
        const unit = fakeUnit({ id: 'unit-1', aligned });
        const content = { lots: [fakeLot()], units: [unit], rqaPoints: [fakeRqaPoint()] };
        await start(content);
        map.answer(content, fakeSector({ units: [['unit-1', ...FAKE_LOC]] }));
        await map.service.sector.follow(FAKE_LOC);
        draw();
        expect(all('.registry-to-process').map((node) => node.textContent)).toEqual(expected);
    });

    describe('state of an address without anything to do', () => {
        const COMPLETE_TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1' };
        const CONTENT = { units: [fakeUnit({ aligned: true })], rqaPoints: [] };
        const LISTED = { unitId: 'unit-1', rqaId: null, lon: FAKE_LOC[0], lat: FAKE_LOC[1], problem: 'not_in_osm' };
        const state = () => all('.registry-to-process, .registry-nothing-to-do').map((node) => node.textContent);

        /** Draw them with this answer of the API for the list of the sector */
        async function startWithList(list: unknown, sector = fakeSector()) {
            await start(CONTENT);
            map.answer(CONTENT, sector);
            const { answer } = map.socket;
            map.socket.answer = (event, arg) => (event === 'propertyRegistry.addressesToProcess' ? list : answer(event, arg));
            map.addNode(FAKE_LOC, COMPLETE_TAGS, 'n1');
            await map.service.sector.follow(FAKE_LOC);
            draw();
        }

        it.each([
            { description: 'not in the list', list: [] },
            { description: 'in the list, added to OSM since', list: [LISTED] }
        ])('tells that nothing is left to do: $description', async ({ list }) => {
            await startWithList({ status: 'ok', result: list });
            await vi.waitFor(() => expect(state()).toEqual(['Nothing is left to do for this address: “Next address” passes over it.']));
        });

        it('tells that it is not known before the OSM data is loaded', async () => {
            await startWithList({ status: 'ok', result: [LISTED] });
            map.isDataLoaded.mockReturnValue(false);
            await vi.waitFor(() => {
                draw();
                expect(state()).toEqual([t('address_validation.next_address_not_loaded')]);
            });
        });

        it('tells that it is not known before the sector is loaded', async () => {
            await start(CONTENT);
            expect(state()).toEqual([t('address_validation.next_address_not_loaded')]);
        });

        it('tells that the list is being loaded', async () => {
            await startWithList(new Promise(() => {}));
            expect(state()).toEqual(['Looking for what is left to do in Secteur A…']);
        });

        it('tells why the list is not received', async () => {
            await startWithList({ status: 'error', error: 'No database' });
            await vi.waitFor(() => expect(state()).toEqual([t('address_validation.load_failed', { error: 'No database' })]));
        });

        it('tells that the address is in another sector', async () => {
            await startWithList({ status: 'ok', result: [] }, fakeSector({ loc: metersFrom(FAKE_LOC, 20_000, 0) }));
            expect(state()).toEqual(['This address is not in the sector Secteur A: what is left to do for it is not known.']);
        });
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

    it('decides that an address has no postal code, then that it has one, its OSM tags following', async () => {
        const tags = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:city': 'Laval' };
        const whole = { ...tags, 'addr:postcode': 'H7X 1A1' };
        await start({ units: [], rqaPoints: [fakeRqaPoint({ osmTags: whole })] });
        const osmTags = () => map.service.rqaPoints(new geoExtent(FAKE_LOC).padByMeters(1))[0].osmTags;
        /** Make the API save these decisions, and give these tags from then on */
        function answerWith(remarks: SavedDecisions['rqa'][string], after: Tags) {
            const { answer } = map.socket;
            map.socket.answer = (event, arg) => {
                if (!/\.(decide|undoDecision)$/.test(event)) return answer(event, arg);
                map.socket.answer = (other, otherArg) => (
                    other === 'propertyRegistry.tile'
                        ? { status: 'ok', result: { lots: [], formerYear: null, units: [], rqaPoints: [fakeRqaPoint({ osmTags: after })] } }
                        : answer(other, otherArg)
                );
                return { status: 'ok', result: { units: {}, rqa: { 'rqa-1': remarks } } };
            };
        }

        answerWith([{ kind: 'no_postal_code', text: 'Station' }], tags);
        choose('no_postal_code', 'Station');
        button().click();
        await vi.waitFor(() => expect(osmTags()).toEqual(tags));
        expect(saved()).toEqual(['No postal code: Station']);
        answerWith([], whole);
        all('li button')[0].click();
        await vi.waitFor(() => expect(osmTags()).toEqual(whole));
        expect(saved()).toEqual([]);
        expect(requests().map(({ event, arg }) => [event, (arg as { decision: string }).decision])).toEqual([
            ['propertyRegistry.decide', 'no_postal_code'],
            ['propertyRegistry.undoDecision', 'no_postal_code']
        ]);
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

    it('lists what the API has saved, each text once, then selects the active action', async () => {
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
        expect([select().value, textarea().value]).toEqual(['report', '']);
    });

    const POSTPONED = { reason: null, revalidate: false };
    it.each<{ description: string; unit: Partial<RegistryUnit>; expected: [choice: string, text: string] }>([
        { description: 'nothing saved', unit: {}, expected: ['', ''] },
        { description: 'a postponed address', unit: { postponed: POSTPONED }, expected: ['postpone', ''] },
        {
            description: 'a building probably demolished',
            unit: { postponed: { reason: `${DEMOLISHED}: Seen in 2025`, revalidate: false } },
            expected: ['probably_demolished', 'Seen in 2025']
        },
        { description: 'an address to validate again', unit: { postponed: { reason: null, revalidate: true } }, expected: ['', ''] },
        {
            description: 'an address which no longer exists',
            unit: { remarks: [{ kind: 'ignore', text: 'N\'existe plus: incendie' }] },
            expected: ['ignore_gone', 'N\'existe plus: incendie']
        },
        {
            description: 'an address without door nor precise place',
            unit: { remarks: [{ kind: 'ignore', text: 'Pas de porte ni de lieu précis' }] },
            expected: ['ignore_no_place', 'Pas de porte ni de lieu précis']
        },
        {
            description: 'an address ignored for another reason',
            unit: { remarks: [{ kind: 'ignore', text: 'Vacant lot' }] },
            expected: ['ignore_other', 'Vacant lot']
        },
        { description: 'an address with a note', unit: { remarks: [NOTE] }, expected: ['note', 'A note'] },
        { description: 'a postponed address with a note', unit: { remarks: [NOTE], postponed: POSTPONED }, expected: ['postpone', ''] },
        {
            description: 'an address reported as missing in the RQA',
            unit: { ...NOT_IN_RQA, remarks: [{ kind: 'report', text: 'New street' }] },
            expected: ['report_missing', 'New street']
        }
    ])('selects the active action of $description', async ({ unit, expected }) => {
        await start({ units: [fakeUnit(unit)], rqaPoints: [] });
        expect([select().value, textarea().value]).toEqual(expected);
        expect(distance().parentElement!.classList.contains('hide')).toBe(true);
    });

    it('selects no action once the active one is undone', async () => {
        await start({ units: [fakeUnit({ postponed: { reason: 'Building site', revalidate: false } })] });
        all('li button')[0].click();
        await vi.waitFor(() => expect(saved()).toEqual([]));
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
        expect(textarea().value).toBe('N\'existe pas');
        choose('ignore_gone');
        expect(textarea().value).toBe('N\'existe plus');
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
