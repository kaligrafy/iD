describe('iD.operationMove', function () {
    // About 2.2 km by 1.1 km at the equator, where a degree of longitude and a
    // degree of latitude cover the same distance.
    const viewExtent = new iD.geoExtent([0, 0], [0.02, 0.01]);
    const east = viewExtent[1][0];
    const north = viewExtent[1][1];

    let graph;

    const fakeContext = {
        graph: () => graph,
        entity: (id) => graph.entity(id),
        map: () => ({ extent: () => viewExtent }),
        inIntro: () => false,
        // without an OSM service, no location counts as not downloaded
        connection: () => undefined,
        hasHiddenConnections: () => false
    };

    describe('disabled', function () {
        it.each([
            {
                description: 'a feature inside the view',
                from: [0.004, 0.004],
                to: [0.006, 0.006],
                expected: false
            },
            {
                description: 'a feature mostly outside the view, up to 200 m east of it',
                from: [east - 0.001, 0.004],
                to: [east + iD.geoMetersToLon(200, 0), 0.006],
                expected: false
            },
            {
                description: 'a feature mostly outside the view, up to 200 m north of it',
                from: [0.004, north - 0.001],
                to: [0.006, north + iD.geoMetersToLat(200)],
                expected: false
            },
            {
                description: 'a feature mostly outside the view, up to 300 m east of it',
                from: [east - 0.001, 0.004],
                to: [east + iD.geoMetersToLon(300, 0), 0.006],
                expected: 'too_large'
            },
            {
                description: 'a feature mostly outside the view, up to 300 m north of it',
                from: [0.004, north - 0.001],
                to: [0.006, north + iD.geoMetersToLat(300)],
                expected: 'too_large'
            },
            {
                description: 'a feature entirely outside the view, up to 200 m east of it',
                from: [east + iD.geoMetersToLon(100, 0), 0.004],
                to: [east + iD.geoMetersToLon(200, 0), 0.006],
                expected: 'too_large'
            },
            {
                description: 'a feature mostly inside the view, up to 300 m east of it',
                from: [0.001, 0.004],
                to: [east + iD.geoMetersToLon(300, 0), 0.006],
                expected: false
            }
        ])('returns $expected for $description', function ({ from, to, expected }) {
            graph = new iD.coreGraph([
                new iD.osmNode({ id: 'n1', loc: from }),
                new iD.osmNode({ id: 'n2', loc: to }),
                new iD.osmWay({ id: 'w', nodes: ['n1', 'n2'] })
            ]);

            expect(iD.operationMove(fakeContext, ['w']).disabled()).toBe(expected);
        });
    });
});
