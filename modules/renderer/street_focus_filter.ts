import { prefs } from '../core/preferences';
import { utilArrayUnion } from '../util';
import type { coreGraph } from '../core';
import type { OsmEntity } from '../osm';

/** Preference that keeps the filter on between sessions, `true` while it hides its features */
export const STREET_FOCUS_FILTER_PREF = 'street-focus-filter';

/** On/off switch of the filter, shared by every caller of the same map features */
export type StreetFocusFilter = {
    /** Whether the filter hides its features */
    enabled(): boolean;
    /** Turn the filter on or off, and redraw the map */
    toggle(): void;
};

const _filters = new WeakMap<object, StreetFocusFilter>();

/**
 * Whether an entity is one the filter hides: a feature of iD's "Land Use Features" filter
 * (landuse, natural and leisure areas, grounds of schools, hospitals, parkings..., without
 * buildings and water), or an address interpolation line.
 */
function isOutOfFocus(features: any, entity: OsmEntity, resolver: coreGraph, geometry: string): boolean {
    if (entity.type === 'way' && geometry === 'line' && entity.tags['addr:interpolation']) return true;
    return !!features.getMatches(entity, resolver, geometry).landuse;
}

/**
 * Filter of the map (fork) that hides the features in the way of the work on streets and
 * sidewalks: the landuse areas and the address interpolations, with their end addresses. It
 * is kept apart from the filters of the Map Data pane (`rendererFeatures`), whose file it does
 * not change: it wraps the methods of the map features that tell whether an entity is hidden,
 * so that the map, the vertices, the lasso and the operations hide what it hides. The selected
 * features stay visible, as with the other filters.
 * @param context - the iD application context
 * @returns the switch of the filter, the same one for every call with the same context
 */
export function rendererStreetFocusFilter(context: any): StreetFocusFilter {
    const features = context.features();
    const existing = _filters.get(features);
    if (existing) return existing;

    let enabled = prefs(STREET_FOCUS_FILTER_PREF) === 'true';
    const original = {
        isHidden: features.isHidden,
        isHiddenFeature: features.isHiddenFeature,
        isHiddenChild: features.isHiddenChild,
        hasHiddenConnections: features.hasHiddenConnections,
        filter: features.filter
    };
    const isForcedVisible = (entity: OsmEntity) => features.forceVisible().includes(entity.id);

    features.isHiddenFeature = (entity: OsmEntity, resolver: coreGraph, geometry: string) =>
        original.isHiddenFeature(entity, resolver, geometry) ||
        (enabled && !!entity.version && !isForcedVisible(entity) && isOutOfFocus(features, entity, resolver, geometry));

    // Same rule as `rendererFeatures`: a vertex is hidden when all the ways holding it are
    features.isHiddenChild = (entity: OsmEntity, resolver: coreGraph, geometry: string) => {
        if (original.isHiddenChild(entity, resolver, geometry)) return true;
        if (!enabled || !entity.version || geometry === 'point' || isForcedVisible(entity)) return false;
        const parents: OsmEntity[] = features.getParents(entity, resolver, geometry);
        return parents.length > 0 && parents.every((parent) => features.isHidden(parent, resolver, parent.geometry(resolver)));
    };

    // The methods of `rendererFeatures` return early when none of its own filters hides anything
    features.isHidden = (entity: OsmEntity, resolver: coreGraph, geometry: string) => {
        if (!enabled) return original.isHidden(entity, resolver, geometry);
        if (!entity.version) return false;
        return geometry === 'vertex' ?
            features.isHiddenChild(entity, resolver, geometry) :
            features.isHiddenFeature(entity, resolver, geometry);
    };

    features.hasHiddenConnections = (entity: any, resolver: coreGraph) => {
        if (!enabled) return original.hasHiddenConnections(entity, resolver);
        let childNodes: OsmEntity[];
        let connections: OsmEntity[];
        if (entity.type === 'midpoint') {
            childNodes = [resolver.entity(entity.edge[0]), resolver.entity(entity.edge[1])];
            connections = [];
        } else {
            childNodes = entity.nodes ? resolver.childNodes(entity) : [];
            connections = features.getParents(entity, resolver, entity.geometry(resolver));
        }
        connections = childNodes.reduce((result: OsmEntity[], node) =>
            resolver.isShared(node) ? utilArrayUnion(result, resolver.parentWays(node)) : result, connections);
        return connections.some((connection) => features.isHidden(connection, resolver, connection.geometry(resolver)));
    };

    features.filter = (entities: OsmEntity[], resolver: coreGraph) => {
        if (!enabled) return original.filter(entities, resolver);
        // relations first: their ways take the filters matched by their relation, from its cache
        const ordered = [...entities.filter((e) => e.type === 'relation'), ...entities.filter((e) => e.type !== 'relation')];
        return ordered.filter((entity) => !features.isHidden(entity, resolver, entity.geometry(resolver)));
    };

    const filter: StreetFocusFilter = {
        enabled: () => enabled,
        toggle: () => {
            enabled = !enabled;
            prefs(STREET_FOCUS_FILTER_PREF, enabled ? 'true' : null);
            context.map().pan([0, 0]);  // trigger a redraw, as `map.toggleHighlightEdited` does
        }
    };
    _filters.set(features, filter);
    return filter;
}
