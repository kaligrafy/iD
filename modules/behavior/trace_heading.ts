import { select as d3_select } from 'd3-selection';

import { t } from '../core/localizer';
import { hasHeading, selectedStreetLevelImagery, type StreetLevelProvider } from '../core/street_level_imagery';
import { geoVecLength, type Vec2 } from '../geo/vector';
import { showMessage } from './address_points';
import { mouseOnMap } from './dragged_point';
import { headingBetween, openInDirection, openStreetLevel, streetLevelName } from './street_level';

/** Shortest direction drawn, in pixels (chosen by us): a shorter movement is a click */
const MIN_LENGTH_PX = 10;

/** `button` of the events of the mouse, and what it is in their `buttons` when it is pressed */
const [LEFT, RIGHT] = [0, 2];
const PRESSED: Record<number, number> = { [LEFT]: 1, [RIGHT]: 2 };

/** Imagery chosen in the menu, until its direction is drawn */
const _chosenByContext = new WeakMap<iD.Context, StreetLevelProvider>();

/** Open a street-level imagery in the next direction drawn on the map, or at once at a place when its links have none */
export function traceHeading(context: iD.Context, provider: StreetLevelProvider, loc: Vec2) {
    if (!hasHeading(provider)) {
        openStreetLevel(context, provider, loc);
        return;
    }
    _chosenByContext.set(context, provider);
    context.container().classed('tracing-heading', true);
    showMessage(context, t('operations.street_level.draw', { name: streetLevelName(provider) }), Infinity);
}

/** No longer wait for a direction */
function forgetChosen(context: iD.Context) {
    if (!_chosenByContext.delete(context)) return;
    context.container().classed('tracing-heading', false);
    showMessage(context, '', 0);
}

/**
 * Behavior opening a street-level imagery in a direction drawn on the map (fork), from where a button is pressed to where
 * it is released: the one chosen in the menu, with any button, or else the last chosen one, with the right button.
 * Without movement, the right button is a right click, whose menu waits for the release.
 * @param context The iD application context
 * @param openMenu Open the menu of a right click
 */
export function behaviorTraceHeading(context: iD.Context, openMenu: (d3_event: MouseEvent) => void) {
    const pointerPrefix = 'PointerEvent' in window ? 'pointer' : 'mouse';
    /** Button pressed to draw a direction, and where on the map */
    let _press: { button: number; start: Vec2 } | undefined;
    /** Right click received while the button is pressed: the systems other than Windows do not wait for the release */
    let _heldMenu: MouseEvent | undefined;
    /** Whether the right click received after the release, on Windows, is not for the menu: a direction was drawn, or
     * cancelled */
    let _isMenuSkipped = false;

    function drawLine(line: { start: Vec2; end: Vec2 } | undefined) {
        const group = context.surface().selectAll<SVGGElement, unknown>('.street-level-heading')
            .data(line ? [line] : [])
            .join((enter) => {
                const added = enter.append('g').attr('class', 'street-level-heading');
                added.append('line');
                added.append('circle').attr('r', 4);
                return added;
            });
        group.select('line')
            .attr('x1', ({ start }) => start[0])
            .attr('y1', ({ start }) => start[1])
            .attr('x2', ({ end }) => end[0])
            .attr('y2', ({ end }) => end[1]);
        group.select('circle')
            .attr('cx', ({ start }) => start[0])
            .attr('cy', ({ start }) => start[1]);
    }

    function clearLine() {
        _press = undefined;
        _heldMenu = undefined;
        drawLine(undefined);
    }

    function showMenu(d3_event: MouseEvent) {
        forgetChosen(context);
        openMenu(d3_event);
    }

    const isLongEnough = (start: Vec2, end: Vec2) => geoVecLength(start, end) >= MIN_LENGTH_PX;

    function pointerdown(d3_event: MouseEvent) {
        clearLine();
        _isMenuSkipped = false;
        const { button } = d3_event;
        const isChosen = _chosenByContext.has(context);
        const isDrawing = button === RIGHT || (isChosen && button === LEFT);
        if (!isDrawing || !context.surface().node()!.contains(d3_event.target as Node)) return;
        // The left button neither moves the map nor selects meanwhile
        if (isChosen) d3_event.stopPropagation();
        _press = { button, start: mouseOnMap(context)(d3_event) };
    }

    function pointermove(d3_event: MouseEvent) {
        if (!_press) return;
        // Released where the page does not know it
        if (!(d3_event.buttons & PRESSED[_press.button])) {
            clearLine();
            return;
        }
        const { start } = _press;
        const end = mouseOnMap(context)(d3_event);
        const isShown = isLongEnough(start, end);
        if (isShown) context.ui().closeEditMenu();
        drawLine(isShown ? { start, end } : undefined);
    }

    function pointerup(d3_event: MouseEvent) {
        if (_press?.button !== d3_event.button) return;
        const [{ start }, end, heldMenu] = [_press, mouseOnMap(context)(d3_event), _heldMenu];
        clearLine();
        if (isLongEnough(start, end)) {
            _isMenuSkipped = true;
            const provider = _chosenByContext.get(context) ?? selectedStreetLevelImagery();
            forgetChosen(context);
            openInDirection(context, provider, context.projection.invert(start), headingBetween(start, end));
        } else if (heldMenu) {
            showMenu(heldMenu);
        }
    }

    function contextmenu(d3_event: MouseEvent) {
        d3_event.preventDefault();
        if (_press) _heldMenu = d3_event;
        else if (!_isMenuSkipped) showMenu(d3_event);
    }

    function keydown(d3_event: KeyboardEvent) {
        if (d3_event.key !== 'Escape' || !(_press || _chosenByContext.has(context))) return;
        // The selection is kept
        d3_event.stopPropagation();
        _isMenuSkipped = Boolean(_press);
        clearLine();
        forgetChosen(context);
    }

    function behavior(selection: d3.Selection) {
        // Before the map, which stops the press of the right button, and the keys of the modes
        d3_select(window)
            .on(`${pointerPrefix}down.trace-heading`, pointerdown, true)
            .on(`${pointerPrefix}move.trace-heading`, pointermove, true)
            .on(`${pointerPrefix}up.trace-heading`, pointerup, true)
            .on('keydown.trace-heading', keydown, true);
        selection.on('contextmenu.trace-heading', contextmenu);
    }

    behavior.off = (selection: d3.Selection) => {
        clearLine();
        forgetChosen(context);
        d3_select(window).on('.trace-heading', null);
        selection.on('.trace-heading', null);
    };

    return behavior;
}
