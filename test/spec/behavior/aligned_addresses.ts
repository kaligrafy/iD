import { behaviorAddressPoints } from '../../../modules/behavior/address_points';
import { addAlignedAddresses } from '../../../modules/behavior/aligned_addresses';
import { isSamePoint } from '../../../modules/core/registry_doors';
import type { RegistryTile } from '../../../modules/core/registry_types';
import type { osmNode } from '../../../modules/osm';
import { addressMap } from '../../address_map';
import { FAKE_LOC, fakeAddress, fakeLot, fakeRqaPoint, fakeUnit, metersFrom } from '../../fake_address_api';

describe('behavior/aligned_addresses', () => {
    /** Two lots of 20 m side by side */
    const NEXT = metersFrom(FAKE_LOC, 20, 0);
    const LOTS = [fakeLot(), fakeLot({ number: '2', loc: NEXT })];
    const tagsOf = (number: string) => ({ 'addr:housenumber': number, 'addr:street': 'Rue A', 'addr:city': 'Laval' });
    const [FIRST, SECOND] = [
        { id: 'a', loc: FAKE_LOC, civic: '12' },
        { id: 'b', loc: NEXT, civic: '14' }
    ].map(({ id, loc, civic }) => ({
        unit: fakeUnit({ id, loc, civic, aligned: true, addresses: [fakeAddress(`${civic} Rue A`)] }),
        rqa: fakeRqaPoint({ ids: [`rqa-${id}`], loc: metersFrom(loc, 0, -6), civic, address: fakeAddress(`${civic} Rue A`), osmTags: tagsOf(civic) })
    }));
    let map: Awaited<ReturnType<typeof addressMap>>;

    async function start(content: Partial<RegistryTile> = {}) {
        map = await addressMap({
            lots: LOTS,
            units: [FIRST.unit, SECOND.unit],
            rqaPoints: [FIRST.rqa, SECOND.rqa],
            ...content
        });
        behaviorAddressPoints(map.context)();
    }

    afterEach(() => { map.remove(); });

    /** OSM nodes created or changed in iD, by number */
    const edited = () => {
        const { created, modified } = map.context.history().changes();
        return ([...created, ...modified] as osmNode[])
            .sort((a, b) => a.tags['addr:housenumber'].localeCompare(b.tags['addr:housenumber']));
    };
    const numbers = () => edited().map(({ tags }) => tags['addr:housenumber']);

    it('adds the ones of the view to OSM on the points of the units, in one step, without moving anything', async () => {
        await start();
        addAlignedAddresses(map.context);
        expect(edited().map(({ tags }) => tags)).toEqual([tagsOf('12'), tagsOf('14')]);
        expect(edited().map(({ loc }, i) => isSamePoint(loc, [FAKE_LOC, NEXT][i]))).toEqual([true, true]);
        expect(map.service.pendingCount()).toBe(0);
        expect(map.message()).toBe('Addresses added to OSM: 2, to send with the changeset. Aligned points still without address: 0.');

        addAlignedAddresses(map.context);
        expect(numbers()).toEqual(['12', '14']);
        expect(map.message()).toBe('No address to add in this view. Aligned points still without address: 0.');

        map.context.undo();
        expect(edited()).toEqual([]);
    });

    it('adds the tags to the entrance where the unit is', async () => {
        await start({ units: [FIRST.unit] });
        map.addNode(FAKE_LOC, { entrance: 'main' }, 'n1');
        addAlignedAddresses(map.context);
        expect(edited().map(({ id, tags }) => ({ id, tags }))).toEqual([{ id: 'n1', tags: { entrance: 'main', ...tagsOf('12') } }]);
    });

    it('puts each number of a place on its own node, and only moves the units of the others', async () => {
        const upstairs = { civic: '12A', addresses: [fakeAddress('12A Rue A')] };
        await start({
            units: [FIRST.unit, { ...FIRST.unit, id: 'a2', ...upstairs }, SECOND.unit],
            rqaPoints: [FIRST.rqa, { ...FIRST.rqa, ids: ['rqa-a2'], civic: '12A', address: upstairs.addresses[0], osmTags: tagsOf('12A') }, SECOND.rqa]
        });
        addAlignedAddresses(map.context);
        expect(edited().map(({ tags }) => tags)).toEqual([tagsOf('12'), tagsOf('12A'), tagsOf('14')]);
        const [, upstairsNode] = edited();
        expect(isSamePoint(map.positions().a2.loc, upstairsNode.loc)).toBe(true);
        expect(map.positions().a.loc).toEqual(FAKE_LOC);
        expect(map.service.pendingCount()).toBe(1);
        expect(map.message()).toBe('Addresses added to OSM: 3, to send with the changeset. Aligned points still without address: 0.');
        map.context.undo();
        expect(edited()).toEqual([]);
        expect(map.service.pendingCount()).toBe(0);
    });

    type LeftCase = { description: string; content?: Partial<RegistryTile>; prepare?: () => void; left: number };
    it.each<LeftCase>([
        { description: 'a unit to align', content: { units: [{ ...FIRST.unit, aligned: false }, SECOND.unit] }, left: 0 },
        { description: 'an address already in OSM', prepare: () => { map.addNode(metersFrom(FAKE_LOC, 0, 5), tagsOf('12'), 'n1'); }, left: 0 },
        { description: 'a lot with another OSM address', prepare: () => { map.addNode(metersFrom(FAKE_LOC, 0, 5), tagsOf('16'), 'n1'); }, left: 1 },
        { description: 'a unit separated from OSM', content: { units: [{ ...FIRST.unit, separated: true }, SECOND.unit] }, left: 1 },
        { description: 'an address without all its tags', content: { rqaPoints: [{ ...FIRST.rqa, osmTags: null }, SECOND.rqa] }, left: 1 },
        { description: 'a lot without RQA point', content: { rqaPoints: [SECOND.rqa] }, left: 1 },
        {
            description: 'units at the same place without all the tags of one of their addresses, counted once',
            content: {
                units: [FIRST.unit, { ...FIRST.unit, id: 'a2' }, SECOND.unit],
                rqaPoints: [FIRST.rqa, { ...FIRST.rqa, ids: ['rqa-a2'], civic: '12A', address: fakeAddress('12A Rue A'), osmTags: null }, SECOND.rqa]
            },
            left: 1
        }
    ])('leaves out $description', async ({ content, prepare, left }) => {
        await start(content);
        prepare?.();
        addAlignedAddresses(map.context);
        expect(numbers()).toEqual(['14']);
        expect(map.message()).toBe(`Addresses added to OSM: 1, to send with the changeset. Aligned points still without address: ${left}.`);
    });

    it('leaves out an address that two lots have', async () => {
        const same = { civic: '12', address: fakeAddress('12 Rue A'), osmTags: tagsOf('12') };
        await start({
            units: [FIRST.unit, { ...SECOND.unit, civic: '12', addresses: FIRST.unit.addresses }],
            rqaPoints: [FIRST.rqa, { ...SECOND.rqa, ...same }]
        });
        addAlignedAddresses(map.context);
        expect(edited()).toEqual([]);
        expect(map.message()).toBe('No address to add in this view. Aligned points still without address: 2.');
    });

    it('leaves out what is outside of the view', async () => {
        await start();
        map.context.map().centerZoom(metersFrom(FAKE_LOC, -25, 0), 20);
        addAlignedAddresses(map.context);
        expect(numbers()).toEqual(['12']);
    });

    it('leaves out the units whose OSM data is not loaded', async () => {
        await start();
        map.isDataLoaded.mockReturnValue(false);
        addAlignedAddresses(map.context);
        expect(edited()).toEqual([]);
    });
});
