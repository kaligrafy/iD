import {
    COMPLETENESS_REGIONS_PREF,
    DEFAULT_RANDOM_ZONE_SIZE_METERS,
    RANDOM_ZONE_HEIGHT_PREF,
    RANDOM_ZONE_REQUIREMENT_PREF,
    RANDOM_ZONE_WIDTH_PREF,
    addCompletenessRegion,
    getCompletenessRegions,
    isInCompletenessRegion,
    randomPointInRegion,
    randomZoneRequirement,
    randomZoneSizeMeters,
    rectangleAround,
    regionRingsOf,
    removeCompletenessRegion,
    zoneHoldsFeatures
} from '../../../modules/core/completeness_regions';
import type { CompletenessRegion } from '../../../modules/core/completeness_regions';
import type { Vec2 } from '../../../modules/geo/vector';
import type { EntityId } from '../../../modules/osm';

describe('completeness regions', function () {
    // A 0.1° square with a 0.02° hole at its centre
    const OUTER: Vec2[] = [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1], [0, 0]];
    const INNER: Vec2[] = [[0.04, 0.04], [0.06, 0.04], [0.06, 0.06], [0.04, 0.06], [0.04, 0.04]];
    const REGION: CompletenessRegion = { id: 'r1', name: 'Region', rings: [OUTER, INNER] };
    // A 0.01° square zone around [0.025, 0.025]
    const ZONE: Vec2[] = [[0.02, 0.02], [0.03, 0.02], [0.03, 0.03], [0.02, 0.03]];

    afterEach(function () {
        [COMPLETENESS_REGIONS_PREF, RANDOM_ZONE_WIDTH_PREF, RANDOM_ZONE_HEIGHT_PREF, RANDOM_ZONE_REQUIREMENT_PREF]
            .forEach((key) => iD.prefs(key, null));
    });

    describe('addCompletenessRegion', function () {
        it('stores the region with coordinates rounded to 6 decimals', function () {
            addCompletenessRegion({ id: 'w1', name: 'Park', rings: [[[0.12345678, 0], [1, 0], [1, 1], [0.12345678, 0]]] });

            expect(getCompletenessRegions()).toEqual([{ id: 'w1', name: 'Park', rings: [[[0.123457, 0], [1, 0], [1, 1], [0.123457, 0]]] }]);
        });

        it('replaces the region copied from the same feature', function () {
            addCompletenessRegion(REGION);
            addCompletenessRegion({ ...REGION, name: 'Renamed' });

            expect(getCompletenessRegions().map((region) => region.name)).toEqual(['Renamed']);
        });

        it('refuses a region without a closed ring of 3 vertices', function () {
            expect(() => addCompletenessRegion({ id: 'w1', name: 'Line', rings: [[[0, 0], [1, 1], [0, 0]]] })).toThrow();
        });
    });

    describe('getCompletenessRegions', function () {
        test.each([
            { description: 'no preference', stored: null },
            { description: 'invalid JSON', stored: '{' },
            { description: 'a region without rings', stored: JSON.stringify([{ id: 'r1', name: 'Region', rings: [] }]) }
        ])('gives no region for $description', function ({ stored }) {
            iD.prefs(COMPLETENESS_REGIONS_PREF, stored);

            expect(getCompletenessRegions()).toEqual([]);
        });
    });

    describe('removeCompletenessRegion', function () {
        it('deletes the region only', function () {
            addCompletenessRegion(REGION);
            addCompletenessRegion({ ...REGION, id: 'r2' });
            removeCompletenessRegion('r1');

            expect(getCompletenessRegions().map((region) => region.id)).toEqual(['r2']);
        });
    });

    describe('isInCompletenessRegion', function () {
        test.each([
            { description: 'in the outer ring', point: [0.02, 0.02] as Vec2, expected: true },
            { description: 'in the hole', point: [0.05, 0.05] as Vec2, expected: false },
            { description: 'outside', point: [0.2, 0.05] as Vec2, expected: false }
        ])('is $expected for a point $description', function ({ point, expected }) {
            expect(isInCompletenessRegion(REGION, point)).toEqual(expected);
        });
    });

    describe('regionRingsOf', function () {
        function node(id: EntityId, loc: Vec2) {
            return new iD.osmNode({ id, loc });
        }
        const NODES = [node('n1', [0, 0]), node('n2', [1, 0]), node('n3', [1, 1]), node('n4', [0, 1])];

        it('gives the ring of a closed way', function () {
            const way = new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'] });
            const graph = new iD.coreGraph([...NODES, way]);

            expect(regionRingsOf(way, graph)).toEqual([[[0, 0], [1, 0], [1, 1], [0, 0]]]);
        });

        it('gives no ring for an open way', function () {
            const way = new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3'] });
            const graph = new iD.coreGraph([...NODES, way]);

            expect(regionRingsOf(way, graph)).toEqual([]);
        });

        it('joins the outer ways of a boundary relation', function () {
            const south = new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3'] });
            const north = new iD.osmWay({ id: 'w2', nodes: ['n3', 'n4', 'n1'] });
            const boundary = new iD.osmRelation({
                id: 'r1',
                tags: { type: 'boundary', boundary: 'administrative' },
                members: [{ id: 'w1', type: 'way', role: 'outer' }, { id: 'w2', type: 'way', role: 'outer' }, { id: 'n1', type: 'node', role: 'admin_centre' }]
            });
            const graph = new iD.coreGraph([...NODES, south, north, boundary]);

            const rings = regionRingsOf(boundary, graph);
            expect(rings.length).toEqual(1);
            expect(rings[0].length).toEqual(5);
        });
    });

    describe('random zone preferences', function () {
        it('gives the default size and requirement when nothing is set', function () {
            expect(randomZoneSizeMeters()).toEqual({ width: DEFAULT_RANDOM_ZONE_SIZE_METERS, height: DEFAULT_RANDOM_ZONE_SIZE_METERS });
            expect(randomZoneRequirement()).toEqual('highway');
        });

        it('gives the size and the requirement set', function () {
            iD.prefs(RANDOM_ZONE_WIDTH_PREF, '300');
            iD.prefs(RANDOM_ZONE_HEIGHT_PREF, '200');
            iD.prefs(RANDOM_ZONE_REQUIREMENT_PREF, 'street');

            expect(randomZoneSizeMeters()).toEqual({ width: 300, height: 200 });
            expect(randomZoneRequirement()).toEqual('street');
        });

        it('gives no requirement when set', function () {
            iD.prefs(RANDOM_ZONE_REQUIREMENT_PREF, 'none');

            expect(randomZoneRequirement()).toEqual('none');
        });

        it('falls back to the default requirement for an unknown value', function () {
            iD.prefs(RANDOM_ZONE_REQUIREMENT_PREF, 'true');

            expect(randomZoneRequirement()).toEqual('highway');
        });

        test.each(['0', '-5', 'abc'])('falls back to the default size for %s', function (stored) {
            iD.prefs(RANDOM_ZONE_WIDTH_PREF, stored);

            expect(randomZoneSizeMeters().width).toEqual(DEFAULT_RANDOM_ZONE_SIZE_METERS);
        });
    });

    describe('randomPointInRegion', function () {
        it('draws again the points that are not in the region', function () {
            // The first draw falls in the hole, the second in the region
            const draws = [0.5, 0.5, 0.2, 0.2];
            const point = randomPointInRegion(REGION, () => draws.shift()!)!;

            expect(point[0]).toBeCloseTo(0.02, 6);
            expect(point[1]).toBeCloseTo(0.02, 3);
        });

        it('gives undefined when no draw is in the region', function () {
            expect(randomPointInRegion(REGION, () => 0.5)).toBeUndefined();
        });
    });

    describe('rectangleAround', function () {
        it('gives a rectangle of the size in metres, centred on the point', function () {
            const ring = rectangleAround([0, 0], 2 * 111_319.49, 2 * 110_574.27);

            ring.forEach(([lon, lat], index) => {
                expect(Math.abs(lon)).toBeCloseTo(1, 2);
                expect(Math.abs(lat)).toBeCloseTo(1, 2);
                expect(Math.sign(lon)).toEqual(index === 0 || index === 3 ? -1 : 1);
            });
        });
    });

    describe('zoneHoldsFeatures', function () {
        function node(id: EntityId, loc: Vec2, tags = {}) {
            return new iD.osmNode({ id, loc, tags });
        }
        /** A way from inside the zone to its east, with these tags */
        function wayInZone(tags: Record<string, string>) {
            return [node('n1', [0.025, 0.025]), node('n2', [0.05, 0.025]), new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2'], tags })];
        }
        function buildingInZone() {
            return [node('n1', [0.025, 0.025]), node('n2', [0.026, 0.025]), node('n3', [0.026, 0.026]),
                new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n1'], tags: { building: 'yes' } })];
        }

        test.each([
            { description: 'a residential street, for a street', entities: () => wayInZone({ highway: 'residential' }), requirement: 'street' as const, expected: true },
            { description: 'a trunk, for a street', entities: () => wayInZone({ highway: 'trunk' }), requirement: 'street' as const, expected: true },
            { description: 'a motorway, for a street', entities: () => wayInZone({ highway: 'motorway' }), requirement: 'street' as const, expected: false },
            { description: 'a motorway link, for a street', entities: () => wayInZone({ highway: 'motorway_link' }), requirement: 'street' as const, expected: false },
            { description: 'a service road, for a street', entities: () => wayInZone({ highway: 'service' }), requirement: 'street' as const, expected: false },
            { description: 'a track, for a street', entities: () => wayInZone({ highway: 'track' }), requirement: 'street' as const, expected: false },
            { description: 'a footway, for a street', entities: () => wayInZone({ highway: 'footway' }), requirement: 'street' as const, expected: false },
            { description: 'a cycleway, for a cycleway', entities: () => wayInZone({ highway: 'cycleway' }), requirement: 'cycleway' as const, expected: true },
            { description: 'a residential street, for a cycleway', entities: () => wayInZone({ highway: 'residential' }), requirement: 'cycleway' as const, expected: false },
            { description: 'a sidewalk, for a footway', entities: () => wayInZone({ highway: 'footway', footway: 'sidewalk' }), requirement: 'footway' as const, expected: true },
            { description: 'steps, for a footway', entities: () => wayInZone({ highway: 'steps' }), requirement: 'footway' as const, expected: true },
            { description: 'a cycleway, for a footway', entities: () => wayInZone({ highway: 'cycleway' }), requirement: 'footway' as const, expected: false },
            {
                description: 'a highway crossing the zone without a node in it, for a highway',
                entities: () => [node('n1', [0.01, 0.025]), node('n2', [0.05, 0.025]), new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'track' } })],
                requirement: 'highway' as const,
                expected: true
            },
            { description: 'a building, for a highway', entities: buildingInZone, requirement: 'highway' as const, expected: false },
            { description: 'a railway, for a railway', entities: () => wayInZone({ railway: 'rail' }), requirement: 'railway' as const, expected: true },
            { description: 'an abandoned railway, for a railway', entities: () => wayInZone({ railway: 'abandoned' }), requirement: 'railway' as const, expected: false },
            { description: 'a building, for any feature', entities: buildingInZone, requirement: 'any' as const, expected: true },
            { description: 'a tree, for any feature', entities: () => [node('n1', [0.025, 0.025], { natural: 'tree' })], requirement: 'any' as const, expected: true },
            { description: 'a tree, for a highway', entities: () => [node('n1', [0.025, 0.025], { natural: 'tree' })], requirement: 'highway' as const, expected: false },
            {
                description: 'a lake holding the whole zone, for any feature',
                entities: () => [node('n1', [0, 0]), node('n2', [0.1, 0]), node('n3', [0.1, 0.1]), node('n4', [0, 0.1]),
                    new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2', 'n3', 'n4', 'n1'], tags: { natural: 'water' } })],
                requirement: 'any' as const,
                expected: false
            },
            { description: 'nothing, for any feature', entities: () => [], requirement: 'any' as const, expected: false }
        ])('is $expected for $description', function ({ entities, requirement, expected }) {
            expect(zoneHoldsFeatures(ZONE, entities(), requirement)).toEqual(expected);
        });
    });
});
