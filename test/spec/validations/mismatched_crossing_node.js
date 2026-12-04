describe('iD.validations.mismatched_crossing_node', function() {
    const LINES = { crossing: 'uncontrolled', 'crossing:markings': 'lines' };

    //  The crossing way `w1` (a - n - b) crosses the road `w2` at `n`.
    function graphWith(wayTags, nodeTags) {
        return new iD.coreGraph([
            new iD.osmNode({ id: 'a', loc: [0, -1] }),
            new iD.osmNode({ id: 'n', loc: [0, 0], tags: nodeTags }),
            new iD.osmNode({ id: 'b', loc: [0, 1] }),
            new iD.osmNode({ id: 'c', loc: [-1, 0] }),
            new iD.osmNode({ id: 'd', loc: [1, 0] }),
            new iD.osmWay({ id: 'w1', nodes: ['a', 'n', 'b'], tags: { highway: 'footway', footway: 'crossing', ...wayTags } }),
            new iD.osmWay({ id: 'w2', nodes: ['c', 'n', 'd'], tags: { highway: 'residential' } })
        ]);
    }

    function validate(graph, id) {
        return iD.validationMismatchedCrossingNode()(graph.entity(id), graph);
    }

    it.each([
        { description: 'another crossing type', wayTags: LINES, nodeTags: { highway: 'crossing', crossing: 'unmarked' }, expected: 1 },
        { description: 'other markings', wayTags: LINES, nodeTags: { highway: 'crossing', crossing: 'uncontrolled', 'crossing:markings': 'zebra' }, expected: 1 },
        { description: 'no markings on the node', wayTags: LINES, nodeTags: { highway: 'crossing', crossing: 'uncontrolled' }, expected: 1 },
        { description: 'the same tags', wayTags: LINES, nodeTags: { highway: 'crossing', ...LINES, kerb: 'lowered' }, expected: 0 },
        { description: 'markings on the node only', wayTags: { crossing: 'unmarked' }, nodeTags: { highway: 'crossing', crossing: 'unmarked', 'crossing:markings': 'no' }, expected: 0 },
        { description: 'a way without a crossing type', wayTags: {}, nodeTags: { highway: 'crossing', crossing: 'unmarked' }, expected: 0 },
        { description: 'a node that is not a crossing', wayTags: LINES, nodeTags: { highway: 'traffic_signals' }, expected: 0 }
    ])('warns for $description: $expected', function({ wayTags, nodeTags, expected }) {
        const issues = validate(graphWith(wayTags, nodeTags), 'w1');
        expect(issues).toHaveLength(expected);
        if (!expected) return;
        expect(issues[0]).toMatchObject({ type: 'mismatched_crossing_node', severity: 'warning', entityIds: ['w1', 'n'] });
    });

    it('does not warn for a crossing node at the end of the way', function() {
        const graph = graphWith(LINES, {}).replace(new iD.osmNode({ id: 'a', loc: [0, -1], tags: { highway: 'crossing', crossing: 'unmarked' } }));
        expect(validate(graph, 'w1')).toHaveLength(0);
    });

    it('does not warn on the road or on the node', function() {
        const graph = graphWith(LINES, { highway: 'crossing', crossing: 'unmarked' });
        expect(validate(graph, 'w2')).toHaveLength(0);
        expect(validate(graph, 'n')).toHaveLength(0);
    });

    it('copies the crossing tags of the way to the node and keeps its other tags', function() {
        let graph = graphWith(LINES, { highway: 'crossing', crossing: 'unmarked', kerb: 'lowered' });
        const context = {
            hasEntity: (id) => graph.hasEntity(id),
            perform: (action) => { graph = action(graph); }
        };
        const fix = validate(graph, 'w1')[0].dynamicFixes(context)[0];

        fix.onClick(context);

        expect(graph.entity('n').tags).toEqual({ highway: 'crossing', ...LINES, kerb: 'lowered' });
    });
});
