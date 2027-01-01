import { select as d3_select } from 'd3-selection';

import type { Vec2 } from '../geo/vector';
import { mouseOnMap } from './dragged_point';

/** Line from an approximate point to the farthest place where the right one can be (fork), whose end is dragged to change
 * this distance, until it is confirmed in the panel */

interface ErrorLine {
    /** Form with its distance: a panel can be drawn while it is hidden, without changing the line of another one */
    form: HTMLFormElement;
    start: Vec2;
    end: Vec2;
    /** Called with the location where its end is dragged */
    onDrag: (loc: Vec2) => void;
    /** Called when something else is selected before the distance is confirmed */
    onCancel: () => void;
}

const _lineByContext = new WeakMap<iD.Context, ErrorLine>();

/** Radius of the handle at the end of the line, in pixels (chosen by us) */
const HANDLE_RADIUS = 7;

function draw(context: iD.Context) {
    const line = _lineByContext.get(context);
    const group = context.surface().selectAll<SVGGElement, unknown>('.registry-error-line')
        .data(line ? [line] : [])
        .join((enter) => {
            const added = enter.append('g').attr('class', 'registry-error-line');
            added.append('line');
            added.append('circle').attr('class', 'handle').attr('r', HANDLE_RADIUS);
            return added;
        });
    const { projection } = context;
    group.select('line')
        .attr('x1', ({ start }) => projection(start)[0])
        .attr('y1', ({ start }) => projection(start)[1])
        .attr('x2', ({ end }) => projection(end)[0])
        .attr('y2', ({ end }) => projection(end)[1]);
    group.select('circle')
        .attr('cx', ({ end }) => projection(end)[0])
        .attr('cy', ({ end }) => projection(end)[1]);
}

/** Show the line, instead of the former one */
export function showErrorLine(context: iD.Context, line: ErrorLine) {
    _lineByContext.set(context, line);
    draw(context);
}

/** Hide the line of a form, if it is the one shown */
export function hideErrorLine(context: iD.Context, form: HTMLFormElement) {
    if (_lineByContext.get(context)?.form !== form) return;
    _lineByContext.delete(context);
    draw(context);
}

/** End of the line of a form, undefined when it is not shown */
export function errorLineEnd(context: iD.Context, form: HTMLFormElement): Vec2 | undefined {
    const line = _lineByContext.get(context);
    return line?.form === form ? line.end : undefined;
}

/**
 * Behavior of the end of the line, dragged with the left button: meanwhile, the map does not move and nothing is selected.
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorErrorLine(context: iD.Context) {
    const pointerPrefix = 'PointerEvent' in window ? 'pointer' : 'mouse';
    let _isDragged = false;

    function pointerdown(d3_event: MouseEvent) {
        const isOnHandle = (d3_event.target as Element).matches?.('.registry-error-line .handle');
        _isDragged = d3_event.button === 0 && isOnHandle;
        if (!_isDragged) return;
        d3_event.stopPropagation();
        d3_event.preventDefault();
    }

    function pointermove(d3_event: MouseEvent) {
        const line = _lineByContext.get(context);
        // Released where the page does not know it, or no longer shown
        if (!(d3_event.buttons & 1) || !line) _isDragged = false;
        if (!_isDragged) return;
        d3_event.stopPropagation();
        line!.onDrag(context.projection.invert(mouseOnMap(context)(d3_event)));
    }

    function pointerup(d3_event: MouseEvent) {
        if (!_isDragged) return;
        _isDragged = false;
        d3_event.stopPropagation();
    }

    return () => {
        // Before the map and the selection
        d3_select(window)
            .on(`${pointerPrefix}down.error-line`, pointerdown, true)
            .on(`${pointerPrefix}move.error-line`, pointermove, true)
            .on(`${pointerPrefix}up.error-line`, pointerup, true);
        context.map().on('drawn.error-line', () => { draw(context); });
        context.on('exit.error-line', () => { _lineByContext.get(context)?.onCancel(); });
    };
}
