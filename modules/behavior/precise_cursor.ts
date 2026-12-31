import { select as d3_select } from 'd3-selection';

import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { isPlacing } from './address_points';
import { mouseOnMap } from './dragged_point';

/**
 * Behavior giving the map the precise cursor of the insertion of waypoints (fork) where Shift+click places the units of
 * a lot, as soon as Shift is down (`precise-cursor` in 80_app.css). The texts of the whole map are hidden as long as Shift
 * is down over it, since they often cover the next door (`hiding-texts`).
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorPreciseCursor(context: iD.Context) {
    let _isShiftDown = false;
    /** Where the mouse is on the map, in pixels, undefined elsewhere */
    let _mouse: Vec2 | undefined;

    function update() {
        const isShiftOnMap = _isShiftDown && _mouse !== undefined;
        context.container()
            .classed('precise-cursor', isShiftOnMap && isPlacing(context, context.projection.invert(_mouse!)))
            .classed('hiding-texts', isShiftOnMap);
    }

    function setShift(isDown: boolean) {
        if (isDown === _isShiftDown) return;
        _isShiftDown = isDown;
        update();
    }

    return () => {
        if (!services.addressValidation) return;
        const mouseOf = mouseOnMap(context);

        d3_select(window)
            .on('keydown.precise-cursor keyup.precise-cursor', (d3_event: KeyboardEvent) => { setShift(d3_event.shiftKey); })
            // Shift can be released in another window
            .on('blur.precise-cursor', () => { setShift(false); });

        context.container().select('.main-map')
            .on('mousemove.precise-cursor', (d3_event: MouseEvent) => {
                _mouse = mouseOf(d3_event);
                const wasShiftDown = _isShiftDown;
                _isShiftDown = d3_event.shiftKey;
                if (_isShiftDown || wasShiftDown) update();
            })
            .on('mouseleave.precise-cursor', () => {
                _mouse = undefined;
                update();
            });

        context.on('enter.precise-cursor', update);
    };
}
