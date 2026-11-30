import {
    COMPLETENESS_TASKS,
    COMPLETENESS_ZONES_PREF,
    SELECTED_COMPLETENESS_ZONE_PREF,
    addCompletenessZone,
    completeCompletenessTask,
    completenessTaskEntities,
    completenessZoneAreaSquareKm,
    completenessZoneBbox,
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
            expect(completenessTaskEntities(zone, 'sidewalks', entities(g), g).map((entity) => entity.id)).toEqual(['n5', 'w1']);
        });

        // Tasks holding one way with these tags, drawn inside the zone
        [
            { description: 'a road', tags: { highway: 'residential' }, tasks: ['align_roads', 'lanes_transitions'] },
            { description: 'a road with a cycle lane', tags: { highway: 'tertiary', 'cycleway:right': 'lane' }, tasks: ['align_roads', 'lanes_transitions', 'cycleways'] },
            { description: 'a cycleway', tags: { highway: 'cycleway' }, tasks: ['cycleways'] },
            { description: 'a track', tags: { highway: 'track' }, tasks: ['tracks'] },
            { description: 'a sidewalk', tags: { highway: 'footway', footway: 'sidewalk' }, tasks: ['sidewalks'] },
            { description: 'a pedestrian crossing', tags: { highway: 'footway', footway: 'crossing' }, tasks: ['sidewalks'] },
            { description: 'a bicycle crossing', tags: { highway: 'cycleway', cycleway: 'crossing' }, tasks: ['cycleways'] },
            { description: 'a shared crossing', tags: { highway: 'path', path: 'crossing' }, tasks: ['sidewalks', 'cycleways'] },
            { description: 'a path', tags: { highway: 'path' }, tasks: ['footways', 'footways_commercial', 'footways_residential_4_plus', 'footways_residential_3_or_less'] },
            { description: 'a footway', tags: { highway: 'footway' }, tasks: ['footways', 'footways_commercial', 'footways_residential_4_plus', 'footways_residential_3_or_less'] },
            { description: 'steps', tags: { highway: 'steps' }, tasks: ['footways', 'footways_commercial', 'footways_residential_4_plus', 'footways_residential_3_or_less'] },
            { description: 'a path tagged as a sidewalk', tags: { highway: 'path', path: 'sidewalk' }, tasks: ['sidewalks'] },
            { description: 'a driveway', tags: { highway: 'service', service: 'driveway' }, tasks: ['driveways_commercial', 'driveways_residential_4_plus', 'driveways_residential_3_or_less'] },
            { description: 'a parking aisle', tags: { highway: 'service', service: 'parking_aisle' }, tasks: ['driveways_commercial', 'driveways_residential_4_plus', 'driveways_residential_3_or_less'] },
            { description: 'a service road', tags: { highway: 'service' }, tasks: ['align_roads', 'lanes_transitions'] },
            { description: 'a commercial building', tags: { building: 'retail' }, tasks: ['buildings_non_residential'] },
            { description: 'an apartment building', tags: { building: 'apartments' }, tasks: ['buildings_residential_4_plus'] },
            { description: 'a house', tags: { building: 'house' }, tasks: ['buildings_residential_3_or_less'] },
            { description: 'a residential building of 6 flats', tags: { building: 'residential', 'building:flats': '6' }, tasks: ['buildings_residential_4_plus'] },
            { description: 'a triplex', tags: { building: 'residential', 'building:flats': '3' }, tasks: ['buildings_residential_3_or_less'] },
            { description: 'a residential building of unknown size', tags: { building: 'residential' }, tasks: ['buildings_residential_4_plus', 'buildings_residential_3_or_less'] },
            { description: 'a building=no', tags: { building: 'no' }, tasks: [] }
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
            { description: 'a stop', tags: { highway: 'stop' }, tasks: ['lanes_transitions'] },
            { description: 'a give way', tags: { highway: 'give_way' }, tasks: ['lanes_transitions'] },
            { description: 'traffic signals', tags: { highway: 'traffic_signals' }, tasks: ['lanes_transitions'] },
            { description: 'a crossing node', tags: { highway: 'crossing', crossing: 'unmarked' }, tasks: ['sidewalks', 'cycleways'] },
            { description: 'a bus stop', tags: { highway: 'bus_stop' }, tasks: [] }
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

            expect(complete('sidewalks')).toEqual('ok');
            expect(getCompletenessZones()[0].tasks).toEqual({
                sidewalks: {
                    completed_at: NOW.toISOString(),
                    imagery: IMAGERY,
                    entities: [{ id: 'n5', version: 3, changeset: '100' }, { id: 'w1', version: 2, changeset: '101' }]
                }
            });
        });

        it('refuses while part of the zone is not loaded', function () {
            addCompletenessZone(RING, NOW);

            expect(complete('sidewalks', { isLoaded: ([lon]) => lon < 0.01 })).toEqual('not_loaded');
            expect(getCompletenessZones()[0].tasks).toEqual({});
        });

        it('refuses while a feature of the task in the zone has unsaved changes', function () {
            addCompletenessZone(RING, NOW);
            const g = graph();

            expect(complete('sidewalks', { changed: [{ entity: g.entity('w1'), graph: g }] })).toEqual('unsaved');
        });

        it('ignores unsaved changes of other tasks or outside the zone', function () {
            addCompletenessZone(RING, NOW);
            const g = graph();
            const changed = [{ entity: g.entity('w3'), graph: g }, { entity: g.entity('w2'), graph: g }];

            expect(complete('sidewalks', { changed })).toEqual('ok');
        });

        it('refuses a feature never uploaded', function () {
            addCompletenessZone(RING, NOW);
            const g = graph().replace(new iD.osmWay({ id: 'w-1', nodes: ['n1', 'n2'], tags: { footway: 'sidewalk' } }));

            expect(complete('sidewalks', { candidates: entities(g, [...IDS, 'w-1']), graph: g })).toEqual('unsaved');
        });
    });

    describe('reopenCompletenessTask', function () {
        it('withdraws the certification of the task only', function () {
            addCompletenessZone(RING, NOW);
            complete('sidewalks');
            complete('align_roads');
            reopenCompletenessTask(getCompletenessZones()[0].id, 'sidewalks');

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
    });
});
