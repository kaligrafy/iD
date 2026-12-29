import { isDoor } from '../core/registry_doors';
import { geoVecLength } from '../geo';
import type { Vec2 } from '../geo/vector';
import { utilFastMouse } from '../util';
import { areUnitsShown } from './address_points';

/** Door, or registry units and RQA point without door to follow, while they are dragged with the mouse (fork): nothing
 * hides the place where they are put, which is under the center of the cursor */

/** Movement up to which the mouse clicks instead of dragging, in pixels: the tolerance of `behaviorSelect`. What is
 * clicked is not to be moved under the mouse. */
export const CLICK_TOLERANCE_PX = 4;

/** Where they are, undefined when nothing of this kind is dragged */
export function draggedLoc(context: iD.Context): Vec2 | undefined {
    const mode = context.mode() as any;
    if (mode?.id === 'drag-unit-point') return mode.loc();
    if (mode?.id !== 'drag-node') return undefined;
    const node = context.hasEntity(mode.activeID());
    return node && isDoor(context.graph(), node) ? node.loc : undefined;
}

/** Function giving where the mouse is on the map, in pixels, as in the events of `behaviorDrag` */
export function mouseOnMap(context: iD.Context): (d3_event: PointerEvent) => Vec2 {
    const mouse = utilFastMouse(context.container().select('.main-map').node() as HTMLElement);
    return (d3_event) => {
        const [x, y] = mouse(d3_event);
        return [x, y];
    };
}

/**
 * Make iD drag a node by its center, once the mouse has moved enough not to be a click: it keeps it as far from the
 * mouse as where it was taken.
 * @param drag `behaviorDrag` of the node
 * @returns Function putting back the drag of iD
 */
function dragByCenter(context: iD.Context, drag: any, startLoc: Vec2): () => void {
    const moveNode = drag.on('move');
    const mouse = mouseOnMap(context);
    let isCentered = false;
    drag.on('move', function(this: unknown, d3_event: PointerEvent, node: iD.OsmNode, point: Vec2, delta: Vec2) {
        isCentered ||= geoVecLength(point, context.projection(startLoc)) > CLICK_TOLERANCE_PX;
        moveNode.call(this, d3_event, node, isCentered ? mouse(d3_event) : point, delta);
    });
    return () => { drag.on('move', moveNode); };
}

/**
 * Behavior giving them the precise cursor of the insertion of waypoints, with the door under it, and hiding the marker
 * of the dragged node and the texts of the map (`dragging-door` in 80_app.css).
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorDraggedPoint(context: iD.Context) {
    let restoreDrag: (() => void) | undefined;
    return () => {
        context.on('enter.dragged-point', () => {
            restoreDrag?.();
            const loc = areUnitsShown(context) ? draggedLoc(context) : undefined;
            const mode = context.mode() as any;
            context.container().classed('dragging-door', Boolean(loc));
            restoreDrag = loc && mode.id === 'drag-node' ? dragByCenter(context, mode.behavior, loc) : undefined;
        });
    };
}
