import { select as d3_select } from 'd3-selection';

import { t } from '../core/localizer';
import type { coreGraph } from '../core/graph';
import type { UnitMove } from '../core/registry_moves';
import type { Vec2 } from '../geo/vector';
import { services } from '../services';
import { uiCmd } from '../ui/cmd';

/** Modes in which the gestures apply: nothing is drawn, moved nor saved */
const ALIGNING_MODES = new Set(['browse', 'select', 'select-data', 'select-error', 'select-note']);

/** How long the messages are shown, in milliseconds (chosen by us) */
const MESSAGE_MS = 4000;

/** Moves of the units made by a step of the edits of iD, by the graph of this step */
const _movesByGraph = new WeakMap<coreGraph, UnitMove[]>();

function showMessage(context: any, text: string) {
    context.ui().flash
        .duration(MESSAGE_MS)
        .iconName('#iD-icon-alert')
        .iconClass('')
        .label(text)();
}

/** Whether the gestures on the units apply: they are shown, with the OSM data, and nothing is drawn, moved nor saved */
export function isAligning(context: iD.Context): boolean {
    const service = services.addressValidation;
    return Boolean(service) && service.status() !== 'off'
        && ALIGNING_MODES.has(context.mode()?.id ?? '')
        && context.layers().layer('address-validation').enabled()
        && context.map().editableDataEnabled();
}

/** Put units where they were after (`to`) or before (`from`) these moves, and draw them at once */
export function showMoves(context: iD.Context, moves: UnitMove[], side: 'from' | 'to') {
    services.addressValidation.replay(moves, side);
    context.layers().layer('address-validation').redraw();
}

/** Move units as one step of the edits of iD, undone and redone with them. Without move, there is no step. */
export function performUnitMoves(context: iD.Context, moves: UnitMove[]) {
    if (!moves.length) return;
    showMoves(context, moves, 'to');
    // Another graph with the same data: nothing to send to OSM, and a key for the moves
    context.perform((graph) => graph.update(), t('address_validation.move_annotation'));
    _movesByGraph.set(context.graph(), moves);
}

/**
 * Place the units of the lot under a click, or tell why they are not.
 * @returns false when the click is for iD: the gestures do not apply, or there is no cadastre
 */
export function shiftClickLot(context: iD.Context, loc: Vec2): boolean {
    const service = services.addressValidation;
    if (!isAligning(context) || service.hasLots() === false) return false;
    const click = service.lotClick(loc);
    if ('units' in click) performUnitMoves(context, service.movesTo(click.units, loc));
    else showMessage(context, t(`address_validation.click.${click.blocker}`));
    return true;
}

/** Save the pending points now. When it fails, they stay pending and a message tells it. */
export async function savePoints(context: iD.Context): Promise<void> {
    try {
        await services.addressValidation.save();
    } catch (error) {
        showMessage(context, t('address_validation.save_failed', { error: (error as Error).message }));
    }
}

/**
 * Behavior of the moved units (fork) besides the gestures: they are undone and redone with the edits of iD, saved with
 * a shortcut or after these edits, and the page is not left without a warning before.
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorAddressPoints(context: iD.Context) {
    /** Replay the moves of the step left or reached, unless both steps have the same data: an unfinished edit can share
     * the graph of the step before it */
    function replay(graph: coreGraph, otherGraph: coreGraph, side: 'from' | 'to') {
        const moves = graph === otherGraph ? undefined : _movesByGraph.get(graph);
        if (moves) showMoves(context, moves, side);
    }

    return () => {
        if (!services.addressValidation) return;

        context.history()
            .on('undone.address-points', (reached: { graph: coreGraph }, left: { graph: coreGraph }) => {
                replay(left.graph, reached.graph, 'from');
            })
            .on('redone.address-points', (reached: { graph: coreGraph }, left: { graph: coreGraph }) => {
                replay(reached.graph, left.graph, 'to');
            })
            // iD replaces the step of the letters typed in a field by the next ones, or the step below when it is undone
            .on('replaced.address-points', (step, replaced, below) => {
                const moves = replaced.graph === below?.graph ? undefined : _movesByGraph.get(replaced.graph);
                if (moves) _movesByGraph.set(step.graph, moves);
            });

        context.uploader().on('resultSuccess.address-points', () => { savePoints(context); });

        // In the capture phase, before the shortcut to save in iD (⌘S), which also takes this one: it must never save the
        // OSM edits, even when no API is used
        context.keybinding().on(uiCmd('⌘⇧S'), (d3_event: KeyboardEvent) => {
            if (services.addressValidation.status() === 'off') return;
            d3_event.preventDefault();
            savePoints(context);
        }, true);

        d3_select(window).on('beforeunload.address-points', (d3_event: BeforeUnloadEvent) => {
            if (services.addressValidation.pendingCount()) d3_event.preventDefault();
        });
    };
}
