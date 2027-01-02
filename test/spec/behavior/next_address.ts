import { actionDeleteNode } from '../../../modules/actions/delete_node';
import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { takeDecision } from '../../../modules/behavior/decisions';
import { goToNextAddress } from '../../../modules/behavior/next_address';
import { t } from '../../../modules/core/localizer';
import type { AddressToProcess, RegistryTile, Sector, Warning } from '../../../modules/core/registry_types';
import type { Vec2 } from '../../../modules/geo/vector';
import { modeAddPoint, modeBrowse, modeSelectError } from '../../../modules/modes';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeArea, fakeLot, fakeRqaPoint, fakeSector, fakeUnit, fakeWarning, metersFrom } from '../../fake_address_api';

/** Places from south to north, too far from each other for an OSM address of one to be the one of another */
const [A, B, C, D] = [0, 200, 400, 600].map((north) => metersFrom(FAKE_LOC, 0, north));

const OSM_TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
/** With all the tags of its RQA point */
const COMPLETE_TAGS = { ...OSM_TAGS, 'addr:city': 'Laval', 'addr:postcode': 'H7X 1A1' };

function toProcess({ loc = B, ...properties }: Partial<AddressToProcess> & { loc?: Vec2 } = {}): AddressToProcess {
    return { unitId: 'b', rqaId: null, lon: loc[0], lat: loc[1], problem: 'not_in_osm', ...properties };
}

type SettledCase = {
    description: string;
    address?: Partial<AddressToProcess>;
    content?: Partial<RegistryTile>;
    /** Tags of an OSM node */
    osm?: Tags;
    /** Where it is, on B by default */
    osmLoc?: Vec2;
    isPassed: boolean;
};

describe('behavior/next_address', () => {
    const EVENT = 'propertyRegistry.addressesToProcess';
    const SAVED_EVENT = 'propertyRegistry.savedAddressesToProcess';
    const SECTOR = fakeSector({ units: [['a', ...A], ['d', ...D]] });
    const CONTENT: Partial<RegistryTile> = {
        units: [
            fakeUnit({ id: 'a', loc: A }),
            fakeUnit({ id: 'b', loc: B, aligned: true }),
            fakeUnit({ id: 'c', loc: C, aligned: true }),
            fakeUnit({ id: 'd', loc: D })
        ]
    };
    let map: Awaited<ReturnType<typeof addressMap>>;

    afterEach(() => { map.remove(); });

    /** Make the API answer the list of the sector with this */
    function answerList(answer: () => unknown) {
        const { answer: others } = map.socket;
        map.socket.answer = (event, arg) => (event === EVENT ? answer() : others(event, arg));
    }

    async function start(
        list: AddressToProcess[] | null,
        { content = CONTENT, sector = SECTOR, warnings = [] }: {
            content?: Partial<RegistryTile>; sector?: Sector | null; warnings?: Warning[];
        } = {}
    ) {
        map = await addressMap(content, sector, warnings);
        behaviorAddressPoints(map.context)();
        await map.service.sector.follow(FAKE_LOC);
        await vi.waitFor(() => expect(map.service.warnings.list()).not.toBeNull());
        if (!list) return;
        answerList(() => ({ status: 'ok', result: list }));
        await map.service.toProcess.load(map.service.sector.current()!);
        for (const loc of [A, B, C, D]) map.service.loadTilesAround(loc);
        const units = content.units ?? [];
        await vi.waitFor(() => expect(units.every(({ id }) => map.service.getError(id))).toBe(true));
    }

    const at = (loc: Vec2) => loc.map((degrees) => expect.closeTo(degrees, 6));

    async function expectNext(loc: Vec2, id: string) {
        expect(goToNextAddress(map.context)).toBe(true);
        await vi.waitFor(() => expect(map.center()).toEqual(at(loc)));
        await vi.waitFor(() => expect(map.context.selectedErrorID()).toBe(id));
    }

    /** Postpone units, so that nothing is left to do for them */
    async function postpone(...ids: string[]) {
        const { answer: others } = map.socket;
        const saved = Object.fromEntries(ids.map((id) => [id, { postponed: { reason: null, revalidate: false }, remarks: [] }]));
        map.socket.answer = (event, arg) => (
            event === 'propertyRegistry.decide' ? { status: 'ok', result: { units: saved, rqa: {} } } : others(event, arg)
        );
        const units = ids.flatMap((id) => map.service.getError(id)!.units!.filter((unit) => unit.id === id));
        expect(await takeDecision(map.context, { units, rqaPoints: [] }, 'postpone')).toBe(true);
        map.socket.answer = others;
    }

    it('goes to everything left to do, from south to north', async () => {
        await start([toProcess()], { warnings: [fakeWarning({ ids: ['x'], loc: C, unitId: 'c' })] });
        await expectNext(A, 'a');
        await postpone('a');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' }));
        map.addNode(B, COMPLETE_TAGS, 'n1');
        await expectNext(C, 'c');
        await map.service.warnings.check(map.service.warnings.list()![0]);
        await expectNext(D, 'd');
    });

    it.each([
        { description: 'a unit to align', list: [], sector: SECTOR, loc: A, id: 'a' },
        { description: 'a warning', list: [], warnings: [fakeWarning({ ids: ['x'], loc: C, unitId: 'c' })], loc: C, id: 'c' },
        { description: 'an address of the list', list: [toProcess()], loc: B, id: 'b' }
    ])('goes to the same place again until it is settled: $description', async ({ list, sector, warnings, loc, id }) => {
        await start([...list, toProcess({ unitId: 'd', loc: D })], { sector: sector ?? fakeSector({ units: [] }), warnings });
        await expectNext(loc, id);
        map.context.enter(modeBrowse(map.context) as any);
        map.context.map().center(FAKE_LOC);
        await expectNext(loc, id);
        // Still selected
        await expectNext(loc, id);
        expect(map.center()).toEqual(at(loc));
    });

    it('goes to the same address again when the new list has others south of it', async () => {
        await start([toProcess({ unitId: 'c', loc: C })], { sector: fakeSector({ units: [] }) });
        await expectNext(C, 'c');
        answerList(() => ({ status: 'ok', result: [toProcess(), toProcess({ unitId: 'c', loc: C })] }));
        await map.service.toProcess.load(map.service.sector.current()!);
        map.context.enter(modeBrowse(map.context) as any);
        map.context.map().center(FAKE_LOC);
        await expectNext(C, 'c');
        expect(map.center()).toEqual(at(C));
    });

    it('goes back to the south for what is no longer settled there only once nothing else is left', async () => {
        await start([toProcess(), toProcess({ unitId: 'c', loc: C })], { sector: fakeSector({ units: [] }) });
        map.addNode(B, COMPLETE_TAGS, 'n1');
        await expectNext(C, 'c');
        map.context.perform(actionDeleteNode('n1'), 'Delete');
        await postpone('c');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' }));
    });

    it('asks to complete an address added since the list was made without some of its tags', async () => {
        await start([toProcess()], {
            sector: fakeSector({ units: [] }),
            content: { ...CONTENT, rqaPoints: [fakeRqaPoint({ loc: B, osmTags: COMPLETE_TAGS })] }
        });
        map.addNode(B, OSM_TAGS, 'n1');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t('address_validation.next_address_to_complete', { addresses: '12 Rue A' }));
    });

    it('does not look again at a settled address when the list is received again', async () => {
        const list = () => [toProcess(), toProcess({ unitId: 'c', loc: C }), toProcess({ unitId: 'd', loc: D })];
        await start(list(), { sector: fakeSector({ units: [] }) });
        map.addNode(B, COMPLETE_TAGS, 'n1');
        await expectNext(C, 'c');
        answerList(() => ({ status: 'ok', result: list() }));
        await map.service.toProcess.load(map.service.sector.current()!);
        map.context.perform(actionDeleteNode('n1'), 'Delete');
        await postpone('c');
        await expectNext(D, 'd');
        expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' }));
    });

    it('goes on once a unit listed twice is settled, also where its RQA address is', async () => {
        const rqa = toProcess({ rqaId: 'rqa-1', loc: metersFrom(B, 0, 5) });
        await start([toProcess(), rqa, toProcess({ unitId: 'd', loc: D })], { sector: fakeSector({ units: [] }) });
        await expectNext(B, 'b');
        map.addNode(B, COMPLETE_TAGS, 'n1');
        await expectNext(D, 'd');
        expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' }));
    });

    it('goes to a place with several units until they are all settled', async () => {
        await start([], { sector: fakeSector({ units: [['a', ...A], ['a2', ...A], ['d', ...D]] }), content: { units: [...CONTENT.units!, fakeUnit({ id: 'a2', loc: A })] } });
        await expectNext(A, 'a');
        await postpone('a');
        map.context.map().center(C);
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.center()).toEqual(at(A)));
        await postpone('a2');
        await expectNext(D, 'd');
        expect(map.message()).toBe('');
    });

    it('goes to the units to align without waiting for the list, asked for once', async () => {
        await start(null);
        const asked = Promise.withResolvers();
        answerList(() => asked.promise);
        await expectNext(A, 'a');
        expect(map.message()).toBe(t('address_validation.next_address_loading', { sector: 'Secteur A' }));
        await postpone('a');
        await expectNext(D, 'd');
        asked.resolve({ status: 'ok', result: [toProcess()] });
        await vi.waitFor(() => expect(map.service.toProcess.list(map.service.sector.current()!)).toHaveLength(1));
        await postpone('d');
        // South of the last one
        await expectNext(B, 'b');
        expect(map.socket.requests.filter(({ event }) => event === EVENT)).toEqual([
            { event: EVENT, arg: { municipalityCode: 65005, name: 'Secteur A' } }
        ]);
    });

    it('uses the list saved by the API until the new one is received', async () => {
        await start(null);
        const asked = Promise.withResolvers();
        const { answer: others } = map.socket;
        map.socket.answer = (event, arg) => {
            if (event === EVENT) return asked.promise;
            return event === SAVED_EVENT ? { status: 'ok', result: [toProcess()] } : others(event, arg);
        };
        const { toProcess: service, sector } = map.service;
        const list = () => service.list(sector.current()!)?.map(({ unitId }) => unitId);
        await expectNext(A, 'a');
        await vi.waitFor(() => expect(list()).toEqual(['b']));
        expect(service.isLoading(sector.current()!)).toBe(true);
        await postpone('a');
        await expectNext(B, 'b');
        asked.resolve({ status: 'ok', result: [toProcess({ unitId: 'c', loc: C })] });
        await vi.waitFor(() => expect(list()).toEqual(['c']));
        expect(service.isLoading(sector.current()!)).toBe(false);
        await expectNext(C, 'c');
    });

    it('goes on by itself with the list saved by the API when nothing else is left', async () => {
        await start(null, { sector: fakeSector() });
        const saved = Promise.withResolvers();
        const { answer: others } = map.socket;
        map.socket.answer = (event, arg) => {
            if (event === EVENT) return new Promise(() => {});
            return event === SAVED_EVENT ? saved.promise : others(event, arg);
        };
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.next_address_loading', { sector: 'Secteur A' })));
        // Asked again meanwhile: the list is still waited for
        goToNextAddress(map.context);
        saved.resolve({ status: 'ok', result: [toProcess()] });
        await vi.waitFor(() => expect(map.context.selectedErrorID()).toBe('b'));
        expect(map.center()).toEqual(at(B));
    });

    it('keeps the new list when the saved one is received after it', async () => {
        await start(null);
        const saved = Promise.withResolvers();
        map.socket.answer = (event) => (
            event === SAVED_EVENT ? saved.promise : { status: 'ok', result: [toProcess({ unitId: 'c', loc: C })] }
        );
        const { toProcess: service, sector } = map.service;
        await service.load(sector.current()!);
        saved.resolve({ status: 'ok', result: [toProcess()] });
        await new Promise((resolve) => { setTimeout(resolve); });
        expect(service.list(sector.current()!)!.map(({ unitId }) => unitId)).toEqual(['c']);
    });

    it('asks again for the new list when it is not received, with the saved one', async () => {
        await start(null);
        const { answer: others } = map.socket;
        map.socket.answer = (event, arg) => {
            if (event === EVENT) return { status: 'error', error: 'down' };
            return event === SAVED_EVENT ? { status: 'ok', result: [toProcess()] } : others(event, arg);
        };
        await expectNext(A, 'a');
        await vi.waitFor(() => expect(map.service.toProcess.error()).not.toBeNull());
        await postpone('a');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t('address_validation.load_failed', { error: 'down' }));
        expect(map.socket.requests.filter(({ event }) => event === EVENT)).toHaveLength(2);
    });

    it('tells why the list is not received, and asks for it again', async () => {
        await start(null);
        answerList(() => ({ status: 'error', error: 'down' }));
        await expectNext(A, 'a');
        await vi.waitFor(() => expect(map.service.toProcess.error()).not.toBeNull());
        await postpone('a');
        await expectNext(D, 'd');
        expect(map.message()).toBe(t('address_validation.load_failed', { error: 'down' }));
        expect(map.socket.requests.filter(({ event }) => event === EVENT)).toHaveLength(2);
    });

    const settledCases: SettledCase[] = [
        { description: 'missing in OSM', isPassed: false },
        { description: 'since added to OSM', osm: COMPLETE_TAGS, isPassed: true },
        {
            description: 'since added to OSM, with another street without number',
            content: {
                units: [
                    fakeUnit({ id: 'b', loc: B, aligned: true, addresses: [fakeAddress('12 Rue A'), fakeAddress('Rue B', { civics: [], street: 'Rue B' })] }),
                    fakeUnit({ id: 'd', loc: D })
                ]
            },
            osm: COMPLETE_TAGS,
            isPassed: true
        },
        {
            description: 'one of its two addresses missing in OSM',
            content: {
                units: [
                    fakeUnit({
                        id: 'b', loc: B, aligned: true, civic: null,
                        addresses: [fakeAddress('12 Rue A'), fakeAddress('20 Rue B', { street: 'Rue B' })]
                    }),
                    fakeUnit({ id: 'd', loc: D })
                ]
            },
            osm: COMPLETE_TAGS,
            isPassed: false
        },
        {
            description: 'one of its two addresses missing in OSM and ignored',
            content: {
                units: [
                    fakeUnit({
                        id: 'b', loc: B, aligned: true, civic: null,
                        addresses: [fakeAddress('12 Rue A'), fakeAddress('20 Rue B', { street: 'Rue B' })],
                        ignoredAddresses: [{ text: '20 Rue B', reason: null }]
                    }),
                    fakeUnit({ id: 'd', loc: D })
                ]
            },
            osm: COMPLETE_TAGS,
            isPassed: true
        },
        {
            description: 'whose RQA suffix is missing in OSM',
            osm: OSM_TAGS,
            content: {
                lots: [fakeLot({ loc: B })],
                rqaPoints: ['12', '12A'].map((civic) => (
                    fakeRqaPoint({ ids: [civic], loc: B, civic, address: fakeAddress(`${civic} Rue A`) })
                ))
            },
            isPassed: false
        },
        {
            description: 'whose RQA suffix is ignored',
            osm: COMPLETE_TAGS,
            content: {
                lots: [fakeLot({ loc: B })],
                rqaPoints: [
                    fakeRqaPoint({ ids: ['12'], loc: B }),
                    fakeRqaPoint({
                        ids: ['12A'], loc: B, civic: '12A', address: fakeAddress('12A Rue A'), remarks: [{ kind: 'ignore', text: null }]
                    })
                ]
            },
            isPassed: true
        },
        {
            description: 'since reported',
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'report', text: null }] })] },
            isPassed: true
        },
        {
            description: 'since reported on its RQA point',
            content: { rqaPoints: [fakeRqaPoint({ loc: B, remarks: [{ kind: 'report', text: null }] })] },
            isPassed: true
        },
        {
            description: 'missing in OSM without postal code',
            content: { rqaPoints: [fakeRqaPoint({ loc: B, remarks: [{ kind: 'no_postal_code', text: null }] })] },
            isPassed: false
        },
        {
            description: 'missing in OSM with a note',
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'note', text: 'seen' }] })] },
            isPassed: true
        },
        {
            description: 'to validate with a note',
            address: { problem: 'to_validate' },
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'note', text: 'seen' }] })] },
            isPassed: false
        },
        {
            description: 'since postponed',
            address: { problem: 'to_validate' },
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, postponed: { reason: null, revalidate: false } })] },
            isPassed: true
        },
        {
            description: 'since postponed on its RQA point alone',
            address: { unitId: null, rqaId: 'rqa-1', problem: 'to_validate' },
            content: { rqaPoints: [fakeRqaPoint({ loc: B, postponed: { reason: null, revalidate: false } })] },
            isPassed: true
        },
        {
            description: 'postponed for too long on its RQA point alone',
            address: { unitId: null, rqaId: 'rqa-1', problem: 'to_validate' },
            content: { rqaPoints: [fakeRqaPoint({ loc: B, postponed: { reason: null, revalidate: true } })] },
            isPassed: false
        },
        {
            description: 'to validate, since added to OSM',
            address: { problem: 'to_validate' },
            content: { rqaPoints: [] },
            osm: OSM_TAGS,
            isPassed: true
        },
        {
            description: 'to validate, in OSM without its city',
            address: { problem: 'to_validate' },
            osm: OSM_TAGS,
            isPassed: false
        },
        {
            description: 'to validate, with a suffix, without unit, in OSM',
            address: { unitId: null, rqaId: 'rqa-1', problem: 'to_validate' },
            content: { units: [fakeUnit({ id: 'd', loc: D })], rqaPoints: [fakeRqaPoint({ loc: B, civic: '12A', address: fakeAddress('12A Rue A') })] },
            osm: { ...OSM_TAGS, 'addr:housenumber': '12A', 'addr:postcode': 'H7X 1A1' },
            isPassed: true
        },
        {
            description: 'to validate, with a suffix, without unit, whose number only is in OSM',
            address: { unitId: null, rqaId: 'rqa-1', problem: 'to_validate' },
            content: { units: [fakeUnit({ id: 'd', loc: D })], rqaPoints: [fakeRqaPoint({ loc: B, civic: '12A', address: fakeAddress('12A Rue A') })] },
            osm: { ...OSM_TAGS, 'addr:postcode': 'H7X 1A1' },
            isPassed: false
        },
        ...[
            { rqaCivics: ['12'], isPassed: true },
            { rqaCivics: ['12', '14'], isPassed: false }
        ].map(({ rqaCivics, isPassed }): SettledCase => ({
            description: `to validate, with a range whose 12 is in OSM and ${rqaCivics.join(' and ')} in the RQA`,
            address: { problem: 'to_validate' },
            content: {
                units: [
                    fakeUnit({ id: 'b', loc: B, aligned: true, civic: null, addresses: [fakeAddress('12 - 14 Rue A', { civics: ['12', '14'], street: 'Rue A' })] }),
                    fakeUnit({ id: 'd', loc: D })
                ],
                rqaPoints: rqaCivics.map((civic) => fakeRqaPoint({ ids: [civic], loc: B, civic, address: fakeAddress(`${civic} Rue A`) }))
            },
            osm: { ...OSM_TAGS, 'addr:postcode': 'H7X 1A1' },
            isPassed
        })),
        {
            description: 'to correct in OSM, on its door',
            address: { problem: 'to_correct_in_osm' },
            content: { rqaPoints: [] },
            osm: OSM_TAGS,
            isPassed: true
        },
        {
            description: 'to correct in OSM, out of its door',
            address: { problem: 'to_correct_in_osm' },
            content: { rqaPoints: [] },
            osm: OSM_TAGS,
            osmLoc: metersFrom(B, 60, 0),
            isPassed: false
        },
        {
            description: 'to correct in OSM, out of its door, at a confirmed place',
            address: { problem: 'to_correct_in_osm' },
            content: {
                units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'confirm_osm_place', text: null }] }), fakeUnit({ id: 'd', loc: D })],
                rqaPoints: []
            },
            osm: OSM_TAGS,
            osmLoc: metersFrom(B, 60, 0),
            isPassed: true
        },
        {
            description: 'to correct in OSM, without its city, at a confirmed place',
            address: { problem: 'to_correct_in_osm' },
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'confirm_osm_place', text: null }] }), fakeUnit({ id: 'd', loc: D })] },
            osm: OSM_TAGS,
            isPassed: false
        },
        {
            description: 'missing in OSM, at a confirmed place',
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks: [{ kind: 'confirm_osm_place', text: null }] }), fakeUnit({ id: 'd', loc: D })] },
            isPassed: false
        },
        {
            description: 'without its city in OSM',
            address: { problem: 'to_complete' },
            osm: OSM_TAGS,
            isPassed: false
        },
        {
            description: 'since completed in OSM',
            address: { problem: 'to_complete' },
            osm: COMPLETE_TAGS,
            isPassed: true
        },
        {
            description: 'since completed in OSM, with another number on its node',
            address: { problem: 'to_complete' },
            osm: { ...OSM_TAGS, 'addr:housenumber': '12;14', 'addr:city': 'Laval', 'addr:postcode': 'H7X 1A1' },
            isPassed: true
        },
        {
            description: 'without postal code in OSM nor in the RQA',
            address: { problem: 'to_complete' },
            osm: { ...OSM_TAGS, 'addr:city': 'Laval' },
            isPassed: false
        },
        {
            description: 'postponed but still in OSM',
            address: { problem: 'to_remove' },
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, postponed: { reason: null, revalidate: false } })] },
            osm: OSM_TAGS,
            isPassed: false
        },
        {
            description: 'postponed and since removed from OSM',
            address: { problem: 'to_remove' },
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, postponed: { reason: null, revalidate: false } })] },
            isPassed: true
        },
        {
            description: 'decided to have no postal code',
            address: { problem: 'to_complete' },
            content: { rqaPoints: [fakeRqaPoint({ loc: B, osmTags: null, remarks: [{ kind: 'no_postal_code', text: null }] })] },
            osm: { ...OSM_TAGS, 'addr:city': 'Laval' },
            isPassed: true
        },
        {
            description: 'since added to OSM without its city',
            osm: { ...OSM_TAGS, 'addr:postcode': 'H7X 1A1' },
            isPassed: false
        }
    ];

    it.each(settledCases)('an address $description is passed over: $isPassed', async ({ address, content, osm, osmLoc = B, isPassed }) => {
        await start([toProcess(address)], {
            sector: fakeSector({ units: [['d', ...D]] }),
            content: {
                units: [fakeUnit({ id: 'b', loc: B, aligned: true }), fakeUnit({ id: 'd', loc: D })],
                rqaPoints: [fakeRqaPoint({ loc: B, osmTags: { ...OSM_TAGS, 'addr:city': 'Laval' } })],
                ...content
            }
        });
        if (osm) map.addNode(osmLoc, osm, 'n1');
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.center()).toEqual(at(isPassed ? D : B)));
    });

    it.each([
        { description: 'on a park, confirmed', remarks: [{ kind: 'confirm_osm_place' as const, text: null }], isPassed: true },
        { description: 'on a park, not confirmed', remarks: [], isPassed: false },
        { description: 'on a park elsewhere, confirmed', remarks: [{ kind: 'confirm_osm_place' as const, text: null }], loc: metersFrom(B, 80, 0), isPassed: false },
        { description: 'on a park, confirmed, and on an incomplete node', remarks: [{ kind: 'confirm_osm_place' as const, text: null }], node: OSM_TAGS, isPassed: false }
    ])('an address to complete $description is passed over: $isPassed', async ({ remarks, loc = B, node, isPassed }) => {
        await start([toProcess({ problem: 'to_complete' })], {
            sector: fakeSector({ units: [['d', ...D]] }),
            content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks }), fakeUnit({ id: 'd', loc: D })], rqaPoints: [fakeRqaPoint({ loc: B })] }
        });
        map.context.history().merge(fakeArea(loc, 40, { ...OSM_TAGS, leisure: 'park' }));
        if (node) map.addNode(B, node, 'n1');
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.center()).toEqual(at(isPassed ? D : B)));
    });

    describe('an address to correct in OSM, on its door and on another node', () => {
        const OTHER = metersFrom(B, 30, 0);
        const CONFIRMED = [{ kind: 'confirm_osm_place' as const, text: null }];

        async function startWithOther(others: RegistryTile['units'], remarks: typeof CONFIRMED = []) {
            await start([toProcess({ problem: 'to_correct_in_osm' })], {
                sector: fakeSector({ units: [['d', ...D]] }),
                content: { units: [fakeUnit({ id: 'b', loc: B, aligned: true, remarks }), ...others, fakeUnit({ id: 'd', loc: D })], rqaPoints: [] }
            });
            map.addNode(B, OSM_TAGS, 'n1');
            map.addNode(OTHER, OSM_TAGS, 'n2');
        }

        it.each([
            {
                description: 'on the door of another unit with this address',
                others: [fakeUnit({ id: 'e', loc: OTHER, aligned: true })],
                reason: 'possible_duplicate'
            },
            {
                description: 'on the door of a unit with another address',
                others: [fakeUnit({ id: 'e', loc: OTHER, aligned: true, civic: '14', addresses: [fakeAddress('14 Rue A')] })],
                reason: 'to_correct_in_osm'
            },
            { description: 'on the door of no unit', others: [], reason: 'to_correct_in_osm' }
        ])('tells what is to do when it is $description', async ({ others, reason }) => {
            await startWithOther(others);
            await expectNext(B, 'b');
            expect(map.message()).toBe(t(`address_validation.next_address_${reason}`, { addresses: '12 Rue A' }));
        });

        it('is passed over once they are confirmed', async () => {
            await startWithOther([fakeUnit({ id: 'e', loc: OTHER, aligned: true })], CONFIRMED);
            goToNextAddress(map.context);
            await vi.waitFor(() => expect(map.center()).toEqual(at(D)));
        });
    });

    describe('goToNextAddress before the OSM data of the next address is loaded', () => {
        beforeEach(async () => {
            await start([toProcess()], {
                sector: fakeSector({ units: [['d', ...D]] }),
                content: {
                    units: [
                        fakeUnit({ id: 'a', loc: A, aligned: true }),
                        fakeUnit({ id: 'b', loc: B, aligned: true }),
                        fakeUnit({ id: 'd', loc: D })
                    ],
                    rqaPoints: [fakeRqaPoint({ loc: B })]
                }
            });
            map.isDataLoaded.mockReturnValue(false);
        });

        /** Call it, and wait until it asks for the OSM data */
        async function startWaiting() {
            const load = vi.spyOn(map.context, 'loadTileAtLoc');
            goToNextAddress(map.context);
            await vi.waitFor(() => expect(load).toHaveBeenCalledWith(B));
        }

        it('waits for it, then passes over the address which is there', async () => {
            const center = map.center();
            await startWaiting();
            expect(map.center()).toEqual(center);
            expect(map.message()).toBe(t('address_validation.next_address_searching', { sector: 'Secteur A' }));
            map.addNode(B, COMPLETE_TAGS, 'n1');
            map.isDataLoaded.mockReturnValue(true);
            await vi.waitFor(() => expect(map.center()).toEqual(at(D)));
        });

        it('asks at the same time for the data further, beyond the next addresses', async () => {
            const near = [1, 2, 3, 4, 5, 6].map((north) => toProcess({ loc: metersFrom(B, 0, north) }));
            const further = metersFrom(B, 0, 450);
            answerList(() => ({ status: 'ok', result: [toProcess(), ...near, toProcess({ unitId: 'd', loc: further })] }));
            await map.service.toProcess.load(map.service.sector.current()!);
            const load = vi.spyOn(map.context, 'loadTileAtLoc');
            goToNextAddress(map.context);
            await vi.waitFor(() => expect(load).toHaveBeenCalledWith(further));
        });

        it('waits for it, then goes to the address which is not there', async () => {
            await startWaiting();
            map.isDataLoaded.mockReturnValue(true);
            await vi.waitFor(() => expect(map.center()).toEqual(at(B)));
            expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' }));
        });

        it('stays where it is when something else is selected meanwhile', async () => {
            const center = map.center();
            await startWaiting();
            map.context.enter(modeSelectError(map.context, 'a', 'addressValidation') as any);
            map.isDataLoaded.mockReturnValue(true);
            await new Promise((resolve) => { setTimeout(resolve, 300); });
            expect(map.center()).toEqual(center);
            expect(map.context.selectedErrorID()).toBe('a');
        });

        describe('for 5 s', () => {
            async function waitInVain() {
                await startWaiting();
                await vi.advanceTimersByTimeAsync(5500);
                await vi.waitFor(() => expect(map.center()).toEqual(at(B)));
            }

            beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }); });

            afterEach(() => { vi.useRealTimers(); });

            it('goes there, and tells that it is not known', async () => {
                await waitInVain();
                expect(map.message()).toBe(t('address_validation.next_address_not_loaded'));
            });

            it('goes on by itself once the address is there', async () => {
                await waitInVain();
                map.addNode(B, COMPLETE_TAGS, 'n1');
                map.isDataLoaded.mockReturnValue(true);
                await vi.waitFor(() => expect(map.center()).toEqual(at(D)));
            });

            it('tells what is to do once the address is not there', async () => {
                await waitInVain();
                map.isDataLoaded.mockReturnValue(true);
                const message = t('address_validation.next_address_not_in_osm', { addresses: '12 Rue A' });
                await vi.waitFor(() => expect(map.message()).toBe(message));
                expect(map.center()).toEqual(at(B));
            });

            it('does not go on when something else is selected meanwhile', async () => {
                await waitInVain();
                map.context.enter(modeSelectError(map.context, 'a', 'addressValidation') as any);
                map.addNode(B, COMPLETE_TAGS, 'n1');
                map.isDataLoaded.mockReturnValue(true);
                await vi.advanceTimersByTimeAsync(500);
                expect(map.center()).toEqual(at(B));
            });
        });
    });

    it.each([
        { problem: 'to_complete' as const, osm: OSM_TAGS },
        { problem: 'to_remove' as const, osm: OSM_TAGS, postponed: { reason: null, revalidate: false } },
        { problem: 'to_correct_in_osm' as const, osm: undefined },
        { problem: 'to_correct_in_osm' as const, osm: OSM_TAGS, reason: 'to_complete' },
        { problem: 'to_correct_in_osm' as const, osm: { ...OSM_TAGS, amenity: 'public_bookcase', name: 'Books' }, reason: 'only_on_poi' }
    ])('tells why it goes to an address: $problem with $osm in OSM', async ({ problem, osm, postponed = null, reason = problem }) => {
        await start([toProcess({ problem })], {
            sector: fakeSector(),
            content: {
                units: [fakeUnit({ id: 'b', loc: B, aligned: true, postponed })],
                rqaPoints: [fakeRqaPoint({ loc: B, osmTags: { ...OSM_TAGS, 'addr:city': 'Laval' } })]
            }
        });
        if (osm) map.addNode(B, osm, 'n1');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t(`address_validation.next_address_${reason}`, { addresses: '12 Rue A', poi: 'Books' }));
    });

    it('goes to an address to complete whose confirmed place is far from its unit', async () => {
        await start([toProcess({ loc: C, problem: 'to_complete' })], {
            sector: fakeSector(),
            content: {
                units: [fakeUnit({ id: 'b', loc: B, aligned: true })],
                rqaPoints: [fakeRqaPoint({ loc: C, osmTags: { ...OSM_TAGS, 'addr:city': 'Laval' } })]
            }
        });
        map.addNode(C, OSM_TAGS, 'n1');
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.center()).toEqual(at(C)));
        expect(map.context.selectedIDs()).toEqual(['n1']);
        expect(map.message()).toBe(t('address_validation.next_address_to_complete', { addresses: '12 Rue A' }));
    });

    it('tells which suffix of the RQA is missing in OSM', async () => {
        await start([toProcess()], {
            sector: fakeSector(),
            content: {
                lots: [fakeLot({ loc: B })],
                units: [fakeUnit({ id: 'b', loc: B, aligned: true })],
                rqaPoints: ['12', '12A'].map((civic) => (
                    fakeRqaPoint({ ids: [civic], loc: B, civic, address: fakeAddress(`${civic} Rue A`) })
                ))
            }
        });
        map.addNode(B, OSM_TAGS, 'n1');
        await expectNext(B, 'b');
        expect(map.message()).toBe(t('address_validation.next_address_not_in_osm', { addresses: '12A Rue A' }));
    });

    it.each([
        { description: 'where the list has it', loc: B },
        { description: 'moved on its door since', loc: metersFrom(B, 0, 20) }
    ])('selects an RQA address without unit, by any of its ids: $description', async ({ loc }) => {
        await start([toProcess({ unitId: null, rqaId: 'rqa-2', problem: 'to_validate' })], {
            sector: fakeSector(),
            content: { rqaPoints: [fakeRqaPoint({ ids: ['rqa-1', 'rqa-2'], loc })] }
        });
        await vi.waitFor(() => expect(map.service.rqaLoc('rqa-1')).toBeDefined());
        await expectNext(loc, 'rqa-1');
        expect(map.message()).toBe(t('address_validation.next_address_to_validate', { addresses: '12 Rue A' }));
    });

    it('stays there and tells when nothing is left', async () => {
        await start([], { sector: fakeSector() });
        const center = map.center();
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.next_address_done', { sector: 'Secteur A' })));
        expect(map.center()).toEqual(center);
    });

    it('tells when there is no sector', async () => {
        map = await addressMap(CONTENT, null);
        goToNextAddress(map.context);
        await vi.waitFor(() => expect(map.message()).toBe(t('address_validation.no_sector')));
    });

    it('does nothing while something is drawn', async () => {
        await start([]);
        map.context.enter(modeAddPoint(map.context, { title: 'Point' }) as any);
        expect(goToNextAddress(map.context)).toBe(false);
    });
});
