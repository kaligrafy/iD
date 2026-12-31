import { placeRqaPoint, placeUnits, showMoves } from '../behavior/address_points';
import { behaviorDrag } from '../behavior/drag';
import { CLICK_TOLERANCE_PX, mouseOnMap } from '../behavior/dragged_point';
import { behaviorEdit } from '../behavior/edit';
import { doorAt, doorUnder, isMovable, linkedPlace, placeDoor, snappedLoc, type TouchTarget } from '../behavior/registry_links';
import type { LinkedPlace } from '../core/registry_lots';
import type { LinkedMoves } from '../core/registry_moves';
import { geoVecLength, geoViewportEdge } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { osmNode } from '../osm';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { modeBrowse } from './browse';
import { modeDragNode } from './drag_node';
import { modeSelect } from './select';
import { modeSelectError } from './select_error';

/** Time between two moves of the map while the mouse is on its edge, in milliseconds, as in the other drag modes */
const NUDGE_MS = 50;

const NO_MOVES: LinkedMoves = { units: [], rqaPoints: [] };

/**
 * Mode while the property registry units of a place, or their RQA point, are dragged without OSM door to follow them, or
 * an RQA point alone (fork). Its `behavior` starts it. With a door, the behavior drags it in the mode of iD: they follow it
 * (`behaviorFollowDoors`).
 * @param context The iD application context
 */
export function modeDragUnitPoint(context: any) {
    const mode: any = {
        id: 'drag-unit-point',
        button: 'browse'
    };
    const edit = behaviorEdit(context);
    let _nudgeInterval: number | undefined;
    let _item: RegistryItem | undefined;
    /** Drag of the OSM nodes in iD */
    const _nodeDrag = (modeDragNode(context) as any).behavior;
    /** Door dragged instead of the units */
    let _draggedDoor: osmNode | undefined;
    /** What is dragged, where it was before */
    let _place: LinkedPlace | undefined;
    /** Where the mouse is, which drags it by its center */
    let _mouse: ReturnType<typeof mouseOnMap>;
    /** Where it is dragged */
    let _loc: Vec2 = [0, 0];
    /** What is under the mouse, empty with Alt: as in iD, nothing then takes what is dragged */
    let _target: TouchTarget = {};
    /** Moves to where the mouse is, none before the first one or once they are done */
    let _moves = NO_MOVES;

    function stopNudge() {
        window.clearInterval(_nudgeInterval);
        _nudgeInterval = undefined;
    }

    function start(d3_event: PointerEvent, item: RegistryItem) {
        // With Shift, it is the lasso
        _item = d3_event.shiftKey ? undefined : item;
        _draggedDoor = undefined;
        _mouse = mouseOnMap(context);
    }

    function moveTo(loc: Vec2) {
        const service = services.addressValidation;
        _loc = snappedLoc(context, _target) ?? loc;
        service.replay(_moves, 'from');
        _moves = service.movesTo(_place!, _loc);
        showMoves(context, _moves, 'to');
    }

    function move(this: unknown, d3_event: PointerEvent, _: RegistryItem, movedPoint: Vec2) {
        if (!_item) return;
        if (!_draggedDoor && context.mode() !== mode) {
            // A unit dragged is on its door for good: it is not to be moved by selecting it
            if (geoVecLength(movedPoint, context.projection(_item.loc)) <= CLICK_TOLERANCE_PX) return;
            const { units, rqaPoint } = _item;
            _place = rqaPoint ? { units, rqaPoints: [rqaPoint] } : linkedPlace(context, units);
            const { door } = _place;
            if (door && isMovable(context, door)) {
                _draggedDoor = door;
                _nodeDrag.on('start').call(this, d3_event, door);
            } else {
                _loc = _item.loc;
                context.enter(mode);
                context.selectedErrorID(_item.id);
            }
        }
        const point = _mouse(d3_event);
        if (_draggedDoor) {
            _nodeDrag.on('move').call(this, d3_event, _draggedDoor, point);
            return;
        }
        _target = (!d3_event.altKey && (d3_event.target as any).__data__) || {};
        moveTo(context.projection.invert(point));

        stopNudge();
        const nudge = geoViewportEdge(point, context.map().dimensions());
        if (nudge) {
            _target = {};
            _nudgeInterval = window.setInterval(() => {
                context.map().pan(nudge);
                moveTo(context.projection.invert(point));
            }, NUDGE_MS);
        }
    }

    function end(this: unknown, d3_event: PointerEvent) {
        if (_item && _draggedDoor) _nodeDrag.on('end').call(this, d3_event, _draggedDoor);
        if (!_item || context.mode() !== mode) return;
        services.addressValidation.replay(_moves, 'from');
        _moves = NO_MOVES;
        const { rqaPoint } = _item;
        if (rqaPoint) placeRqaPoint(context, rqaPoint, _loc, doorUnder(context, _target));
        else placeUnits(context, _place!, _loc, doorUnder(context, _target));
        // The units are now with the ones already at this place
        const { id, loc, units } = services.addressValidation.getError(_item.id)!;
        const door = units.length ? placeDoor(context, units) : doorAt(context, loc);
        context.enter(door ? modeSelect(context, [door.id]) : modeSelectError(context, units[0]?.id ?? id, 'addressValidation'));
    }

    /** Leave the drag once an edit is undone or redone: it has already put back its own points */
    function cancel() {
        _moves = services.addressValidation.inPlace(_moves);
        context.enter(modeBrowse(context));
    }

    mode.enter = () => {
        context.install(edit);
        context.history().on('undone.drag-unit-point redone.drag-unit-point', cancel);
    };

    mode.exit = () => {
        context.selectedErrorID(null);
        // Left before the end, e.g. with a shortcut
        if (_moves !== NO_MOVES) showMoves(context, _moves, 'from');
        _moves = NO_MOVES;
        _item = undefined;
        stopNudge();
        context.ui().sidebar.hover.cancel();
        context.uninstall(edit);
        context.history().on('undone.drag-unit-point redone.drag-unit-point', null);
    };

    /** Where the units are dragged */
    mode.loc = () => _loc;

    mode.behavior = (behaviorDrag() as any)
        .selector('.layer-touch.registry-units .target, .layer-touch.rqa-points .target')
        .surface(context.container().select('.main-map').node())
        .origin((item: RegistryItem) => context.projection(item.loc))
        .on('start', start)
        .on('move', move)
        .on('end', end);

    return mode;
}
