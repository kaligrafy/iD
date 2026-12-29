import { select as d3_select } from 'd3-selection';

import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { areUnitsShown, isPlacing } from './address_points';
import { mouseOnMap } from './dragged_point';
import { placesOfDoor } from './registry_links';

/** Whether the selection is only aligned units, or their OSM door */
function isAlignedSelected(context: iD.Context): boolean {
    if (!areUnitsShown(context)) return false;
    const unitId = context.selectedErrorID();
    const [id, ...others] = context.selectedIDs();
    const node = others.length ? undefined : id && context.hasEntity(id);
    const units = [
        ...(unitId && services.addressValidation.getError(unitId)?.units) || [],
        ...node ? placesOfDoor(context, node).flatMap((place) => place.units) : []
    ];
    return units.length > 0 && units.every(({ aligned }) => aligned);
}

/**
 * Behavior giving the map the precise cursor of the insertion of waypoints (fork) where Shift+click places the units of
 * a lot, as soon as Shift is down, and while aligned units are selected (`precise-cursor` in 80_app.css).
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorPreciseCursor(context: iD.Context) {
    let _isShiftDown = false;
    let _isAlignedSelected = false;
    /** Where the mouse is on the map, in pixels, undefined elsewhere */
    let _mouse: Vec2 | undefined;

    function update() {
        const isOnLot = _isShiftDown && _mouse !== undefined && isPlacing(context, context.projection.invert(_mouse));
        context.container().classed('precise-cursor', _isAlignedSelected || isOnLot);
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

        context.on('enter.precise-cursor', () => {
            _isAlignedSelected = isAlignedSelected(context);
            update();
        });
    };
}
