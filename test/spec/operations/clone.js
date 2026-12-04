describe('iD.operationCloneName', function () {
    const RUE = { name: 'Rue Saint-Denis', 'name:fr': 'Rue Saint-Denis' };

    //  A sidewalk drawn after a crossing: `drawn` goes from b to c, `before` ends at b and
    //  `after` starts at c; `across` crosses `drawn` at m, a node that is not one of its ends.
    //
    //    a ---- b ---- m ---- c ---- d
    //                  |
    //                  n
    //
    function contextWith({ beforeTags = {}, afterTags = {}, drawnTags = {}, acrossTags = {} }) {
        let graph = new iD.coreGraph([
            ...['a', 'b', 'c', 'd', 'm', 'n'].map((id) => new iD.osmNode({ id, loc: [0, 0] })),
            new iD.osmWay({ id: 'before', nodes: ['a', 'b'], tags: { highway: 'footway', ...beforeTags } }),
            new iD.osmWay({ id: 'drawn', nodes: ['b', 'm', 'c'], tags: { highway: 'footway', ...drawnTags } }),
            new iD.osmWay({ id: 'after', nodes: ['c', 'd'], tags: { highway: 'footway', ...afterTags } }),
            new iD.osmWay({ id: 'across', nodes: ['m', 'n'], tags: { highway: 'footway', ...acrossTags } })
        ]);
        return {
            graph: () => graph,
            hasEntity: (id) => graph.hasEntity(id),
            perform: (action) => { graph = action(graph); },
            validator: () => ({ validate: () => {} })
        };
    }

    describe('with one way selected', function () {
        it.each([
            { description: 'a named way at one end', beforeTags: RUE, expected: true },
            { description: 'ways with the same names at both ends', beforeTags: RUE, afterTags: RUE, expected: true },
            { description: 'a named way at one end and an unnamed one at the other', beforeTags: RUE, afterTags: { footway: 'crossing' }, expected: true },
            { description: 'ways with other names at each end', beforeTags: RUE, afterTags: { name: 'Rue Saint-Hubert' }, expected: false },
            { description: 'ways at both ends, one without the language variant', beforeTags: RUE, afterTags: { name: 'Rue Saint-Denis' }, expected: false },
            { description: 'a named way crossing it, not at its ends', acrossTags: RUE, expected: false },
            { description: 'no named way attached', expected: false }
        ])('available for $description: $expected', function ({ beforeTags, afterTags, acrossTags, expected }) {
            const operation = iD.operationCloneName(contextWith({ beforeTags, afterTags, acrossTags }), ['drawn']);
            expect(operation.available()).toBe(expected);
        });

        it('copies the names of the attached way and keeps the other tags', function () {
            const context = contextWith({ beforeTags: { ...RUE, surface: 'concrete' }, drawnTags: { name: 'Old', width: '2' } });

            iD.operationCloneName(context, ['drawn'])();

            expect(context.graph().entity('drawn').tags).toEqual({ highway: 'footway', ...RUE, width: '2' });
        });

        it('is not available for a node', function () {
            expect(iD.operationCloneName(contextWith({ beforeTags: RUE }), ['b']).available()).toBe(false);
        });
    });

    it('copies from the first selected way when several are selected, whatever is attached', function () {
        const context = contextWith({ beforeTags: RUE, acrossTags: { name: 'Rue Saint-Hubert' } });

        iD.operationCloneName(context, ['across', 'drawn'])();

        expect(context.graph().entity('drawn').tags).toEqual({ highway: 'footway', name: 'Rue Saint-Hubert' });
    });

    it('is not available for one way through the other clone operations', function () {
        expect(iD.operationCloneSurface(contextWith({ beforeTags: { surface: 'asphalt' } }), ['drawn']).available()).toBe(false);
    });
});
