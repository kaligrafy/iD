import { behaviorAddressPoints, placeUnits } from '../../../modules/behavior/address_points';
import { addressNotInRqa } from '../../../modules/behavior/missing_address';
import { linkedPlace } from '../../../modules/behavior/registry_links';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile } from '../../../modules/core/registry_types';
import { geoSphericalDistance } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmWay, type osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/missing_address', () => {
    /** In the lot of 20 m, out of the point of the unit, and out of the lot */
    const DOOR = metersFrom(FAKE_LOC, 6, 0);
    const CORNER = metersFrom(FAKE_LOC, -8, -8);
    const OUTSIDE = metersFrom(FAKE_LOC, 30, 0);
    const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A', 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval' };
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = {}) {
        map = await addressMap({
            lots: [fakeLot()],
            units: [fakeUnit({ id: 'a' })],
            rqaPoints: [fakeRqaPoint({ loc: CORNER, osmTags: TAGS })],
            ...content
        });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    /** OSM nodes and ways created or changed in iD */
    const edited = () => {
        const { created, modified } = map.context.history().changes();
        return [...created, ...modified];
    };
    const shiftClick = (loc: Vec2, options = {}) => map.click(loc, { shiftKey: true, ...options });

    it.each([
        { description: 'Shift+click', place: () => shiftClick(DOOR) },
        {
            description: 'a drag',
            place: () => {
                const [from, to] = [FAKE_LOC, DOOR].map((loc) => map.context.projection(loc));
                map.mouse('mousedown', FAKE_LOC, { on: map.target('a'), buttons: 1 });
                for (const part of [0.5, 1]) {
                    const offset: Vec2 = [part * (to[0] - from[0]), part * (to[1] - from[1])];
                    map.mouse('mousemove', FAKE_LOC, { buttons: 1, offset });
                }
                map.mouse('mouseup', FAKE_LOC, { offset: [to[0] - from[0], to[1] - from[1]] });
            }
        }
    ])('is made in OSM where $description puts the units, in the same step', async ({ place }) => {
        await start();
        place();
        const [node, ...others] = edited() as osmNode[];
        expect(others).toEqual([]);
        expect(node.tags).toEqual(TAGS);
        expect(node.loc.map((degrees, i) => Math.abs(degrees - DOOR[i]) < 2e-6)).toEqual([true, true]);
        expect(isSamePoint(node.loc, map.positions().a.loc)).toBe(true);
        expect(isSamePoint(node.loc, map.rqaPositions()['rqa-1'])).toBe(true);
        expect(linkedPlace(map.context, map.service.getError('a')!.units).door!.id).toBe(node.id);
        expect(map.message()).toBe('');

        map.context.undo();
        expect(edited()).toEqual([]);
        expect(map.positions().a.loc).toEqual(FAKE_LOC);
        map.context.redo();
        expect(edited().map(({ id }) => id)).toEqual([node.id]);
        // They now follow it
        shiftClick(CORNER);
        expect(edited().map(({ id }) => id)).toEqual([node.id]);
        expect(isSamePoint(map.nodeLoc(node.id), map.positions().a.loc)).toBe(true);
    });

    it.each([
        { description: 'the entrance where the units are put', entrance: DOOR, click: () => shiftClick(DOOR, { on: map.nodeTarget('n1') }), loc: DOOR },
        { description: 'their own entrance, which follows them', entrance: FAKE_LOC, click: () => shiftClick(CORNER), loc: CORNER }
    ])('is added to $description, without another node', async ({ entrance, click, loc }) => {
        await start();
        map.addNode(entrance, { entrance: 'main' }, 'n1');
        click();
        expect(edited().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: { entrance: 'main', ...TAGS } }]);
        expect(map.nodeLoc('n1').map((degrees, i) => Math.abs(degrees - loc[i]) < 2e-6)).toEqual([true, true]);
        map.context.undo();
        expect(edited()).toEqual([]);
    });

    it('is made in the second lot of the house, of the same owner', async () => {
        await start({ lots: [fakeLot(), fakeLot({ number: '2', loc: metersFrom(FAKE_LOC, 20, 0), owners: fakeLot().owners })] });
        const door = metersFrom(FAKE_LOC, 14, 0);
        shiftClick(door);
        expect(edited()).toEqual([expect.objectContaining({ tags: TAGS, loc: door.map((degrees) => expect.closeTo(degrees, 5)) })]);
        expect(isSamePoint((edited()[0] as osmNode).loc, map.positions().a.loc)).toBe(true);
    });

    it('is made when OSM only has the address on an interpolation line', async () => {
        await start();
        map.addNode(CORNER, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1');
        map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n1'], tags: { 'addr:interpolation': 'even' } })]);
        shiftClick(DOOR);
        expect(edited()).toHaveLength(1);
    });

    const rqa = (civic: string, { street = 'Rue A', loc = CORNER, ...properties }: Parameters<typeof fakeRqaPoint>[0] & { street?: string } = {}) => fakeRqaPoint({
        ids: [`rqa-${civic}-${street}-${loc}`],
        loc,
        civic,
        address: fakeAddress(`${civic} ${street}`),
        osmTags: { ...TAGS, 'addr:housenumber': civic, 'addr:street': street },
        ...properties
    });
    const unit = (id: string, text = '12 Rue A', properties: Parameters<typeof fakeUnit>[0] = {}) => (
        fakeUnit({ id, civic: text.split(' ')[0], addresses: [fakeAddress(text)], ...properties })
    );
    const range = (id: string) => unit(id, '', { civic: null, addresses: [fakeAddress('12 - 16 Rue A', { street: 'Rue A', civics: ['12', '16'] })] });
    /** Numbers of the nodes made, the first one where the units are put */
    const numbers = () => {
        const nodes = (edited() as osmNode[]).toSorted((a, b) => geoSphericalDistance(a.loc, DOOR) - geoSphericalDistance(b.loc, DOOR));
        const [first, ...others] = nodes.map(({ tags }) => tags['addr:housenumber']);
        return [first, ...others.sort()];
    };

    type SeveralCase = { description: string; content: Partial<RegistryTile>; expected: string[] };
    it.each<SeveralCase>([
        { description: 'the units, which are not in OSM', content: { rqaPoints: [rqa('12', { ids: ['1', '2', '3'] })] }, expected: ['12'] },
        { description: 'the number with two RQA points', content: { rqaPoints: [rqa('12'), rqa('12', { loc: DOOR })] }, expected: ['12'] },
        { description: 'the number of two units', content: { units: [unit('a'), unit('b')] }, expected: ['12'] },
        { description: 'each suffix', content: { rqaPoints: ['12B', '12', '12A'].map((civic) => rqa(civic)) }, expected: ['12', '12A', '12B'] },
        { description: 'each number of the RQA', content: { units: [unit('a', '14 Rue A')], rqaPoints: ['12', '14'].map((civic) => rqa(civic)) }, expected: ['14', '12'] },
        { description: 'each number of a range which the RQA has', content: { units: [range('a')], rqaPoints: ['12', '13', '14'].map((civic) => rqa(civic)) }, expected: ['12', '13', '14'] },
        {
            description: 'each number of a range, except the one of another unit and the ones on the other side of the street',
            content: {
                units: [range('a'), unit('b', '14 Rue A', { loc: OUTSIDE })],
                rqaPoints: ['12', '13', '14', '16'].map((civic) => rqa(civic, { loc: OUTSIDE }))
            },
            expected: ['12', '16']
        },
        {
            description: 'the numbers on both streets of a house on a corner',
            content: { units: [unit('a', '', { addresses: [fakeAddress('12 Rue A'), fakeAddress('1 Rue B')] })], rqaPoints: [rqa('12'), rqa('1', { street: 'Rue B' })] },
            expected: ['1', '12']
        }
    ])('is one node for $description', async ({ content, expected }) => {
        await start(content);
        shiftClick(DOOR);
        expect(numbers()).toEqual(expected);
        expect(map.message()).toBe('');
        map.context.undo();
        expect(edited()).toEqual([]);
    });

    it.each<SeveralCase>([
        { description: 'on another street', content: { rqaPoints: [rqa('12'), rqa('12', { street: 'Rue B' })] }, expected: ['12'] },
        { description: 'of a vacant lot', content: { rqaPoints: [rqa('12'), rqa('14', { category: 'TEVA' })] }, expected: ['12'] },
        { description: 'of a unit of another lot', content: { units: [unit('a'), unit('b', '14 Rue A', { loc: OUTSIDE })], rqaPoints: [rqa('12'), rqa('14')] }, expected: ['12'] },
        { description: 'out of the lot', content: { rqaPoints: [rqa('12'), rqa('14', { loc: OUTSIDE })] }, expected: ['12'] }
    ])('leaves out the RQA address $description', async ({ content, expected }) => {
        await start(content);
        shiftClick(DOOR);
        expect(numbers()).toEqual(expected);
    });

    it('takes the unit of each number to its node, a little farther than the units of a same place', async () => {
        await start({ units: [unit('a'), unit('b', '14 Rue A')], rqaPoints: ['12', '14'].map((civic) => rqa(civic)) });
        shiftClick(DOOR);
        const nodes = Object.fromEntries((edited() as osmNode[]).map((node) => [node.tags['addr:housenumber'], node]));
        const { a, b } = map.positions();
        expect([a, b].map(({ loc }, i) => isSamePoint(loc, nodes[['12', '14'][i]].loc))).toEqual([true, true]);
        expect(b.aligned).toBe(true);
        expect(geoSphericalDistance(a.loc, b.loc)).toBeCloseTo(1.1, 1);
        // Each one now has its own door
        expect(linkedPlace(map.context, map.service.getError('b')!.units).units.map(({ id }) => id)).toEqual(['b']);
        map.context.undo();
        expect([map.positions().a.loc, map.positions().b.loc]).toEqual([FAKE_LOC, FAKE_LOC]);
    });

    it('is made for the units of another place of the lot, whose address OSM does not have yet', async () => {
        await start({ units: [unit('a'), unit('b', '14 Rue A', { loc: CORNER })], rqaPoints: ['12', '14'].map((civic) => rqa(civic)) });
        for (const id of ['a', 'b']) {
            const { units } = map.service.getError(id)!;
            placeUnits(map.context, linkedPlace(map.context, units), id === 'a' ? DOOR : metersFrom(CORNER, 1, 0));
        }
        expect(edited().map(({ tags }) => tags['addr:housenumber'])).toEqual(['12', '14']);
    });

    it.each<{ description: string; content?: Partial<RegistryTile> }>([
        { description: 'beside the house of this lot', content: { units: [unit('a'), unit('b', '14 Rue A', { loc: metersFrom(OUTSIDE, 5, 0) })] } },
        { description: 'without house', content: {} },
        { description: 'out of any lot, e.g. on the street', content: { lots: [fakeLot()] } }
    ])('is made on the door of the unit in another lot, $description, then follows it', async ({ content }) => {
        const lots = [fakeLot(), fakeLot({ number: '2', loc: OUTSIDE })];
        await start({ lots, units: [unit('a')], rqaPoints: [rqa('12'), rqa('14', { loc: metersFrom(OUTSIDE, 5, 0) })], ...content });
        const place = () => linkedPlace(map.context, map.service.getError('a')!.units);
        placeUnits(map.context, place(), OUTSIDE);
        const [node, ...others] = edited() as osmNode[];
        expect(others).toEqual([]);
        expect(node.tags).toEqual(TAGS);
        const { units, rqaPoints, door } = place();
        expect(units.map(({ id }) => id)).toEqual(['a']);
        expect(rqaPoints.map(({ loc }) => isSamePoint(loc, node.loc))).toEqual([true]);
        expect(door!.id).toBe(node.id);
        map.context.undo();
        expect(edited()).toEqual([]);
        expect(map.positions().a.loc).toEqual(FAKE_LOC);
    });

    type NotMadeCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void };
    it.each<NotMadeCase>([
        { description: 'the lot has an OSM address', prepare: () => { map.addNode(CORNER, { 'addr:housenumber': '14' }, 'n1'); } },
        {
            description: 'OSM already has another address of the lot',
            content: { rqaPoints: ['12', '14'].map((civic) => rqa(civic)) },
            prepare: () => { map.addNode(CORNER, { 'addr:housenumber': '14', 'addr:street': 'Rue A' }, 'n1'); }
        },
        { description: 'the units are postponed', content: { units: [unit('a', '12 Rue A', { postponed: { reason: null, revalidate: false } })] } },
        { description: 'the lot has a shop with an address', prepare: () => { map.addNode(CORNER, { shop: 'yes', 'addr:housenumber': '12' }, 'n1'); } },
        {
            description: 'the building of the lot has an address',
            prepare: () => {
                [[-5, -5], [5, -5], [5, 5]].forEach(([x, y], i) => map.addNode(metersFrom(FAKE_LOC, x, y), {}, `n${i + 1}`));
                map.context.history().merge([new osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags: { building: 'yes', 'addr:housenumber': '12' } })]);
            }
        },
        {
            description: 'OSM has the address a little farther',
            prepare: () => { map.addNode(OUTSIDE, { 'addr:housenumber': '12', 'addr:street': 'Rue A' }, 'n1'); }
        },
        { description: 'the OSM data of the lot is not loaded', prepare: () => { map.isDataLoaded.mockReturnValue(false); } },
        { description: 'the RQA has no address in the lot', content: { rqaPoints: [] } },
        { description: 'the units were separated from OSM', content: { units: [fakeUnit({ id: 'a', separated: true })] } }
    ])('is not made when $description', async ({ content, prepare }) => {
        await start(content);
        prepare?.();
        shiftClick(DOOR);
        expect(map.positions().a.aligned).toBe(true);
        expect(edited()).toEqual([]);
        expect(map.message()).toBe('');
    });

    it.each([
        { description: 'without all its tags', rqaPoints: [rqa('12', { osmTags: null })], expected: /^12 Rue A is not added to OSM: its street is not combined/ },
        { description: 'without all the tags of another one of its lot', rqaPoints: [rqa('12'), rqa('12A', { osmTags: null })], expected: /^12A Rue A is not added/ },
        {
            description: 'with two postal codes',
            rqaPoints: [rqa('12'), rqa('12', { loc: DOOR, osmTags: { ...TAGS, 'addr:postcode': 'H7X 1A2' } })],
            expected: /^12 Rue A is not added to OSM: its street is not combined, or its postal code/
        },
        {
            description: 'on a street which is not combined',
            units: [unit('a', '12 RUE A', { addresses: [fakeAddress('12 RUE A', { street: null, sources: [] })] })],
            rqaPoints: [rqa('12', { address: fakeAddress('12 Rue A', { street: null, sources: [] }), osmTags: null })],
            expected: /^12 Rue A is not added to OSM: its street is not combined/
        },
        { description: 'with an API which does not give them', rqaPoints: [rqa('12', { osmTags: undefined })], expected: /^12 Rue A is not added to OSM: the address API is older/ }
    ])('is not made $description, and a message tells it', async ({ units, rqaPoints, expected }) => {
        await start({ ...(units && { units }), rqaPoints });
        shiftClick(DOOR);
        expect(map.positions().a.aligned).toBe(true);
        expect(edited()).toEqual([]);
        expect(map.message()).toMatch(expected);
    });
});

describe('behavior/missing_address addressNotInRqa', () => {
    const IN_LOT = metersFrom(FAKE_LOC, 6, 0);
    const NEXT_LOT = metersFrom(FAKE_LOC, 20, 0);
    const PLACE = { 'addr:city': 'Laval', 'addr:suburb': 'Fabreville' };
    const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
    let map: Awaited<ReturnType<typeof addressMap>>;

    const notInRqa = (text: string) => ({ addresses: [fakeAddress(text, { sources: ['PR', 'DGEQ'] })] });
    /** Aligned unit without RQA address */
    const unit = (properties: Parameters<typeof fakeUnit>[0] = {}) => fakeUnit({ id: 'a', aligned: true, ...notInRqa('12 Rue A'), ...properties });
    /** RQA address of a neighbour, in the next lot by default */
    const neighbour = (civic: string, { street = 'Rue A', loc = NEXT_LOT, tags = PLACE }: { street?: string; loc?: Vec2; tags?: Tags } = {}) => fakeRqaPoint({
        ids: [`rqa-${civic}`],
        loc,
        civic,
        address: fakeAddress(`${civic} ${street}`),
        osmTags: { 'addr:housenumber': civic, 'addr:street': street, 'addr:postcode': 'H7X 1A1', ...tags }
    });

    async function found(content: Partial<RegistryTile> = {}, prepare?: () => void) {
        map = await addressMap({ lots: [fakeLot()], units: [unit()], rqaPoints: [neighbour('14')], ...content });
        prepare?.();
        return addressNotInRqa(map.context, map.service.getError('a')!.units);
    }

    afterEach(() => { map.remove(); });

    it.each<{ description: string; content?: Partial<RegistryTile>; expected: Tags }>([
        { description: 'the ones of its neighbour', expected: { ...ADDRESS, ...PLACE } },
        {
            description: 'only the ones all its neighbours have',
            content: { rqaPoints: [neighbour('14'), neighbour('16', { tags: { ...PLACE, 'addr:suburb': 'Sainte-Rose' } })] },
            expected: { ...ADDRESS, 'addr:city': 'Laval' }
        },
        {
            description: 'none of another street',
            content: { rqaPoints: [neighbour('14', { street: 'Rue B' })] },
            expected: ADDRESS
        },
        {
            description: 'none too far on its street',
            content: { rqaPoints: [neighbour('14', { loc: metersFrom(FAKE_LOC, 160, 0) })] },
            expected: ADDRESS
        },
        {
            description: 'none of a neighbour whose tags are not known',
            content: { rqaPoints: [{ ...neighbour('14'), osmTags: null }] },
            expected: ADDRESS
        }
    ])('has as city, suburb and borough $description', async ({ content, expected }) => {
        expect(await found(content)).toEqual(expected);
    });

    it('is the one of all the units of the place, with its suffix and without the section of its street', async () => {
        const units = ['a', 'b'].map((id) => unit({ id, ...notInRqa('12A Rue A (Fatima)') }));
        expect(await found({ units, rqaPoints: [] })).toEqual({ 'addr:housenumber': '12A', 'addr:street': 'Rue A' });
    });

    it('is the one with a number for a house on a corner', async () => {
        const addresses = [...notInRqa('12 Rue A').addresses, fakeAddress('Rue B', { street: 'Rue B', civics: [], sources: ['PR'] })];
        expect(await found({ units: [unit({ addresses })] })).toEqual({ ...ADDRESS, ...PLACE });
    });

    const RANGE = { addresses: [fakeAddress('12 - 12A Rue A', { street: 'Rue A', civics: ['12', '12A'], sources: ['PR', 'DGEQ'] })] };

    it('has the two ends of a range', async () => {
        expect(await found({ units: [unit(RANGE)] })).toEqual({ ...ADDRESS, ...PLACE, 'addr:housenumber': '12;12A' });
    });

    type NoneCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void };
    it.each<NoneCase>([
        { description: 'the unit is not on its door yet', content: { units: [unit({ aligned: null })] } },
        { description: 'the unit was separated from OSM', content: { units: [unit({ separated: true })] } },
        { description: 'the RQA has it on its street', content: { units: [unit({ addresses: [fakeAddress('12 Rue A')] })] } },
        { description: 'the RQA has another number in the lot', content: { rqaPoints: [neighbour('14', { loc: IN_LOT })] } },
        { description: 'the RQA declares its number in this lot, from another one', content: { rqaPoints: [{ ...neighbour('12', { street: 'Rue B' }), declaredLots: ['1'] }] } },
        { description: 'its street is not a combined one', content: { units: [unit({ addresses: [fakeAddress('12 RUE A', { street: null, sources: [] })] })] } },
        { description: 'the RQA has an end of its range around', content: { units: [unit(RANGE)], rqaPoints: [neighbour('12A')] } },
        { description: 'OSM has an end of its range around', content: { units: [unit(RANGE)] }, prepare: () => { map.addNode(NEXT_LOT, ADDRESS, 'n1'); } },
        { description: 'it has no number', content: { units: [unit({ addresses: [fakeAddress('Rue A', { street: 'Rue A', civics: [], sources: ['PR'] })] })] } },
        { description: 'the units have several addresses', content: { units: [unit(), unit({ id: 'b', ...notInRqa('14 Rue A') })] } },
        { description: 'the lot has units elsewhere', content: { units: [unit(), unit({ id: 'b', loc: IN_LOT })] } },
        { description: 'there is no cadastre', content: { lots: [] } },
        { description: 'OSM has it around', prepare: () => { map.addNode(NEXT_LOT, ADDRESS, 'n1'); } },
        { description: 'OSM has another address in the lot', prepare: () => { map.addNode(IN_LOT, { 'addr:housenumber': '14' }, 'n1'); } },
        { description: 'the OSM data of the lot is not loaded', prepare: () => { map.isDataLoaded.mockReturnValue(false); } }
    ])('is undefined when $description', async ({ content, prepare }) => {
        expect(await found(content, prepare)).toBeUndefined();
    });
});
