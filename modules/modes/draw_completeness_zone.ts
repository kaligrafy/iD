import { behaviorDraw } from '../behavior/draw';
import { addCompletenessZone } from '../core/completeness_zones';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from './browse';

/**
 * Mode to draw a completeness zone (fork): each click adds a vertex of the polygon,
 * Backspace removes the last one, Return or Escape closes the polygon (with at least three
 * vertices), Delete abandons it. The polygon is stored with the zones, never in OSM data.
 * @param context - the iD application context
 */
export function modeDrawCompletenessZone(context: any) {
    const mode = { id: 'draw-completeness-zone', enter, exit };
    let ring: Vec2[] = [];

    function layer() {
        return context.layers().layer('completeness-zones');
    }

    function showDraft(cursor?: Vec2) {
        layer()?.draft(cursor ? [...ring, cursor] : ring);
    }

    function add(loc: Vec2) {
        ring.push(loc);
        showDraft();
    }

    function finish() {
        if (ring.length >= 3) addCompletenessZone(ring);
        context.enter(modeBrowse(context));
    }

    const behavior = behaviorDraw(context)
        .on('click', (loc: Vec2) => add(loc))
        .on('clickWay', (loc: Vec2) => add(loc))
        .on('clickNode', (node: { loc: Vec2 }) => add(node.loc))
        .on('move', () => { if (ring.length) showDraft(context.map().mouseCoordinates()); })
        .on('undo', () => { ring.pop(); showDraft(); })
        .on('cancel', () => context.enter(modeBrowse(context)))
        .on('finish', finish);

    function enter() {
        ring = [];
        context.install(behavior);
    }

    function exit() {
        context.uninstall(behavior);
        layer()?.draft([]);
    }

    return mode;
}
