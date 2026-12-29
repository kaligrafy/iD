import { performUnitMoves, showMoves } from '../behavior/address_points';
import { behaviorDrag } from '../behavior/drag';
import { behaviorEdit } from '../behavior/edit';
import type { UnitMove } from '../core/registry_moves';
import { geoVecLength, geoViewportEdge } from '../geo';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { modeBrowse } from './browse';
import { modeSelectError } from './select_error';

/** Movement up to which the mouse clicks instead of dragging, in pixels: the tolerance of `behaviorSelect`. A unit
 * dragged is then on its door for good: it is not to be moved by selecting it. */
const CLICK_TOLERANCE_PX = 4;

/** Time between two moves of the map while the mouse is on its edge, in milliseconds, as in the other drag modes */
const NUDGE_MS = 50;

/**
 * Mode while the property registry units of a place are dragged (fork). Its `behavior` starts it.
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
    /** Moves to where the mouse is, none before the first one or once they are done */
    let _moves: UnitMove[] = [];

    function stopNudge() {
        window.clearInterval(_nudgeInterval);
        _nudgeInterval = undefined;
    }

    function start(d3_event: PointerEvent, item: RegistryItem) {
        // With Shift, it is the lasso
        _item = d3_event.shiftKey ? undefined : item;
    }

    function moveTo(loc: Vec2) {
        const from = new Map(_moves.map((move) => [move.id, move.from]));
        const moves = services.addressValidation.movesTo(_item!.units, loc);
        if (!moves.length) return;
        _moves = moves.map((move) => ({ ...move, from: from.get(move.id) ?? move.from }));
        showMoves(context, _moves, 'to');
    }

    function move(d3_event: PointerEvent, _: RegistryItem, point: Vec2) {
        if (!_item) return;
        if (context.mode() !== mode) {
            if (geoVecLength(point, context.projection(_item.loc)) <= CLICK_TOLERANCE_PX) return;
            context.enter(mode);
            context.selectedErrorID(_item.id);
        }
        moveTo(context.projection.invert(point));

        stopNudge();
        const nudge = geoViewportEdge(point, context.map().dimensions());
        if (nudge) {
            _nudgeInterval = window.setInterval(() => {
                context.map().pan(nudge);
                moveTo(context.projection.invert(point));
            }, NUDGE_MS);
        }
    }

    function end() {
        if (!_item || context.mode() !== mode) return;
        performUnitMoves(context, _moves);
        _moves = [];
        // The units are now with the ones already at this place
        const { id } = services.addressValidation.getError(_item.id)!.units[0];
        context.enter(modeSelectError(context, id, 'addressValidation'));
    }

    /** Leave the drag once an edit is undone or redone: it has already put back its own units */
    function cancel() {
        _moves = _moves.filter(({ id, to }) => (
            services.addressValidation.getError(id)!.loc.join() === to.loc.join()
        ));
        context.enter(modeBrowse(context));
    }

    mode.enter = () => {
        context.install(edit);
        context.history().on('undone.drag-unit-point redone.drag-unit-point', cancel);
    };

    mode.exit = () => {
        context.selectedErrorID(null);
        // Left before the end, e.g. with a shortcut
        if (_moves.length) showMoves(context, _moves, 'from');
        _moves = [];
        _item = undefined;
        stopNudge();
        context.ui().sidebar.hover.cancel();
        context.uninstall(edit);
        context.history().on('undone.drag-unit-point redone.drag-unit-point', null);
    };

    mode.behavior = (behaviorDrag() as any)
        .selector('.layer-touch.registry-units .target')
        .surface(context.container().select('.main-map').node())
        .origin((item: RegistryItem) => context.projection(item.loc))
        .on('start', start)
        .on('move', move)
        .on('end', end);

    return mode;
}
