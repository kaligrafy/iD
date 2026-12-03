describe('iD.operationDisconnectRoads', function () {
    let _savedAreaKeys;

    beforeEach(function () {
        _savedAreaKeys = iD.osmAreaKeys;
        iD.osmSetAreaKeys({ building: {}, 'building:part': {}, landuse: {}, natural: {} });
    });

    afterEach(function () {
        iD.osmSetAreaKeys(_savedAreaKeys);
    });

    //  `glued` shares b - c with the road `road`; `apart` touches no road.
    //  `multipolygon` has the same outline as `glued`, as two member ways.
    //
    //    a ---- b ---- e      g ---- h
    //    |      |             |      |
    //    d ---- c ---- f      j ---- i
    //
    function contextWith(gluedTags, relationTags) {
        const graph = new iD.coreGraph([
            ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'].map((id) => new iD.osmNode({ id, loc: [0, 0] })),
            new iD.osmWay({ id: 'glued', nodes: ['b', 'c', 'd', 'a', 'b'], tags: gluedTags }),
            new iD.osmWay({ id: 'road', nodes: ['e', 'b', 'c', 'f'], tags: { highway: 'residential' } }),
            new iD.osmWay({ id: 'apart', nodes: ['g', 'h', 'i', 'j', 'g'], tags: { landuse: 'grass' } }),
            new iD.osmWay({ id: 'outer1', nodes: ['b', 'c', 'd'] }),
            new iD.osmWay({ id: 'outer2', nodes: ['d', 'a', 'b'] }),
            new iD.osmRelation({
                id: 'multipolygon',
                tags: { type: 'multipolygon', ...relationTags },
                members: [
                    { id: 'outer1', type: 'way', role: 'outer' },
                    { id: 'outer2', type: 'way', role: 'outer' },
                    { id: 'notDownloaded', type: 'way', role: 'inner' }
                ]
            })
        ]);
        return { graph: () => graph, connection: () => undefined, inIntro: () => false };
    }

    /** OSM service whose data is loaded where `isLoaded` says, and whose tile requests are recorded */
    function dataService(isLoaded) {
        const service = {
            listeners: {},
            requested: [],
            tileZoom: () => 16,
            isDataLoaded: (loc) => isLoaded(loc),
            loadTile: (tile, callback) => service.requested.push({ tile, callback }),
            on: (type, listener) => { service.listeners[type] = listener; }
        };
        return service;
    }

    const cases = [
        { description: 'a landuse area glued to a road', gluedTags: { landuse: 'grass' }, selectedIDs: ['glued'], expected: true },
        { description: 'a natural area glued to a road', gluedTags: { natural: 'wood' }, selectedIDs: ['glued'], expected: true },
        { description: 'a glued area and an area touching no road', gluedTags: { landuse: 'grass' }, selectedIDs: ['glued', 'apart'], expected: true },
        { description: 'an area touching no road', gluedTags: { landuse: 'grass' }, selectedIDs: ['apart'], expected: false },
        { description: 'a landuse multipolygon glued to a road', relationTags: { landuse: 'commercial' }, selectedIDs: ['multipolygon'], expected: true },
        { description: 'a building multipolygon', relationTags: { building: 'yes' }, selectedIDs: ['multipolygon'], expected: false },
        { description: 'a member way of a multipolygon', relationTags: { landuse: 'commercial' }, selectedIDs: ['outer1'], expected: false },
        { description: 'a building', gluedTags: { building: 'yes' }, selectedIDs: ['glued'], expected: false },
        { description: 'a building part', gluedTags: { 'building:part': 'yes' }, selectedIDs: ['glued'], expected: false },
        { description: 'a road area', gluedTags: { highway: 'pedestrian', area: 'yes' }, selectedIDs: ['glued'], expected: false },
        { description: 'a railway area', gluedTags: { railway: 'platform', area: 'yes' }, selectedIDs: ['glued'], expected: false },
        { description: 'a closed line that is not an area', gluedTags: { barrier: 'fence' }, selectedIDs: ['glued'], expected: false },
        { description: 'a glued area and one of its nodes', gluedTags: { landuse: 'grass' }, selectedIDs: ['glued', 'b'], expected: false },
        { description: 'the road', gluedTags: { landuse: 'grass' }, selectedIDs: ['road'], expected: false },
        { description: 'an unknown id', gluedTags: { landuse: 'grass' }, selectedIDs: ['unknown'], expected: false },
        { description: 'nothing', gluedTags: { landuse: 'grass' }, selectedIDs: [], expected: false }
    ];

    it.each(cases)('available for $description: $expected', function ({ gluedTags, relationTags, selectedIDs, expected }) {
        const operation = iD.operationDisconnectRoads(contextWith(gluedTags, relationTags), selectedIDs);
        expect(operation.available()).toBe(expected);
    });

    describe('with data not downloaded around the area', function () {
        //  `field` touches no loaded road; `road` is in a tile still to download.
        //  `river` spans more than 64 data tiles.
        const FIELD = [[0, 0], [0.002, 0], [0.002, 0.002], [0, 0.002]];
        const RIVER = [[0, 0], [0.1, 0], [0.1, 0.1], [0, 0.1]];

        function contextWithField(service) {
            const corners = (prefix, locs) => locs.map((loc, index) => new iD.osmNode({ id: prefix + index, loc }));
            const field = new iD.osmWay({ id: 'field', nodes: ['f0', 'f1', 'f2', 'f3', 'f0'], tags: { landuse: 'farmland' } });
            const river = new iD.osmWay({ id: 'river', nodes: ['r0', 'r1', 'r2', 'r3', 'r0'], tags: { natural: 'water' } });
            let graph = new iD.coreGraph([...corners('f', FIELD), ...corners('r', RIVER), field, river]);
            const flash = Object.assign(() => {}, { iconName: () => flash, iconClass: () => flash, label: () => flash });
            return {
                graph: () => graph,
                connection: () => service,
                inIntro: () => false,
                hasHiddenConnections: () => false,
                history: () => ({ merge: (entities) => { graph = graph.replace(entities[0]); } }),
                perform: (action) => { graph = action(graph); },
                validator: () => ({ validate: () => {} }),
                ui: () => ({ flash })
            };
        }

        it('is available for an area touching no loaded road', function () {
            const operation = iD.operationDisconnectRoads(contextWithField(dataService(() => false)), ['field']);

            expect(operation.available()).toBe(true);
            expect(operation.disabled()).toBe(false);
        });

        it('is not available for an area touching no road, with the data around it loaded', function () {
            const operation = iD.operationDisconnectRoads(contextWithField(dataService(() => true)), ['field']);

            expect(operation.available()).toBe(false);
        });

        it('is disabled for an area spanning more than 64 data tiles', function () {
            const operation = iD.operationDisconnectRoads(contextWithField(dataService(() => false)), ['river']);

            expect(operation.disabled()).toBe('too_large');
        });

        it('downloads the missing data tiles, then disconnects from the roads they hold', function () {
            let loaded = false;
            const service = dataService(() => loaded);
            const context = contextWithField(service);
            const operation = iD.operationDisconnectRoads(context, ['field']);

            operation();
            expect(service.requested.length).toBe(1);
            expect(context.graph().hasEntity('road')).toBeUndefined();

            // The tile holds a road along the south edge of the field
            service.requested[0].callback(null, { data: [new iD.osmWay({ id: 'road', nodes: ['f0', 'f1'], tags: { highway: 'residential' } })] });
            loaded = true;
            service.listeners['loaded.disconnect-roads']();

            const graph = context.graph();
            expect(graph.entity('road').nodes).toEqual(['f0', 'f1']);
            expect(graph.entity('field').nodes.filter((id) => id === 'f0' || id === 'f1')).toEqual([]);
            expect(service.listeners['loaded.disconnect-roads']).toBeNull();
        });

        it('changes nothing when the downloaded tiles hold no road glued to the area', function () {
            let loaded = false;
            const service = dataService(() => loaded);
            const context = contextWithField(service);
            context.perform = vi.fn();
            const operation = iD.operationDisconnectRoads(context, ['field']);

            operation();
            service.requested[0].callback(null, { data: [new iD.osmNode({ id: 'tree', loc: [0.001, 0.001], tags: { natural: 'tree' } })] });
            loaded = true;
            service.listeners['loaded.disconnect-roads']();

            expect(context.graph().hasEntity('tree')).toBeDefined();
            expect(context.perform).not.toHaveBeenCalled();
        });

        it('is disabled for a multipolygon with member ways not downloaded, and downloads them', function () {
            const context = { ...contextWith({}, { landuse: 'commercial' }), connection: () => dataService(() => true), loadEntity: vi.fn() };
            const operation = iD.operationDisconnectRoads(context, ['multipolygon']);

            expect(operation.disabled()).toBe('not_downloaded');
            expect(context.loadEntity).toHaveBeenCalledWith('multipolygon', expect.any(Function));
        });

        it('requests again the tiles still missing once no request is left', function () {
            const service = dataService(() => false);
            const operation = iD.operationDisconnectRoads(contextWithField(service), ['field']);

            operation();
            service.listeners['loaded.disconnect-roads']();

            expect(service.requested.length).toBe(2);
        });
    });

    it('relates to the nodes shared with the road', function () {
        const operation = iD.operationDisconnectRoads(contextWith({ landuse: 'grass' }), ['glued']);
        expect(operation.relatedEntityIds()).toEqual(['b', 'c']);
    });

    it('relates to the nodes of the member ways of a multipolygon shared with the road', function () {
        const operation = iD.operationDisconnectRoads(contextWith({}, { landuse: 'commercial' }), ['multipolygon']);
        expect(operation.relatedEntityIds()).toEqual(['b', 'c']);
    });
});
