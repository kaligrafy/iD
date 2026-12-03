import {
    COMPLETENESS_TASKS,
    COMPLETENESS_ZONES_PREF,
    SELECTED_COMPLETENESS_ZONE_PREF,
    addCompletenessZone,
    completeCompletenessTask,
    completenessTaskEntities,
    completenessZoneAreaSquareKm,
    completenessZoneBbox,
    addCompletenessTaskTime,
    completenessZonesGeoJSON,
    getCompletenessZones,
    getSelectedCompletenessZone,
    removeCompletenessZone,
    reopenCompletenessTask
} from '../../../modules/core/completeness_zones';

describe('completeness zones', function () {
    // A 0.01° square around the origin of the test data
    const RING = [[0, 0], [0.01, 0], [0.01, 0.01], [0, 0.01]];
    const NOW = new Date('2026-11-30T12:00:00Z');
    const IMAGERY = { id: 'GeodesieQuebec', name: 'Géodésie Québec', offset_meters: [0.3, -0.1] };

    afterEach(function () {
        iD.prefs(COMPLETENESS_ZONES_PREF, null);
        iD.prefs(SELECTED_COMPLETENESS_ZONE_PREF, null);
    });

    // A sidewalk inside the zone, a sidewalk outside, a crossing node inside and a road crossing the edge
    function graph() {
        const node = (id, loc, tags) => new iD.osmNode({ id, loc, tags, version: 3, changeset: '100' });
        return new iD.coreGraph([
            node('n1', [0.002, 0.002]), node('n2', [0.004, 0.002]),
            node('n3', [0.02, 0.02]), node('n4', [0.03, 0.02]),
            node('n5', [0.005, 0.005], { highway: 'crossing' }),
            node('n6', [0.005, 0.008]), node('n7', [0.02, 0.008]),
            new iD.osmWay({ id: 'w1', nodes: ['n1', 'n2'], tags: { highway: 'footway', footway: 'sidewalk' }, version: 2, changeset: '101' }),
            new iD.osmWay({ id: 'w2', nodes: ['n3', 'n4'], tags: { highway: 'footway', footway: 'sidewalk' }, version: 1, changeset: '102' }),
            new iD.osmWay({ id: 'w3', nodes: ['n6', 'n7'], tags: { highway: 'residential' }, version: 5, changeset: '103' })
        ]);
    }

    // Tasks that hold the same features, in display order
    const ROAD_TASKS = ['align_roads', 'highway_attributes', 'maxspeeds', 'street_parking'];
    const ENTRANCE_TASKS = ['entrances_non_residential', 'entrances_residential_4_plus', 'entrances_residential_3_or_less'];
    const ACCESS_ROAD_TASKS = ['access_roads_non_residential', 'access_roads_residential_4_plus', 'access_roads_residential_3_or_less'];
    const ACCESS_FOOTWAY_TASKS = ['access_footways_non_residential', 'access_footways_residential_4_plus', 'access_footways_residential_3_or_less'];

    const IDS = ['n1', 'n2', 'n3', 'n4', 'n5', 'n6', 'n7', 'w1', 'w2', 'w3'];

    // Entities of a graph built from a list are in its base: list them by id
    function entities(g, ids = IDS) {
        return ids.map((id) => g.entity(id));
    }

    function complete(task, overrides = {}) {
        const g = graph();
        return completeCompletenessTask({
            zoneId: getCompletenessZones()[0].id,
            task,
            candidates: entities(g),
            graph: g,
            changed: [],
            isLoaded: () => true,
            imagery: IMAGERY,
            now: NOW,
            ...overrides
        });
    }

    describe('addCompletenessZone', function () {
        it('stores the zone with its date and selects it', function () {
            const zone = addCompletenessZone(RING, NOW);

            expect(getCompletenessZones()).toEqual([{ id: zone.id, created_at: NOW.toISOString(), ring: RING, tasks: {} }]);
            expect(getSelectedCompletenessZone()).toEqual(zone);
        });

        it('refuses a ring of fewer than 3 vertices', function () {
            expect(() => addCompletenessZone(RING.slice(0, 2), NOW)).toThrow();
            expect(getCompletenessZones()).toEqual([]);
        });
    });

    describe('getCompletenessZones', function () {
        [
            { description: 'no preference', stored: null },
            { description: 'invalid JSON', stored: '{' },
            { description: 'not an array', stored: '{}' },
            { description: 'an entry without ring', stored: '[{"id": "z", "tasks": {}}]' }
        ].forEach(({ description, stored }) => {
            it(`gives no zone for ${description}`, function () {
                iD.prefs(COMPLETENESS_ZONES_PREF, stored);
                expect(getCompletenessZones()).toEqual([]);
            });
        });
    });

    describe('removeCompletenessZone', function () {
        it('deletes the zone and clears the selection', function () {
            const zone = addCompletenessZone(RING, NOW);
            removeCompletenessZone(zone.id);

            expect(getCompletenessZones()).toEqual([]);
            expect(getSelectedCompletenessZone()).toBeUndefined();
        });
    });

    describe('completenessTaskEntities', function () {
        it('gives the features of the task with a node in the zone', function () {
            const zone = addCompletenessZone(RING, NOW);
            const g = graph();
            expect(completenessTaskEntities(zone, 'align_roads', entities(g), g).map((entity) => entity.id)).toEqual(['w3']);
            expect(completenessTaskEntities(zone, 'sidewalks_crossings_bus_stops', entities(g), g).map((entity) => entity.id)).toEqual(['n5', 'w1']);
        });

        // Tasks holding one way with these tags, drawn inside the zone
        [
            { description: 'a road', tags: { highway: 'residential' }, tasks: ROAD_TASKS },
            { description: 'a road with a cycle lane', tags: { highway: 'tertiary', 'cycleway:right': 'lane' }, tasks: ['cycleways', ...ROAD_TASKS] },
            { description: 'a service road', tags: { highway: 'service' }, tasks: ROAD_TASKS },
            { description: 'a cycleway', tags: { highway: 'cycleway' }, tasks: ['cycleways'] },
            { description: 'a track', tags: { highway: 'track' }, tasks: ['tracks'] },
            { description: 'a sidewalk', tags: { highway: 'footway', footway: 'sidewalk' }, tasks: ['sidewalks_crossings_bus_stops'] },
            { description: 'a path tagged as a sidewalk', tags: { highway: 'path', path: 'sidewalk' }, tasks: ['sidewalks_crossings_bus_stops'] },
            { description: 'a pedestrian crossing', tags: { highway: 'footway', footway: 'crossing' }, tasks: ['sidewalks_crossings_bus_stops'] },
            { description: 'a bicycle crossing', tags: { highway: 'cycleway', cycleway: 'crossing' }, tasks: ['cycleways'] },
            { description: 'a shared crossing', tags: { highway: 'path', path: 'crossing' }, tasks: ['sidewalks_crossings_bus_stops', 'cycleways'] },
            { description: 'a path', tags: { highway: 'path' }, tasks: ACCESS_FOOTWAY_TASKS },
            { description: 'a footway', tags: { highway: 'footway' }, tasks: ACCESS_FOOTWAY_TASKS },
            { description: 'steps', tags: { highway: 'steps' }, tasks: ACCESS_FOOTWAY_TASKS },
            { description: 'a driveway', tags: { highway: 'service', service: 'driveway' }, tasks: ACCESS_ROAD_TASKS },
            { description: 'a parking aisle', tags: { highway: 'service', service: 'parking_aisle' }, tasks: ACCESS_ROAD_TASKS },
            { description: 'a building', tags: { building: 'retail' }, tasks: ['buildings_areas', 'building_attributes'] },
            { description: 'a building=no', tags: { building: 'no' }, tasks: [] },
            { description: 'a building part', tags: { 'building:part': 'yes' }, tasks: ['building_parts'] },
            { description: 'a pitch', tags: { leisure: 'pitch' }, tasks: ['buildings_areas'] },
            { description: 'a supermarket area', tags: { shop: 'supermarket' }, tasks: ['pois'] },
            { description: 'a surface parking lot', tags: { amenity: 'parking', parking: 'surface' }, tasks: ['parking_areas', 'parking_capacities'] },
            { description: 'a parking lot without parking type', tags: { amenity: 'parking' }, tasks: ['parking_areas', 'parking_capacities'] },
            { description: 'a multi-storey parking', tags: { amenity: 'parking', parking: 'multi-storey' }, tasks: [] },
            { description: 'a residential landuse', tags: { landuse: 'residential' }, tasks: ['landuse'] },
            { description: 'a wood', tags: { natural: 'wood' }, tasks: ['natural'] },
            { description: 'a tree row', tags: { natural: 'tree_row' }, tasks: ['trees'] },
            { description: 'a fence', tags: { barrier: 'fence' }, tasks: ['fences'] },
            { description: 'a railway', tags: { railway: 'rail' }, tasks: ['align_railways'] },
            { description: 'an abandoned railway', tags: { railway: 'abandoned' }, tasks: [] }
        ].forEach(({ description, tags, tasks }) => {
            it(`puts ${description} in ${tasks.length ? tasks.join(', ') : 'no task'}`, function () {
                const zone = addCompletenessZone(RING, NOW);
                const g = graph().replace(new iD.osmWay({ id: 'w9', nodes: ['n1', 'n2', 'n1'], tags }));
                const holding = COMPLETENESS_TASKS.filter((task) => completenessTaskEntities(zone, task, [g.entity('w9')], g).length);
                expect(holding).toEqual(tasks);
            });
        });
    });

    describe('completenessTaskEntities for nodes', function () {
        // Tasks holding one node with these tags, inside the zone
        [
            { description: 'a stop', tags: { highway: 'stop' }, tasks: ['stop_signs_traffic_signals'] },
            { description: 'a give way', tags: { highway: 'give_way' }, tasks: ['stop_signs_traffic_signals'] },
            { description: 'traffic signals', tags: { highway: 'traffic_signals' }, tasks: ['stop_signs_traffic_signals'] },
            { description: 'a crossing node', tags: { highway: 'crossing', crossing: 'unmarked' }, tasks: ['sidewalks_crossings_bus_stops', 'cycleways'] },
            { description: 'a bus stop', tags: { highway: 'bus_stop' }, tasks: ['sidewalks_crossings_bus_stops'] },
            { description: 'a bus platform', tags: { public_transport: 'platform', bus: 'yes' }, tasks: ['sidewalks_crossings_bus_stops'] },
            { description: 'an entrance', tags: { entrance: 'main' }, tasks: ENTRANCE_TASKS },
            { description: 'a shop', tags: { shop: 'bakery' }, tasks: ['pois'] },
            { description: 'a cafe', tags: { amenity: 'cafe' }, tasks: ['pois'] },
            { description: 'a bench', tags: { amenity: 'bench' }, tasks: ['benches_picnic_tables'] },
            { description: 'a picnic table', tags: { leisure: 'picnic_table' }, tasks: ['benches_picnic_tables'] },
            { description: 'a post box', tags: { amenity: 'post_box' }, tasks: ['post_boxes'] },
            { description: 'a tree', tags: { natural: 'tree' }, tasks: ['trees'] },
            { description: 'a street lamp', tags: { highway: 'street_lamp' }, tasks: ['streetlights'] },
            { description: 'a peak', tags: { natural: 'peak' }, tasks: [] }
        ].forEach(({ description, tags, tasks }) => {
            it(`puts ${description} in ${tasks.length ? tasks.join(', ') : 'no task'}`, function () {
                const zone = addCompletenessZone(RING, NOW);
                const g = graph().replace(new iD.osmNode({ id: 'n9', loc: [0.005, 0.005], tags }));
                const holding = COMPLETENESS_TASKS.filter((task) => completenessTaskEntities(zone, task, [g.entity('n9')], g).length);
                expect(holding).toEqual(tasks);
            });
        });
    });

    describe('completeCompletenessTask', function () {
        it('certifies the task with the imagery and the version and changeset of its features', function () {
            addCompletenessZone(RING, NOW);

            expect(complete('sidewalks_crossings_bus_stops')).toEqual('ok');
            expect(getCompletenessZones()[0].tasks).toEqual({
                sidewalks_crossings_bus_stops: {
                    completed_at: NOW.toISOString(),
                    imagery: IMAGERY,
                    entities: [{ id: 'n5', version: 3, changeset: '100' }, { id: 'w1', version: 2, changeset: '101' }]
                }
            });
        });

        it('refuses while part of the zone is not loaded', function () {
            addCompletenessZone(RING, NOW);

            expect(complete('sidewalks_crossings_bus_stops', { isLoaded: ([lon]) => lon < 0.01 })).toEqual('not_loaded');
            expect(getCompletenessZones()[0].tasks).toEqual({});
        });

        it('refuses while a feature of the task in the zone has unsaved changes', function () {
            addCompletenessZone(RING, NOW);
            const g = graph();

            expect(complete('sidewalks_crossings_bus_stops', { changed: [{ entity: g.entity('w1'), graph: g }] })).toEqual('unsaved');
        });

        it('ignores unsaved changes of other tasks or outside the zone', function () {
            addCompletenessZone(RING, NOW);
            const g = graph();
            const changed = [{ entity: g.entity('w3'), graph: g }, { entity: g.entity('w2'), graph: g }];

            expect(complete('sidewalks_crossings_bus_stops', { changed })).toEqual('ok');
        });

        it('refuses a feature never uploaded', function () {
            addCompletenessZone(RING, NOW);
            const g = graph().replace(new iD.osmWay({ id: 'w-1', nodes: ['n1', 'n2'], tags: { footway: 'sidewalk' } }));

            expect(complete('sidewalks_crossings_bus_stops', { candidates: entities(g, [...IDS, 'w-1']), graph: g })).toEqual('unsaved');
        });
    });

    describe('reopenCompletenessTask', function () {
        it('withdraws the certification of the task only', function () {
            addCompletenessZone(RING, NOW);
            complete('sidewalks_crossings_bus_stops');
            complete('align_roads');
            reopenCompletenessTask(getCompletenessZones()[0].id, 'sidewalks_crossings_bus_stops');

            expect(Object.keys(getCompletenessZones()[0].tasks)).toEqual(['align_roads']);
        });
    });

    describe('completenessZoneAreaSquareKm', function () {
        // 0.01° × 0.01° at the equator: (0.01 × π / 180 × 6371.0088 km)², within the sphere approximation
        const EXPECTED_KM2 = 1.2364;

        it('gives the area of a clockwise ring', function () {
            expect(completenessZoneAreaSquareKm(addCompletenessZone([...RING].reverse(), NOW))).toBeCloseTo(EXPECTED_KM2, 3);
        });

        it('gives the same area for a counterclockwise ring', function () {
            expect(completenessZoneAreaSquareKm(addCompletenessZone(RING, NOW))).toBeCloseTo(EXPECTED_KM2, 3);
        });
    });

    describe('completenessZoneBbox', function () {
        it('gives the west, south, east and north of the zone', function () {
            expect(completenessZoneBbox(addCompletenessZone(RING, NOW))).toEqual([0, 0, 0.01, 0.01]);
        });
    });


    describe('completenessZonesGeoJSON', function () {
        it('gives closed polygons with the zone properties', function () {
            const zone = addCompletenessZone(RING, NOW);

            expect(completenessZonesGeoJSON([zone])).toEqual({
                type: 'FeatureCollection',
                features: [{
                    type: 'Feature',
                    id: zone.id,
                    geometry: { type: 'Polygon', coordinates: [[...RING, RING[0]]] },
                    properties: { id: zone.id, created_at: NOW.toISOString(), tasks: {} }
                }]
            });
        });

        it('gives the certification and the time of each task, a timed task without certification included', function () {
            addCompletenessZone(RING, NOW);
            const zoneId = getCompletenessZones()[0].id;
            complete('sidewalks_crossings_bus_stops');
            addCompletenessTaskTime(zoneId, 'sidewalks_crossings_bus_stops', 125);
            addCompletenessTaskTime(zoneId, 'trees', 40);

            expect(completenessZonesGeoJSON(getCompletenessZones()).features[0].properties.tasks).toEqual({
                sidewalks_crossings_bus_stops: {
                    completed_at: NOW.toISOString(),
                    imagery: IMAGERY,
                    entities: [{ id: 'n5', version: 3, changeset: '100' }, { id: 'w1', version: 2, changeset: '101' }],
                    time_seconds: 125
                },
                trees: { time_seconds: 40 }
            });
        });
    });

    describe('addCompletenessTaskTime', function () {
        it('adds up the sessions of a task, apart from the certifications', function () {
            const zone = addCompletenessZone(RING, NOW);
            addCompletenessTaskTime(zone.id, 'trees', 125);
            addCompletenessTaskTime(zone.id, 'trees', 40);
            addCompletenessTaskTime(zone.id, 'fences', 10);

            expect(getCompletenessZones()[0].times).toEqual({ trees: 165, fences: 10 });
            expect(getCompletenessZones()[0].tasks).toEqual({});
        });

        it('keeps the time of a task when its certification is withdrawn', function () {
            addCompletenessZone(RING, NOW);
            const zoneId = getCompletenessZones()[0].id;
            complete('align_roads');
            addCompletenessTaskTime(zoneId, 'align_roads', 60);
            reopenCompletenessTask(zoneId, 'align_roads');

            expect(getCompletenessZones()[0].times).toEqual({ align_roads: 60 });
        });

        test.each([0, -5, 1.5, Number.NaN])('refuses a duration of %s seconds', function (seconds) {
            const zone = addCompletenessZone(RING, NOW);

            expect(() => addCompletenessTaskTime(zone.id, 'trees', seconds)).toThrow();
            expect(getCompletenessZones()[0].times).toBeUndefined();
        });

        it('refuses an unknown zone', function () {
            expect(() => addCompletenessTaskTime('zone-unknown', 'trees', 10)).toThrow();
        });
    });
});
