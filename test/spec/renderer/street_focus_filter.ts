import { select as d3_select } from 'd3-selection';
import { STREET_FOCUS_FILTER_PREF, rendererStreetFocusFilter } from '../../../modules/renderer/street_focus_filter';
import type { EntityId, NodeId, WayId } from '../../../modules/osm';

describe('rendererStreetFocusFilter', function () {
    let context: any;
    let savedAreaKeys: any;

    //  A field (w1, landuse) and a school ground (w2) glued to a road (w3) along their south
    //  edge; a pond (w4), a building (w5), and an address interpolation (w6) from n13 to n14,
    //  n14 also on the building.
    function graph() {
        const node = (id: NodeId, loc: [number, number], tags = {}) => new iD.osmNode({ id, loc, tags, version: 1 });
        const way = (id: WayId, nodes: NodeId[], tags: Record<string, string>) => new iD.osmWay({ id, nodes, tags, version: 1 });
        return new iD.coreGraph([
            node('n1', [0, 0]), node('n2', [1, 0]), node('n3', [1, 1]), node('n4', [0, 1]),
            node('n5', [2, 0]), node('n6', [2, 1]),
            node('n7', [3, 0]), node('n8', [4, 0]), node('n9', [4, 1]),
            node('n10', [5, 0]), node('n11', [6, 0]), node('n12', [6, 1]),
            node('n13', [5, 2], { 'addr:housenumber': '1' }), node('n14', [6, 1], { 'addr:housenumber': '9' }),
            way('w1', ['n1', 'n2', 'n3', 'n4', 'n1'], { landuse: 'farmland' }),
            way('w2', ['n2', 'n5', 'n6', 'n3', 'n2'], { amenity: 'school' }),
            way('w3', ['n1', 'n2', 'n5'], { highway: 'residential' }),
            way('w4', ['n7', 'n8', 'n9', 'n7'], { natural: 'water' }),
            way('w5', ['n10', 'n11', 'n12', 'n14', 'n10'], { building: 'yes' }),
            way('w6', ['n13', 'n14'], { 'addr:interpolation': 'odd' })
        ]);
    }

    function isHidden(id: string) {
        const resolver = graph();
        const entity = resolver.entity(id as EntityId);
        return context.features().isHidden(entity, resolver, entity.geometry(resolver));
    }

    beforeEach(function () {
        savedAreaKeys = iD.osmAreaKeys;
        iD.osmSetAreaKeys({ building: {}, landuse: {}, natural: {}, amenity: {} });
        iD.prefs(STREET_FOCUS_FILTER_PREF, null);
        context = iD.coreContext().assetPath('../dist/').init();
        d3_select(document.createElement('div')).attr('class', 'main-map').call(context.map());
    });

    afterEach(function () {
        iD.osmSetAreaKeys(savedAreaKeys);
        iD.prefs(STREET_FOCUS_FILTER_PREF, null);
        // the filters of the Map Data pane are kept in the preferences and the URL
        context.features().enableAll();
    });

    describe('isHidden', function () {
        test.each([
            { description: 'a landuse area', id: 'w1', expected: true },
            { description: 'the ground of a school', id: 'w2', expected: true },
            { description: 'an address interpolation', id: 'w6', expected: true },
            { description: 'an end address only on the interpolation', id: 'n13', expected: true },
            { description: 'an end address also on a building', id: 'n14', expected: false },
            { description: 'a road', id: 'w3', expected: false },
            { description: 'a vertex of a road and a landuse area', id: 'n2', expected: false },
            { description: 'a building', id: 'w5', expected: false },
            { description: 'a pond', id: 'w4', expected: false }
        ])('hides $description: $expected', function ({ id, expected }) {
            rendererStreetFocusFilter(context).toggle();

            expect(isHidden(id)).toEqual(expected);
        });

        it('hides nothing when off', function () {
            expect(['w1', 'w2', 'w6', 'n13'].map(isHidden)).toEqual([false, false, false, false]);
        });

        it('keeps the selected features visible', function () {
            rendererStreetFocusFilter(context).toggle();
            context.features().forceVisible(['w1']);

            expect(isHidden('w1')).toEqual(false);
        });

        it('keeps the filters of the Map Data pane', function () {
            rendererStreetFocusFilter(context).toggle();
            context.features().disable('buildings');

            expect(isHidden('w5')).toEqual(true);
            expect(isHidden('w3')).toEqual(false);
        });
    });

    describe('filter', function () {
        it('removes the hidden features from the drawn ones', function () {
            rendererStreetFocusFilter(context).toggle();
            const resolver = graph();
            const ids = ['w1', 'w2', 'w3', 'w4', 'w5', 'w6']
                .map((id) => resolver.entity(id as EntityId));

            expect(context.features().filter(ids, resolver).map((entity: any) => entity.id)).toEqual(['w3', 'w4', 'w5']);
        });
    });

    describe('hasHiddenConnections', function () {
        it('is true for a road glued to a hidden landuse area, only when on', function () {
            const resolver = graph();
            const road = resolver.entity('w3');
            expect(context.features().hasHiddenConnections(road, resolver)).toEqual(false);

            rendererStreetFocusFilter(context).toggle();
            expect(context.features().hasHiddenConnections(road, resolver)).toEqual(true);
        });
    });

    describe('toggle', function () {
        it('keeps the state in the preferences, shared by the callers of the same context', function () {
            rendererStreetFocusFilter(context).toggle();

            expect(iD.prefs(STREET_FOCUS_FILTER_PREF)).toEqual('true');
            expect(rendererStreetFocusFilter(context).enabled()).toEqual(true);

            rendererStreetFocusFilter(context).toggle();
            expect(iD.prefs(STREET_FOCUS_FILTER_PREF)).toBeNull();
        });
    });
});
