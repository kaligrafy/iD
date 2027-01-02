import { select as d3_select } from 'd3-selection';
import type { MockInstance } from 'vitest';

import { actionAddEntity, actionChangeTags, actionDeleteNode } from '../../../modules/actions';
import { setAddressApiUrl } from '../../../modules/core/address_api';
import { roundedLoc } from '../../../modules/core/registry_doors';
import type { RegistryAddress, RegistryTile, RegistryUnit } from '../../../modules/core/registry_types';
import { geoExtent } from '../../../modules/geo';
import type { Vec2 } from '../../../modules/geo/vector';
import { osmNode } from '../../../modules/osm';
import { services } from '../../../modules/services';
import type { RegistryItem } from '../../../modules/services/address_validation';
import { svgAddressValidation } from '../../../modules/svg/address_validation';
import { svgTouch } from '../../../modules/svg/touch';
import { addressMap } from '../../address_map';
import {
    answerTiles,
    connectedAddressValidation,
    FAKE_LOC,
    fakeAddress,
    fakeArea,
    fakeDestroyed,
    fakeRemoved,
    fakeLot,
    fakeOsmConnection,
    fakeProjection,
    fakeRqaPoint,
    fakeUnit,
    fakeWarning,
    metersFrom
} from '../../fake_address_api';

describe('svg/address_validation', () => {
    const projection = fakeProjection(FAKE_LOC, 18);
    /** 2 m at this zoom */
    const INNER_RADIUS = 4.78;
    let context: iD.Context;
    let surface: d3.Selection<SVGSVGElement>;
    let layer: ReturnType<typeof svgAddressValidation>;
    let api: ReturnType<typeof connectedAddressValidation>;
    let editable: MockInstance;
    let zoom: MockInstance;
    const dispatch: any = { call: vi.fn() };

    const draw = () => surface.select<SVGGElement>('.data-layer.address-validation').call(layer as any);
    const all = (selector: string) => surface.selectAll<SVGElement, unknown>(selector).nodes();
    /** Number of circles of the paths of this class */
    const circles = (className: string) => all(`path.${className}`)
        .reduce((count, path) => count + path.getAttribute('d')!.split('M').length - 1, 0);
    /** Radius of the inside and of the outside of the first circle of a path of this class */
    const edges = (className: string) => {
        const [path] = all(`path.${className}`);
        const [left] = path.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
        const radius = projection(FAKE_LOC)[0] - left;
        const halfWidth = Number(path.getAttribute('stroke-width')) / 2;
        return [radius - halfWidth, radius + halfWidth];
    };
    /** The same for the ring of an OSM address */
    const osmEdges = (id: string) => {
        const [ring] = all(`.osm-address.${id}`);
        const [radius, width] = ['r', 'stroke-width'].map((name) => Number(ring.getAttribute(name)));
        return [radius - width / 2, radius + width / 2];
    };
    /** Lines of each text of this class */
    const textsOf = (className: string) => all(`text.${className}`)
        .map((text) => [...text.querySelectorAll('tspan')].map((line) => line.textContent));

    beforeEach(() => {
        api = connectedAddressValidation();
        services.addressValidation = api.service;
        context = iD.coreContext().assetPath('../dist/').init();
        surface = d3_select(document.createElementNS('http://www.w3.org/2000/svg', 'svg')) as any;
        surface.append('g').attr('class', 'data-layer address-validation');
        surface.append('g').attr('class', 'data-layer touch').call(svgTouch() as any);
        vi.spyOn(context, 'surface').mockReturnValue(surface as any);
        editable = vi.spyOn(context.map(), 'editableDataEnabled').mockReturnValue(true);
        zoom = vi.spyOn(context.map(), 'zoom').mockReturnValue(18);
        vi.spyOn(context, 'connection').mockReturnValue(fakeOsmConnection());
        dispatch.call.mockClear();
        layer = svgAddressValidation(projection, context, dispatch);
    });

    afterEach(() => {
        setAddressApiUrl('');
        delete (services as Partial<typeof services>).addressValidation;
        vi.restoreAllMocks();
    });

    /** Draw the map once its tiles have this content */
    async function drawContent(content: Partial<RegistryTile>) {
        answerTiles(api.socket, content);
        draw();
        await vi.waitFor(() => expect(api.service.hasLots()).not.toBeNull());
        // The tiles are answered one after the other
        await vi.waitFor(() => expect(api.service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
        api.socket.requests = [];
        draw();
    }

    it('draws one path for the units, or RQA points, with the same style', async () => {
        await drawContent({
            units: [
                fakeUnit({ id: 'a', loc: metersFrom(FAKE_LOC, 10, 0) }),
                fakeUnit({ id: 'b', loc: metersFrom(FAKE_LOC, 20, 0), aligned: false, builtYear: 2020 }),
                fakeUnit({ id: 'c', loc: metersFrom(FAKE_LOC, 30, 0), flats: 2, approximate: true }),
                fakeUnit({ id: 'd', loc: metersFrom(FAKE_LOC, 40, 0), aligned: true, flats: 6, builtYear: 2019 })
            ],
            rqaPoints: [
                fakeRqaPoint(),
                fakeRqaPoint({ ids: ['rqa-2'], loc: metersFrom(FAKE_LOC, 5, 0) }),
                fakeRqaPoint({ ids: ['rqa-3'], loc: metersFrom(FAKE_LOC, 0, 5), category: 'COMM' })
            ]
        });
        expect(all('path.registry-to-align').map((path) => path.getAttribute('stroke')).sort()).toEqual(['#00FFF0', '#1FBCFF']);
        expect(circles('registry-to-align')).toBe(3);
        expect(all('path.registry-aligned').map((path) => ['fill', 'stroke'].map((name) => path.getAttribute(name))))
            .toEqual([['#FF1226', '#ffffff']]);
        expect(circles('registry-aligned')).toBe(1);
        expect(circles('registry-recent')).toBe(1);
        expect(circles('registry-approximate')).toBe(1);
        // Dots: no length, with round ends
        const [halo] = all('path.registry-approximate');
        expect(halo.getAttribute('stroke-dasharray')).toMatch(/^0,/);
        expect(halo.getAttribute('stroke-linecap')).toBe('round');
        expect(all('path.rqa-point')).toHaveLength(2);
        expect(circles('rqa-point')).toBe(3);
    });

    it('draws the ring of units to align around the one of their OSM address, with a space between them', async () => {
        context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: { 'addr:housenumber': '12' } })]);
        await drawContent({ units: [fakeUnit()] });
        const [inside, ...others] = [...osmEdges('n1'), ...edges('registry-to-align')];
        expect(inside).toBeCloseTo(INNER_RADIUS, 1);
        expect(others).toEqual([2, 3, 7].map((edge) => expect.closeTo(inside + edge, 6)));
    });

    it.each([
        { atZoom: 16, middle: 2, osmWidth: 2, space: 1, unitWidth: 4 },
        { atZoom: 19, middle: 9.6, osmWidth: 2, space: 1.4, unitWidth: 4 },
        { atZoom: 21, middle: 38.3, osmWidth: 5.7, space: 5.7, unitWidth: 15.3 },
        { atZoom: 22, middle: 76.5, osmWidth: 11.5, space: 11.5, unitWidth: 30.6 },
        { atZoom: 23, middle: 76.5, osmWidth: 11.5, space: 11.5, unitWidth: 30.6 }
    ])('sizes the rings in metres, with a minimum in pixels, and as at zoom 22 from closer: zoom $atZoom', async ({ atZoom, middle, osmWidth, space, unitWidth }) => {
        context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: { 'addr:housenumber': '12' } })]);
        layer = svgAddressValidation(fakeProjection(FAKE_LOC, atZoom), context, dispatch);
        zoom.mockReturnValue(atZoom);
        await drawContent({ units: [fakeUnit()] });
        const [inside, outside] = osmEdges('n1');
        const [unitInside, unitOutside] = edges('registry-to-align');
        expect([inside, outside - inside, unitInside - outside, unitOutside - unitInside])
            .toEqual([middle, osmWidth, space, unitWidth].map((size) => expect.closeTo(size, 1)));
    });

    it.each<{ description: string; units?: RegistryUnit[]; door?: Vec2; expected: number }>([
        { description: 'away from the units and the OSM addresses', units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 10, 0) })], expected: 1 },
        { description: 'not on units, whose texts name it', units: [fakeUnit()], expected: 0 },
        { description: 'not on an OSM address', door: FAKE_LOC, expected: 0 }
    ])('draws the dot of an RQA point $description', async ({ units = [], door = metersFrom(FAKE_LOC, 20, 0), expected }) => {
        context.history().merge([new osmNode({ id: 'n1', loc: door, tags: { 'addr:housenumber': '12' } })]);
        await drawContent({ units, rqaPoints: [fakeRqaPoint()] });
        expect(circles('rqa-point')).toBe(expected);
    });

    describe('an RQA point in the lot of units', () => {
        // Far enough for all the texts to be written
        const BESIDE = metersFrom(FAKE_LOC, 0, -30);
        const NEXT = metersFrom(FAKE_LOC, 80, 0);
        const lots = [fakeLot({ size: 80 }), fakeLot({ number: '2', loc: NEXT, size: 80 })];
        const other = fakeRqaPoint({ ids: ['rqa-2'], loc: metersFrom(FAKE_LOC, 0, 30), civic: '14', address: fakeAddress('14 Rue A') });

        it.each<{ description: string; content?: Partial<RegistryTile>; expected: string[] }>([
            { description: 'is not drawn when their texts name it', expected: [] },
            {
                description: 'is not drawn either with another one in the next lot',
                content: { rqaPoints: [fakeRqaPoint({ loc: BESIDE }), { ...other, lon: NEXT[0], lat: NEXT[1] }] },
                expected: ['14 Rue A · PR RQA']
            },
            {
                description: 'is drawn with another one in the lot',
                content: { rqaPoints: [fakeRqaPoint({ loc: BESIDE }), other] },
                expected: ['12 Rue A · PR RQA', '14 Rue A · PR RQA']
            },
            {
                description: 'is drawn when it has another address',
                content: { rqaPoints: [{ ...other, civic: '12', address: fakeAddress('12 Rue B') }] },
                expected: ['12 Rue B · PR RQA']
            },
            {
                description: 'is drawn when their texts do not give the RQA as a source',
                content: {
                    units: [fakeUnit({ addresses: [fakeAddress('12 Rue A', { sources: ['PR'] })] })],
                    rqaPoints: [fakeRqaPoint({ loc: BESIDE, address: fakeAddress('12 Rue A', { sources: ['RQA'] }) })]
                },
                expected: ['12 Rue A · RQA']
            },
            {
                description: 'is drawn in the lot of their neighbours',
                content: { rqaPoints: [fakeRqaPoint({ loc: NEXT })] },
                expected: ['12 Rue A · PR RQA']
            }
        ])('$description', async ({ content, expected }) => {
            await drawContent({
                lots,
                units: [fakeUnit()],
                rqaPoints: [fakeRqaPoint({ loc: BESIDE })],
                ...content
            });
            expect(circles('rqa-point')).toBe(expected.length);
            expect(textsOf('rqa-labels').flat().sort()).toEqual(expected);
        });

        it('does not take the mouse when it is not drawn', async () => {
            await drawContent({ lots, units: [fakeUnit()], rqaPoints: [fakeRqaPoint({ loc: BESIDE })] });
            expect(all('.layer-touch.registry-units .target')).toHaveLength(1);
            expect(all('.layer-touch.rqa-points .target')).toEqual([]);
        });
    });

    describe('OSM addresses', () => {
        const halos = () => all('.osm-address').map((circle) => circle.classList[1]).sort();

        beforeEach(() => {
            const tagsOfNodes: Tags[] = [
                { 'addr:housenumber': '12', 'addr:street': 'Rue A' },
                { entrance: 'main', 'addr:housenumber': '14', 'addr:street': 'Rue A' },
                { entrance: 'yes' },
                { shop: 'bakery', 'addr:housenumber': '16', 'addr:street': 'Rue A' }
            ];
            context.history().merge(tagsOfNodes.map((tags, i) => new osmNode({ id: `n${i + 1}`, loc: metersFrom(FAKE_LOC, i * 20, 0), tags })));
        });

        it('have a ring, not the doors without address nor the shops', async () => {
            await drawContent({});
            expect(halos()).toEqual(['n1', 'n2']);
        });

        it.each<{ description: string; content: Partial<RegistryTile>; expected: string[] }>([
            { description: 'alone', content: {}, expected: ['12 Rue A · OSM', '14 Rue A · OSM'] },
            { description: 'on units with the same address', content: { units: [fakeUnit()] }, expected: ['14 Rue A · OSM'] },
            { description: 'on an RQA point with the same address', content: { rqaPoints: [fakeRqaPoint()] }, expected: ['14 Rue A · OSM'] }
        ])('are written once: $description', async ({ content, expected }) => {
            await drawContent(content);
            expect(textsOf('osm-labels').flat().sort()).toEqual(expected);
        });

        it.each<{ description: string; content: Partial<RegistryTile>; expected: string }>([
            { description: 'units', content: { units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 10, 0), addresses: [fakeAddress('14 Rue A', { sources: ['PR'] })] })] }, expected: '14 Rue A · OSM PR' },
            {
                description: 'units and RQA points, each source once and in order',
                content: {
                    units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 10, 0), addresses: [fakeAddress('14 Rue A')] })],
                    rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 10, 10), civic: '14', address: fakeAddress('14 Rue A', { sources: ['RQA', 'DGEQ'] }) })]
                },
                expected: '14 Rue A · OSM PR RQA DGEQ'
            },
            { description: 'units of another number', content: { units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 10, 0), addresses: [fakeAddress('14A Rue A')] })] }, expected: '14 Rue A · OSM' }
        ])('are written with the sources of the $description elsewhere around', async ({ content, expected }) => {
            await drawContent(content);
            expect(textsOf('osm-labels').flat()).toContain(expected);
        });

        it.each([
            { description: 'number', address: '10 Rue A' },
            { description: 'street', address: '12 Rue B' }
        ])('are written with the units there, first, when they have another $description', async ({ address }) => {
            await drawContent({ units: [fakeUnit({ addresses: [fakeAddress(address)] })] });
            expect(textsOf('registry-labels')[0].slice(0, 2)).toEqual(['12 Rue A · OSM', `${address} · PR RQA`]);
            expect(textsOf('osm-labels')).toEqual([['14 Rue A · OSM']]);
        });
    });

    it.each([
        { on: 'units', content: { units: [fakeUnit({ remarks: [{ kind: 'confirm_osm_place' as const, text: null }] })] }, className: 'registry-labels' },
        { on: 'RQA points alone', content: { rqaPoints: [fakeRqaPoint({ remarks: [{ kind: 'confirm_osm_place' as const, text: null }] })] }, className: 'rqa-labels' }
    ])('writes the area whose address is accepted on $on', async ({ content, className }) => {
        context.history().merge(fakeArea(FAKE_LOC, 40, { 'addr:housenumber': '12', 'addr:street': 'Rue A', leisure: 'park', name: 'Parc A' }));
        await drawContent(content);
        expect(textsOf(className)[0][1]).toBe('Address of the area: Parc A');
    });

    describe('the ring of aligned units without OSM address', () => {
        const DOOR = metersFrom(FAKE_LOC, 5, 0);
        const TAGS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        const range = fakeAddress('12 - 16 Rue A', { street: 'Rue A', civics: ['12', '16'] });
        const unknownStreet = fakeAddress('12 RUE A', { street: null, sources: [] });

        it.each<{ description: string; addresses?: RegistryAddress[]; rqaPoints?: RegistryTile['rqaPoints']; nodes?: Tags[]; isLoaded?: boolean; expected: number }>([
            { description: 'without any address in OSM', expected: 1 },
            { description: 'with only the address of another number', nodes: [{ ...TAGS, 'addr:housenumber': '14' }], expected: 1 },
            { description: 'with only an entrance without address', nodes: [{ entrance: 'yes' }], expected: 1 },
            { description: 'with their address', nodes: [TAGS], expected: 0 },
            { description: 'with their address on a shop', nodes: [{ ...TAGS, shop: 'bakery' }], expected: 0 },
            { description: 'with one of their two addresses', addresses: [fakeAddress('3 Rue B'), fakeAddress('12 Rue A')], nodes: [TAGS], expected: 0 },
            { description: 'with one number of their range, the other one not in the RQA', addresses: [range], nodes: [TAGS], expected: 0 },
            {
                description: 'with one number of their range, the other one in the RQA',
                addresses: [range],
                rqaPoints: [fakeRqaPoint({ civic: '16', address: fakeAddress('16 Rue A') })],
                nodes: [TAGS],
                expected: 1
            },
            { description: 'with no number of their range', addresses: [range], expected: 1 },
            { description: 'whose street is not combined, with no address in their lot', addresses: [unknownStreet], expected: 1 },
            {
                description: 'whose street is not combined, with addresses in their lot',
                addresses: [unknownStreet],
                nodes: [{ ...TAGS, 'addr:housenumber': '14' }, { ...TAGS, 'addr:housenumber': '16' }],
                expected: 0
            },
            { description: 'without number', addresses: [fakeAddress('Rue A', { street: 'Rue A', civics: [] })], expected: 0 },
            { description: 'without address', addresses: [], expected: 0 },
            { description: 'before the OSM data is loaded', isLoaded: false, expected: 0 }
        ])('is drawn around units $description: $expected', async ({ addresses = [fakeAddress('12 Rue A')], rqaPoints = [], nodes = [], isLoaded = true, expected }) => {
            vi.spyOn(context, 'connection').mockReturnValue(fakeOsmConnection(() => isLoaded));
            context.history().merge(nodes.map((tags, i) => new osmNode({ id: `n${i + 1}`, loc: metersFrom(DOOR, 0, i * 3), tags })));
            await drawContent({ lots: [fakeLot()], rqaPoints, units: [fakeUnit({ aligned: true, addresses, civic: addresses[0]?.civics[0] ?? null })] });
            expect(circles('registry-not-in-osm')).toBe(expected);
        });

        it.each([
            { description: 'to align', units: [fakeUnit()] },
            { description: 'to align, with an aligned one at the same place', units: [fakeUnit(), fakeUnit({ id: 'b', aligned: true })] },
            { description: 'postponed', units: [fakeUnit({ aligned: true, postponed: { reason: null, revalidate: false } })] }
        ])('is not drawn around units $description', async ({ units }) => {
            await drawContent({ lots: [fakeLot()], units });
            expect(circles('registry-not-in-osm')).toBe(0);
        });

        it.each([
            { description: 'with their dot', atZoom: 18 },
            { description: 'from farther than their dot', atZoom: 16 }
        ])('is the same, opaque, $description', async ({ atZoom }) => {
            zoom.mockReturnValue(atZoom);
            await drawContent({ lots: [fakeLot()], units: [fakeUnit({ aligned: true })] });
            const [ring] = all('path.registry-not-in-osm');
            expect(['stroke', 'stroke-dasharray', 'opacity'].map((name) => ring.getAttribute(name))).toEqual(['#ff0000', '6,3', null]);
            const outside = INNER_RADIUS + 7 + 5;
            expect(edges('registry-not-in-osm')).toEqual([outside, outside + 3].map((edge) => expect.closeTo(edge, 1)));
        });

        it('goes once the address is added in iD, and comes back once it is undone', async () => {
            await drawContent({ lots: [fakeLot()], units: [fakeUnit({ aligned: true })] });
            const count = () => {
                draw();
                return circles('registry-not-in-osm');
            };
            expect(count()).toBe(1);
            context.perform(actionAddEntity(new osmNode({ loc: DOOR, tags: TAGS })), 'Add an address');
            expect(count()).toBe(0);
            context.undo();
            expect(count()).toBe(1);
        });
    });

    describe('the ring of an incomplete OSM address', () => {
        const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        const WHOLE = { ...ADDRESS, 'addr:postcode': 'H7X 1A1', 'addr:city': 'Laval' };
        const rqaPoints = [fakeRqaPoint({ osmTags: WHOLE })];

        it.each<{ description: string; tags: Tags; content?: Partial<RegistryTile>; expected: number }>([
            { description: 'without its postal code and city', tags: ADDRESS, expected: 1 },
            { description: 'without them, on units to align', tags: ADDRESS, content: { units: [fakeUnit()] }, expected: 1 },
            { description: 'without them, on aligned units', tags: ADDRESS, content: { units: [fakeUnit({ aligned: true })] }, expected: 1 },
            { description: 'with the whole address', tags: WHOLE, expected: 0 },
            { description: 'without address', tags: { entrance: 'yes' }, expected: 0 }
        ])('is drawn around a door $description: $expected', async ({ tags, content, expected }) => {
            context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags })]);
            await drawContent({ rqaPoints, ...content });
            expect(circles('registry-incomplete')).toBe(expected);
            expect(circles('registry-not-in-osm')).toBe(0);
        });

        it('is dotted and orange, outside the ones of the units', async () => {
            context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: ADDRESS })]);
            await drawContent({ rqaPoints });
            const [ring] = all('path.registry-incomplete');
            expect(['stroke', 'stroke-dasharray', 'opacity'].map((name) => ring.getAttribute(name))).toEqual(['#ff8c00', '3,3', null]);
            const outside = INNER_RADIUS + 7 + 5;
            expect(edges('registry-incomplete')).toEqual([outside, outside + 3].map((edge) => expect.closeTo(edge, 1)));
        });

        it('goes once the address is completed in iD, and comes back once it is undone', async () => {
            context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: ADDRESS })]);
            await drawContent({ rqaPoints });
            const count = () => {
                draw();
                return circles('registry-incomplete');
            };
            expect(count()).toBe(1);
            context.perform(actionChangeTags('n1', WHOLE), 'Complete an address');
            expect(count()).toBe(0);
            context.undo();
            expect(count()).toBe(1);
        });

        it('keeps the texts of the address away', async () => {
            const left = () => Number(all('text.osm-labels tspan')[0].getAttribute('x'));
            context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: WHOLE })]);
            await drawContent({ rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 0, -30), osmTags: WHOLE })] });
            const complete = left();
            context.perform(actionChangeTags('n1', ADDRESS), 'Remove tags');
            draw();
            // From the ring of the OSM address, 2 px wide, to the outside of the one of the incomplete address
            expect(left() - complete).toBeCloseTo(13, 1);
        });

        it('keeps the texts of the units away', async () => {
            const left = () => Number(all('text.registry-labels tspan')[0].getAttribute('x'));
            context.history().merge([new osmNode({ id: 'n1', loc: FAKE_LOC, tags: WHOLE })]);
            await drawContent({ rqaPoints, units: [fakeUnit()] });
            const complete = left();
            context.perform(actionChangeTags('n1', ADDRESS), 'Remove tags');
            draw();
            // The gap between the two rings, and the width of the one of the incomplete address
            expect(left() - complete).toBeCloseTo(5 + 3, 1);
        });
    });

    describe('the ring of a postponed address still in OSM', () => {
        const ADDRESS = { 'addr:housenumber': '12', 'addr:street': 'Rue A' };
        const postponed = { reason: null, revalidate: false };

        it.each([
            { description: 'a postponed unit', unit: fakeUnit({ aligned: true, postponed }), expected: 1 },
            { description: 'a unit', unit: fakeUnit({ aligned: true }), expected: 0 }
        ])('is drawn around the address of $description: $expected', async ({ unit, expected }) => {
            context.history().merge([new osmNode({ id: 'n1', loc: metersFrom(FAKE_LOC, 3, 0), tags: ADDRESS })]);
            await drawContent({ units: [unit], rqaPoints: [fakeRqaPoint({ osmTags: { ...ADDRESS, 'addr:city': 'Laval' } })] });
            expect(circles('registry-to-remove')).toBe(expected);
            // Nothing is to complete in an address to remove
            expect(circles('registry-incomplete')).toBe(1 - expected);
        });
    });

    it('draws several units at the same place once, with their number', async () => {
        await drawContent({
            units: [
                fakeUnit({ id: 'a', aligned: true, flats: 1 }),
                fakeUnit({ id: 'b', flats: 4 }),
                fakeUnit({ id: 'c', flats: null })
            ]
        });
        expect(circles('registry-to-align')).toBe(1);
        expect(all('path.registry-to-align')[0].getAttribute('stroke')).toBe('#FFC400');
        expect(circles('registry-aligned')).toBe(0);
        expect(textsOf('registry-count')).toEqual([['3']]);
        expect(textsOf('registry-labels')).toEqual([['12 Rue A · PR RQA']]);
    });

    describe('line between a unit and its door', () => {
        const DOOR = metersFrom(FAKE_LOC, 5, 5);
        const pathsTo = (door: Vec2) => {
            const [from, to] = [FAKE_LOC, door].map((loc) => projection(loc).join());
            return [`M${from}L${to}`];
        };

        it.each<{ description: string; door?: Vec2; unit?: Partial<RegistryUnit>; atZoom?: number; expected: string[] }>([
            { description: 'is drawn when it is elsewhere in the lot', expected: pathsTo(DOOR) },
            { description: 'is not drawn at the same point', door: FAKE_LOC, expected: [] },
            { description: 'is not drawn when they are separated', unit: { separated: true }, expected: [] },
            { description: 'is not drawn from farther', atZoom: 17, expected: [] }
        ])('$description', async ({ door = DOOR, unit, atZoom = 18, expected }) => {
            context.history().merge([new osmNode({ id: 'n1', loc: door, tags: { 'addr:housenumber': '12' } })]);
            zoom.mockReturnValue(atZoom);
            await drawContent({ lots: [fakeLot()], units: [fakeUnit(unit)] });
            expect(all('path.registry-door').map((path) => path.getAttribute('d'))).toEqual(expected);
        });
    });

    describe('line between an address in the lot of another number and its unit', () => {
        const BESIDE = metersFrom(FAKE_LOC, 20, 0);
        const drawn = [`M${projection(roundedLoc(BESIDE))}L${projection(FAKE_LOC)}`];

        it.each([
            { description: 'is drawn', address: BESIDE, atZoom: 18, expected: drawn },
            { description: 'is not drawn from farther', address: BESIDE, atZoom: 17, expected: [] },
            { description: 'is not drawn once they are in the same lot', address: FAKE_LOC, atZoom: 18, expected: [] }
        ])('$description', async ({ address, atZoom, expected }) => {
            zoom.mockReturnValue(atZoom);
            vi.spyOn(api.service.warnings, 'list').mockReturnValue([fakeWarning({ loc: address })]);
            await drawContent({
                lots: [fakeLot(), fakeLot({ number: '2', loc: BESIDE })],
                units: [fakeUnit()],
                rqaPoints: [fakeRqaPoint({ loc: address })]
            });
            expect(all('path.registry-warning').map((path) => path.getAttribute('d'))).toEqual(expected);
            expect(all('path.registry-warning').every((path) => path.hasAttribute('stroke-dasharray'))).toBe(true);
        });
    });

    it('highlights the addresses to check of the view which are not settled, at any zoom', async () => {
        const [beside, outside] = [20, 5000].map((east) => metersFrom(FAKE_LOC, east, 0));
        zoom.mockReturnValue(17);
        vi.spyOn(api.service.warnings, 'list').mockReturnValue([
            fakeWarning({ ids: ['x'], loc: beside }),
            fakeWarning({ ids: ['y'], loc: outside }),
            fakeWarning({ ids: ['settled'], loc: FAKE_LOC })
        ]);
        await drawContent({ lots: [fakeLot(), fakeLot({ number: '2', loc: beside })], units: [fakeUnit()] });
        const [highlight, ...others] = all('path.registry-to-check');
        expect(others).toEqual([]);
        const [x, y] = projection(beside);
        expect(highlight.getAttribute('d')!.match(/M/g)).toHaveLength(1);
        const [left, top] = highlight.getAttribute('d')!.match(/-?[\d.]+/g)!.map(Number);
        expect(left).toBeLessThan(x);
        expect(top).toBeCloseTo(y, 6);
    });

    it('draws the lots, those which no longer exist dashed, with their owners', async () => {
        await drawContent({
            lots: [
                fakeLot({ owners: ['<b>Proprio A</b>'] }),
                fakeLot({ number: '2', loc: metersFrom(FAKE_LOC, 40, 0), owners: [] }),
                fakeLot({ number: '3', loc: metersFrom(FAKE_LOC, 60, 0), state: 'gone', owners: ['Proprio C'] })
            ]
        });
        expect(all('path.registry-lots:not([stroke-dasharray])')).toHaveLength(1);
        expect(all('path.registry-lots[stroke-dasharray]')).toHaveLength(1);
        expect(all('path.registry-lots').map((path) => path.getAttribute('opacity'))).toEqual(['0.6', '0.6']);
        expect(textsOf('registry-owners').sort()).toEqual([['<b>Proprio A</b>'], ['Proprio C']]);
        expect(all('b')).toEqual([]);
    });

    it('writes the texts of the unit at the center of the map before the ones of the others', async () => {
        const around = Array.from({ length: 200 }, (_, i) => fakeUnit({
            id: `a${i}`,
            loc: metersFrom(FAKE_LOC, (i % 20) - 10, Math.floor(i / 20) - 5.3),
            addresses: [fakeAddress('14 Rue A')]
        }));
        await drawContent({ units: [...around, fakeUnit({ id: 'z' })] });
        const texts = textsOf('registry-labels');
        expect(texts.length).toBeLessThan(201);
        expect(texts).toContainEqual(expect.arrayContaining(['12 Rue A · PR RQA']));
    });

    it('writes the texts farther when they would hide the rings of the neighbours', async () => {
        // Row of houses in a diagonal, by their distances in pixels
        const locs = [0, 1, 2].map((i) => projection.invert([300 + 13 * i, 300 + 29 * i]));
        await drawContent({ units: locs.map((loc, i) => fakeUnit({ id: `${i}`, loc, addresses: [fakeAddress(`${i} Rue A`)] })) });
        expect(textsOf('registry-labels').map(([address]) => address)).toEqual(['0 Rue A · PR RQA', '1 Rue A · PR RQA', '2 Rue A · PR RQA']);
        const middle = all('text.registry-labels')[1];
        expect(Number(middle.querySelector('tspan')!.getAttribute('x'))).toBeCloseTo(313 + INNER_RADIUS + 7 + 17, 1);
    });

    describe('an aligned point', () => {
        const NEXT = metersFrom(FAKE_LOC, 30, 0);
        const opacityOf = (selector: string) => all(selector).map((element) => (
            Number(element.style.opacity || element.getAttribute('opacity') || 1)
        ));

        beforeEach(() => {
            context.history().merge([
                new osmNode({ id: 'n1', loc: FAKE_LOC, tags: { 'addr:housenumber': '12' } }),
                new osmNode({ id: 'n2', loc: NEXT, tags: { 'addr:housenumber': '14' } })
            ]);
        });

        it('is a dot half transparent with all its texts, the ring of its OSM address being there only when iD marks it', async () => {
            await drawContent({
                units: ['a', 'b'].map((id) => fakeUnit({ id, aligned: true, builtYear: 2020, approximate: true })),
                rqaPoints: [fakeRqaPoint({ address: fakeAddress('12 Rue B') })]
            });
            expect(edges('registry-aligned')[1]).toBeCloseTo(3);
            expect(['registry-to-align', 'registry-recent', 'registry-approximate'].map(circles)).toEqual([0, 0, 1]);
            expect(opacityOf('path.registry-aligned')).toEqual([0.5]);
            expect(opacityOf('text.registry-labels')).toEqual([0.5]);
            expect(opacityOf('path.registry-count-disc, text.registry-count')).toEqual([0.5, 0.5]);
            expect(opacityOf('text.rqa-labels')).toEqual([0.5]);
            expect(opacityOf('.osm-address.n1')).toEqual([0]);
            // Without units
            expect(opacityOf('.osm-address.n2')).toEqual([0.6]);
            expect(opacityOf('text.osm-labels')).toEqual([1]);
        });

        it('has a ring as long as one of its units is to align', async () => {
            await drawContent({ units: [fakeUnit({ id: 'a', aligned: true }), fakeUnit({ id: 'b' })] });
            expect(['registry-to-align', 'registry-aligned'].map(circles)).toEqual([1, 0]);
            expect(opacityOf('text.registry-labels')).toEqual([1]);
            expect(opacityOf('.osm-address.n1')).toEqual([0.6]);
        });

        it('is opaque until it is saved', async () => {
            await drawContent({ units: [fakeUnit()] });
            const { service, socket } = api;
            const place = { units: service.units(new geoExtent(FAKE_LOC)), rqaPoints: [] };
            service.replay(service.movesTo(place, NEXT), 'to');
            draw();
            expect(circles('registry-aligned')).toBe(1);
            expect(opacityOf('path.registry-aligned, text.registry-labels')).toEqual([1, 1]);

            socket.answer = () => ({ status: 'ok', result: null });
            await service.save();
            draw();
            expect(opacityOf('path.registry-aligned, text.registry-labels')).toEqual([0.5, 0.5]);
        });

        it.each([
            { revalidate: false, expected: [0.5, 0.5] },
            { revalidate: true, expected: [1, 1] }
        ])('is opaque once its postponed address is to validate again: $revalidate', async ({ revalidate, expected }) => {
            await drawContent({ units: [fakeUnit({ aligned: true, postponed: { reason: null, revalidate } })] });
            expect(opacityOf('path.registry-aligned, text.registry-labels')).toEqual(expected);
        });

        it.each([
            { atZoom: 17, dots: 1 },
            { atZoom: 16.9, dots: 0 }
        ])('is there from zoom 17: zoom $atZoom', async ({ atZoom, dots }) => {
            zoom.mockReturnValue(atZoom);
            await drawContent({
                units: [fakeUnit({ id: 'a', aligned: true }), fakeUnit({ id: 'b', loc: metersFrom(FAKE_LOC, 10, 0) })],
                rqaPoints: [fakeRqaPoint()]
            });
            expect(['registry-aligned', 'registry-to-align', 'rqa-point'].map(circles)).toEqual([dots, 1, 0]);
        });
    });

    it('writes the owners at the center of their lot', async () => {
        await drawContent({ lots: [fakeLot()] });
        const [line] = all('text.registry-owners tspan');
        expect(Number(line.getAttribute('x'))).toBeCloseTo(300, 0);
    });

    it('writes the owners half transparent, and the other texts opaque', async () => {
        await drawContent({ lots: [fakeLot({ size: 40 })], units: [fakeUnit()] });
        expect(all('text.registry-owners').map((text) => text.style.opacity)).toEqual(['0.5']);
        expect(all('text.registry-labels').map((text) => text.style.opacity)).toEqual(['1']);
    });

    it('writes the owners inside their lot, not on the texts of its unit', async () => {
        await drawContent({ lots: [fakeLot({ size: 40 })], units: [fakeUnit()] });
        const [owners, unit] = ['registry-owners', 'registry-labels'].map((name) => (
            all(`text.${name} tspan`).map((line) => Number(line.getAttribute('y')))
        ));
        expect(owners).toHaveLength(1);
        expect(unit).toHaveLength(3);
        const isAside = owners[0] < Math.min(...unit) || owners[0] > Math.max(...unit);
        expect(isAside).toBe(true);
        expect(Math.abs(owners[0] - 300)).toBeLessThan(80);
    });

    it('writes the RQA addresses of a place under it', async () => {
        await drawContent({ rqaPoints: ['14 Rue A', '12 Rue A', '100 Rue A'].map((text) => fakeRqaPoint({ ids: [text], address: fakeAddress(text) })) });
        expect(textsOf('rqa-labels')).toEqual([['12 Rue A · PR RQA', '14 Rue A · PR RQA', '100 Rue A · PR RQA']]);
    });

    it('writes the RQA addresses which are not already the ones of the units at their point', async () => {
        await drawContent({
            units: [fakeUnit({ levelsAreaM2: null, buildingValue: null, landAreaM2: null })],
            rqaPoints: ['12 Rue A', '14 Rue A'].map((text) => fakeRqaPoint({ ids: [text], address: fakeAddress(text) }))
        });
        expect(textsOf('rqa-labels')).toEqual([['14 Rue A · PR RQA']]);
    });

    it.each([
        { atZoom: 18, crosses: 2, expected: [['10 Rue A · RQA destroyed 2026-02-01'], ['8 Rue A · RQA destroyed 2025-10-01']] },
        { atZoom: 17.9, crosses: 0, expected: [] }
    ])('marks the destroyed RQA addresses with their date from zoom 18: zoom $atZoom', async ({ atZoom, crosses, expected }) => {
        zoom.mockReturnValue(atZoom);
        const other = fakeDestroyed({ id: 'rqa-8', loc: metersFrom(FAKE_LOC, 0, 30), text: '8 Rue A', destroyedOn: '2025-10-01' });
        await drawContent({ units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 0, 60) })], destroyedAddresses: [fakeDestroyed(), other] });
        expect(textsOf('rqa-destroyed-labels').sort()).toEqual(expected);
        // Two lines for each cross
        expect(circles('rqa-destroyed')).toBe(2 * crosses);
    });

    it('marks the addresses removed from the RQA while its history is shown, as the destroyed ones when it tells so', async () => {
        const removedAddresses = [
            fakeRemoved(),
            fakeRemoved({ id: 'rqa-8', loc: metersFrom(FAKE_LOC, 0, 30), text: '8 Rue A', destroyedOn: '2025-10-01' })
        ];
        api.service.showHistory(true);
        await drawContent({ units: [fakeUnit({ loc: metersFrom(FAKE_LOC, 0, 60) })], removedAddresses });
        expect(textsOf('rqa-removed-labels')).toEqual([['6 Rue A · removed from the RQA, was there from … to 2026-03-01']]);
        expect(textsOf('rqa-destroyed-labels')).toEqual([['8 Rue A · RQA destroyed 2025-10-01']]);
        // Two lines for each cross
        expect([circles('rqa-removed'), circles('rqa-destroyed')]).toEqual([2, 2]);
        api.service.showHistory(false);
        draw();
        expect(textsOf('rqa-removed-labels')).toEqual([]);
        expect([circles('rqa-removed'), circles('rqa-destroyed')]).toEqual([0, 0]);
    });

    it('writes OSM with the addresses which are there, as edited', async () => {
        const door = new osmNode({ id: 'n1', loc: metersFrom(FAKE_LOC, 5, 5), tags: { 'addr:housenumber': '12', 'addr:street': 'Rue A' } });
        context.history().merge([door]);
        await drawContent({ units: [fakeUnit()], rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 0, -20) })] });
        const addresses = () => [textsOf('registry-labels')[0][0], textsOf('rqa-labels')[0][0]];
        expect(addresses()).toEqual(['12 Rue A · OSM PR RQA', '12 Rue A · OSM PR RQA']);
        context.perform(actionDeleteNode('n1'), 'delete');
        draw();
        expect(addresses()).toEqual(['12 Rue A · PR RQA', '12 Rue A · PR RQA']);
    });

    it('has no text below zoom 18', async () => {
        await drawContent({ lots: [fakeLot({ size: 60 })], units: ['a', 'b'].map((id) => fakeUnit({ id })), rqaPoints: [fakeRqaPoint({ loc: metersFrom(FAKE_LOC, 0, 25), address: fakeAddress('12 Rue B') })] });
        expect(all('text').map((text) => text.getAttribute('class')).sort())
            .toEqual(['registry-count', 'registry-labels', 'registry-owners', 'rqa-labels']);
        zoom.mockReturnValue(17.9);
        draw();
        expect(all('text')).toEqual([]);
        expect(circles('registry-to-align')).toBe(1);
        expect(circles('rqa-point')).toBe(1);
        expect(all('path.registry-lots')).toHaveLength(1);
    });

    describe('targets', () => {
        const targets = () => surface.selectAll<SVGElement, RegistryItem>('.layer-touch.registry-units .target');

        it('are one per place, bound to its units, under the ones of the OSM points', async () => {
            await drawContent({
                units: [fakeUnit({ id: 'b' }), fakeUnit({ id: 'a' }), fakeUnit({ id: 'c', loc: metersFrom(FAKE_LOC, 10, 0) })]
            });
            expect(targets().data().map(({ id, units }) => [id, units.length]).sort()).toEqual([['a', 2], ['c', 1]]);
            expect(targets().filter('.qaItem.addressValidation.itemId-a').size()).toBe(1);
            const groups = all('.layer-touch').map((group) => group.classList[1]);
            expect(groups.indexOf('registry-units')).toBeGreaterThan(groups.indexOf('lines'));
            expect(groups.indexOf('registry-units')).toBeLessThan(groups.indexOf('points'));
        });

        it('are also on the RQA point of units, when it is drawn elsewhere, and on the ones without unit', async () => {
            const [beside, next] = [5, 20].map((east) => metersFrom(FAKE_LOC, east, 0));
            const alone = metersFrom(next, 0, 5);
            await drawContent({
                lots: [fakeLot(), fakeLot({ number: '2', loc: next })],
                units: [fakeUnit({ id: 'a' }), fakeUnit({ id: 'b', loc: next, civic: '14' })],
                rqaPoints: [
                    fakeRqaPoint({ ids: ['x'], loc: beside, address: fakeAddress('12 Rue B') }),
                    fakeRqaPoint({ ids: ['y'], loc: next, civic: '14' }),
                    fakeRqaPoint({ ids: ['other'], loc: alone, civic: '16' })
                ]
            });
            const rqaTargets = surface.selectAll<SVGElement, RegistryItem>('.layer-touch.rqa-points .target');
            expect(rqaTargets.data().map(({ id, loc }) => [id, loc])).toEqual([['a', roundedLoc(beside)], ['other', roundedLoc(alone)]]);
            const groups = all('.layer-touch').map((group) => group.classList[1]);
            expect(groups.indexOf('rqa-points')).toBe(groups.indexOf('registry-units') - 1);
        });

        it('are not there below zoom 18, nor when the layer is disabled', async () => {
            await drawContent({ units: [fakeUnit()] });
            zoom.mockReturnValue(17.9);
            draw();
            expect(targets().size()).toBe(0);
            zoom.mockReturnValue(18);
            draw();
            expect(targets().size()).toBe(1);
            layer.enabled(false);
            draw();
            expect(targets().size()).toBe(0);
        });
    });

    it('marks the selected unit', async () => {
        await drawContent({ units: [fakeUnit()] });
        expect(circles('registry-selected')).toBe(0);
        context.selectedErrorID('unit-1');
        draw();
        expect(circles('registry-selected')).toBe(1);
    });

    it.each([
        { description: 'leaves the selected unit', selected: 'unit-1', modes: ['browse'] },
        { description: 'keeps the selected item of another service', selected: 'osmose-1', modes: [] }
    ])('$description once disabled', async ({ selected, modes }) => {
        await drawContent({ units: [fakeUnit()] });
        context.selectedErrorID(selected);
        const enter = vi.spyOn(context, 'enter').mockImplementation(() => {});
        layer.enabled(false);
        expect(enter.mock.calls.map(([mode]) => (mode as any).id)).toEqual(modes);
    });

    it.each([
        { revalidate: false, expected: [0, 1] },
        { revalidate: true, expected: [1, 0] }
    ])('draws a postponed unit to align as an aligned one, until it is to validate again: $revalidate', async ({ revalidate, expected }) => {
        await drawContent({ units: [fakeUnit({ postponed: { reason: null, revalidate } })] });
        expect(['registry-to-align', 'registry-aligned'].map(circles)).toEqual(expected);
    });

    it('draws a moved unit where it is, aligned, without request', async () => {
        await drawContent({ units: [fakeUnit()] });
        const moves = api.service.movesTo(
            { units: api.service.units(new geoExtent(FAKE_LOC)), rqaPoints: [] },
            metersFrom(FAKE_LOC, 5, 0)
        );
        api.service.replay(moves, 'to');
        draw();
        expect(circles('registry-to-align')).toBe(0);
        expect(circles('registry-aligned')).toBe(1);
        expect(api.socket.requests).toEqual([]);
    });

    describe('in the map of iD', () => {
        const DOOR = metersFrom(FAKE_LOC, 15, 0);
        let map: Awaited<ReturnType<typeof addressMap>>;
        const isHidden = () => map.container.select('g.point.n1').classed('under-ring');
        const osmTexts = () => map.container.selectAll('.osm-labels').nodes().map((text: Element) => text.textContent);

        beforeEach(async () => {
            map = await addressMap({ lots: [fakeLot()], units: [fakeUnit()] });
            map.addNode(DOOR, { 'addr:housenumber': '14' }, 'n1');
            map.addNode(metersFrom(FAKE_LOC, -15, 0), { amenity: 'bench' }, 'n2');
            map.redraw();
        });

        afterEach(() => { map.remove(); });

        it('the marker of iD is hidden under the ring of an OSM address, only while the ring is there', () => {
            expect(isHidden()).toBe(true);
            expect(map.container.select('g.point.n2').classed('under-ring')).toBe(false);
            map.context.layers().layer('address-validation').enabled(false);
            map.redraw();
            expect(isHidden()).toBe(false);
        });

        it('the OSM addresses are the ones as edited', () => {
            expect(osmTexts()).toEqual(['14 · OSM']);
            map.context.perform(actionChangeTags('n1', { 'addr:housenumber': '16' }), 'change');
            expect(osmTexts()).toEqual(['16 · OSM']);
            map.context.undo();
            expect(osmTexts()).toEqual(['14 · OSM']);
        });
    });

    it('leaves out what is outside of the view', async () => {
        const far = metersFrom(FAKE_LOC, 300, 0);
        await drawContent({ lots: [fakeLot({ loc: far })], units: [fakeUnit({ loc: far })] });
        expect(all('path, text, circle')).toEqual([]);
    });

    it.each([
        { description: 'the OSM data is hidden or too far to be edited', hide: () => { editable.mockReturnValue(false); } },
        { description: 'the layer is disabled', hide: () => { layer.enabled(false); } },
        { description: 'the service is removed', hide: () => { delete (services as Partial<typeof services>).addressValidation; } },
        { description: 'no API is used', hide: () => { vi.spyOn(api.service, 'status').mockReturnValue('off'); } }
    ])('draws and asks nothing when $description', async ({ hide }) => {
        await drawContent({ lots: [fakeLot()], units: [fakeUnit()] });
        expect(all('path, text')).not.toEqual([]);
        hide();
        draw();
        expect(all('path, text, circle')).toEqual([]);
        expect(api.socket.requests).toEqual([]);
    });

    describe('asks to be drawn again when its data changes', () => {
        /** Once the changes of 100 ms are drawn together */
        const afterRedraws = () => new Promise((resolve) => { window.setTimeout(resolve, 200); });
        const move = (east: number) => api.service.replay(
            api.service.movesTo(
                { units: api.service.units(new geoExtent([-180, -85], [180, 85])), rqaPoints: [] },
                metersFrom(FAKE_LOC, east, 0)
            ),
            'to'
        );

        beforeEach(async () => {
            await drawContent({ units: [fakeUnit()] });
            await afterRedraws();
            dispatch.call.mockClear();
            move(1);
            draw();
        });

        it('at once after a while without any', () => {
            expect(dispatch.call.mock.calls).toEqual([['change']]);
        });

        it('once for several changes', async () => {
            move(5);
            move(10);
            expect(dispatch.call).toHaveBeenCalledTimes(1);
            await afterRedraws();
            expect(dispatch.call).toHaveBeenCalledTimes(2);
        });

        it('at once on demand', async () => {
            move(5);
            layer.redraw();
            expect(dispatch.call).toHaveBeenCalledTimes(2);
            draw();
            await afterRedraws();
            expect(dispatch.call).toHaveBeenCalledTimes(2);
        });

        it('unless it was drawn since', async () => {
            move(5);
            draw();
            await afterRedraws();
            expect(dispatch.call).toHaveBeenCalledTimes(1);
        });
    });
});
