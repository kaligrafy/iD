import { select as d3_select } from 'd3-selection';
import { omit, throttle } from 'es-toolkit';

import { actionMoveNode } from '../actions/move_node';
import type { Action } from '../core/history';
import { t } from '../core/localizer';
import type { coreGraph } from '../core/graph';
import { ACCURACY_TAG, approximationOf } from '../core/registry_approximation';
import { civicOf, isSamePoint, roundedLoc } from '../core/registry_doors';
import type { LinkedPlace, PlacedRqaPoint } from '../core/registry_lots';
import { joinedMoves, type LinkedMoves } from '../core/registry_moves';
import { isSetAside } from '../core/registry_postponed';
import type { Warning } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from '../modes/browse';
import { modeSelectError } from '../modes/select_error';
import { QAItem, type osmNode, type OsmEntity } from '../osm';
import { services } from '../services';
import { uiCmd } from '../ui/cmd';
import { addressNodesActions, movesToNodes, separatedNodes } from './address_nodes';
import { keepPendingMoves } from './kept_moves';
import { addressSourcesAround } from './address_sources';
import { addressAction, addressesToAdd } from './missing_address';
import { doorUnder, isMovable, linkedPlace, placesOfDoor, type TouchTarget } from './registry_links';
import { isInSelectedLot } from './selected_units';
import { isSectorComplete, warnedLoc, warningsLeft } from './registry_warnings';

/** Modes in which the gestures apply: nothing is drawn, moved nor saved */
const ALIGNING_MODES = new Set(['browse', 'select', 'select-data', 'select-error', 'select-note']);

/** How long the messages are shown, in milliseconds (chosen by us) */
const MESSAGE_MS = 4000;

/** Zoom on the next unit, and the one from which the zoom of the map is kept: about 1:750 and 1:1000 (chosen by us) */
const [NEXT_UNIT_ZOOM, KEPT_ZOOM] = [19, 18.6];

/** Time between two checks of the sector while the map moves, in milliseconds (chosen by us) */
const SECTOR_DELAY_MS = 300;

/** Moves made by a step of the edits of iD, by the graph of this step */
const _movesByGraph = new WeakMap<coreGraph, LinkedMoves>();

/** Maps whose current step of edits is made with its moves */
const _performing = new WeakSet<iD.Context>();

/** Last sector waited for before going to its next unit: `+` typed again meanwhile goes to one unit, not several */
const _loadingByContext = new WeakMap<iD.Context, Promise<void>>();

/** Unit or RQA point to select once it is loaded, until another mode is entered */
const _unitToSelect = new WeakMap<iD.Context, string>();

/**
 * Show a text at the bottom of the map.
 * @param duration How long, in milliseconds: until the next text with `Infinity`, not at all with 0
 */
export function showMessage(context: any, text: string, duration = MESSAGE_MS) {
    const { flash } = context.ui();
    flash
        .duration(duration)
        .iconName('#iD-icon-alert')
        .iconClass('')
        .label(text)();
    // Not all the next texts of iD give theirs
    flash.duration(MESSAGE_MS);
}

/** Whether the units are shown, with the OSM data */
export function areUnitsShown(context: iD.Context): boolean {
    const service = services.addressValidation;
    return Boolean(service) && service.status() !== 'off'
        && context.layers().layer('address-validation').enabled()
        && context.map().editableDataEnabled();
}

/** Whether the gestures on the units apply: they are shown, and nothing is drawn, moved nor saved */
export function isAligning(context: iD.Context): boolean {
    return ALIGNING_MODES.has(context.mode()?.id ?? '') && areUnitsShown(context);
}

/** Whether Shift is for the units: with OSM elements selected, iD uses it to select others or to make them larger. It does
 * nothing alike with only a door of units, selected by a click on them. */
function isShiftForUnits(context: iD.Context): boolean {
    if (!isAligning(context)) return false;
    if (context.mode()!.id !== 'select') return true;
    const [id, ...others] = context.selectedIDs();
    const entity = context.hasEntity(id);
    return !others.length && Boolean(entity) && placesOfDoor(context, entity!).length > 0;
}

/** Whether Shift+click at this location places the units of its lot: with some selected, only in theirs. Without request. */
export function isPlacing(context: iD.Context, loc: Vec2): boolean {
    return isShiftForUnits(context) && isInSelectedLot(context, loc) && Boolean(services.addressValidation.lotPlace(loc));
}

/** Put units and RQA points where they were after (`to`) or before (`from`) these moves, and draw them at once */
export function showMoves(context: iD.Context, moves: LinkedMoves, side: 'from' | 'to') {
    services.addressValidation.replay(moves, side);
    context.layers().layer('address-validation').redraw();
}

/** Show these moves, made by the current step of the edits of iD: they are undone and redone with it */
export function keepMoves(context: iD.Context, moves: LinkedMoves) {
    showMoves(context, moves, 'to');
    _movesByGraph.set(context.graph(), moves);
}

/** Move units and RQA points as one step of the edits of iD. Without move nor action, there is no step.
 * @param options.action Edit of the OSM data made by the same step
 * @param options.annotation Name of the step in the undo button of iD */
export function performMoves(
    context: iD.Context,
    moves: LinkedMoves,
    { action, annotation = t('address_validation.move_annotation') }: { action?: Action; annotation?: string } = {}
) {
    if (!action && !moves.units.length && !moves.rqaPoints.length) return;
    // Without action, another graph with the same data: nothing to send to OSM, and a key for the moves
    _performing.add(context);
    context.perform(action ?? ((graph) => graph.update()), annotation);
    _performing.delete(context);
    keepMoves(context, moves);
}

/** Whether the step of the edits of iD being made has its own moves, not shown yet */
export const areMovesPerformed = (context: iD.Context): boolean => _performing.has(context);

/** Add moves of units to the current step of the edits of iD, which can already have some */
export function addToMoves(context: iD.Context, { units }: LinkedMoves) {
    const before = _movesByGraph.get(context.graph()) ?? joinedMoves([]);
    const startOf = new Map(before.units.map(({ id, from }) => [id, from]));
    const ids = new Set(units.map(({ id }) => id));
    keepMoves(context, {
        units: [
            ...before.units.filter(({ id }) => !ids.has(id)),
            ...units.map((move) => ({ ...move, from: startOf.get(move.id) ?? move.from }))
        ],
        rqaPoints: before.rqaPoints
    });
}

/**
 * Place units with what follows them, as one step of the edits of iD: on a door, to which they are then linked, or else at
 * a location with their own door. A door on a building does not move, which would deform it: they go to it. The addresses
 * of the RQA missing in OSM are added there (see `addressesToAdd`), the first one to the door if there is one, the others
 * on their own node beside, where the units with their number go. On another door, the units are as approximate as it is.
 */
export function placeUnits(context: iD.Context, place: LinkedPlace, loc: Vec2, door?: osmNode) {
    const service = services.addressValidation;
    const own = place.door;
    const target = door ?? (own && !isMovable(context, own) ? own : undefined);
    const isLinked = target || !place.units.some(({ separated }) => separated);
    const added = isLinked ? addressesToAdd(context, place.units, target?.loc ?? loc) : [];
    const unknown = added.find(({ osmTags }) => !osmTags);
    const nodes = unknown || !added.length ? [] : separatedNodes(context, added.map(({ osmTags }) => osmTags!), place.units, {
        loc: target?.loc ?? loc,
        door: target ?? own,
        lot: service.propertyAt(target?.loc ?? loc)
    });
    const [{ units: unitsThere } = place, ...others] = nodes;
    const placeThere = { ...place, units: unitsThere };
    if (target && nodes.length) nodes[0].tags = omit(nodes[0].tags, [ACCURACY_TAG]);

    const actions: Action[] = [];
    if (!target && own && !isSamePoint(own.loc, loc)) actions.push(actionMoveNode(own.id, roundedLoc(loc)));
    actions.push(...addressNodesActions(nodes));

    const moves = joinedMoves([
        target
            ? service.movesTo(placeThere, target.loc, { door: target, separated: false, approximation: approximationOf(target.tags) })
            : service.movesTo(placeThere, loc, { door: own }),
        movesToNodes(others)
    ]);
    performMoves(context, moves, {
        // In a function: iD would animate the move of a node alone, with several steps
        action: actions.length ? (graph) => actions.reduce((edited, action) => action(edited), graph) : undefined,
        annotation: nodes.length ? t('address_validation.add_address_annotation') : undefined
    });
    if (unknown) tellNotAdded(context, unknown.text, unknown.osmTags);
}

/** Tell why an address of the RQA is not added to OSM, when its tags are not known */
function tellNotAdded(context: iD.Context, address: string, osmTags: Tags | null | undefined) {
    showMessage(context, osmTags === null
        ? t('address_validation.address_not_added', { address })
        : t('address_validation.address_api_outdated', { address }));
}

/**
 * Place an RQA point which no unit follows, as one step of the edits of iD: on a door, or else at a location. Its address
 * is added there when OSM does not have it, unless it is postponed or ignored: to this door, unless it already has another
 * one, or on a new node.
 */
export function placeRqaPoint(context: iD.Context, point: PlacedRqaPoint, loc: Vec2, door?: osmNode) {
    const { address, civic, osmTags } = point;
    const to = door?.loc ?? loc;
    const isMissing = civic !== null && !isSetAside(point) && context.connection().isDataLoaded(to)
        && !addressSourcesAround(context, new geoExtent(to))(address).includes('OSM');
    const { 'addr:housenumber': doorNumber, 'addr:street': doorStreet } = door?.tags ?? {};
    const isTaken = Boolean(doorNumber) && (Boolean(doorStreet) || civicOf(doorNumber) !== civic);
    const action = isMissing && osmTags && !isTaken ? addressAction(osmTags, to, door) : undefined;
    performMoves(context, services.addressValidation.movesTo({ units: [], rqaPoints: [point] }, to, { door }), {
        action,
        annotation: t(action ? 'address_validation.add_rqa_address_annotation' : 'address_validation.move_rqa_annotation')
    });
    if (!isMissing || action) return;
    if (isTaken) showMessage(context, t('address_validation.door_has_address', { address: address.text }));
    else tellNotAdded(context, address.text, osmTags);
}

/**
 * Place the units of the lot under a click, or tell why they are not. On their own door, they move with it to the click.
 * @param target What iD has under the mouse
 * @returns false when the click is for the selection: the gestures do not apply, it is out of the lot of the selected units,
 * on a point where nothing can be placed, or there is no cadastre
 */
export function shiftClickLot(context: iD.Context, loc: Vec2, target: TouchTarget | undefined): boolean {
    const service = services.addressValidation;
    if (!isShiftForUnits(context) || service.hasLots() === false || !isInSelectedLot(context, loc)) return false;
    const { type, id } = (target?.properties?.entity ?? target ?? {}) as Partial<OsmEntity>;
    if (context.mode()!.id === 'select' && type === 'node' && !context.selectedIDs().includes(id!)) return false;
    const click = service.lotClick(loc);
    if ('units' in click) {
        const place = linkedPlace(context, click.units);
        const door = doorUnder(context, target ?? {});
        // Already on the door under the mouse, which is larger than its point: they move with it to the exact location
        const isThere = door !== undefined && door.id === place.door?.id && isSamePoint(place.units[0].loc, door.loc);
        placeUnits(context, place, loc, isThere ? undefined : door);
    } else if (target instanceof QAItem || doorUnder(context, target ?? {})) {
        return false;
    } else {
        showMessage(context, t(`address_validation.click.${click.blocker}`));
    }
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

/** Center the map on a location, close enough to see its address */
export function centerOn(context: iD.Context, loc: Vec2) {
    const map = context.map();
    map.centerZoom(loc, map.zoom() < KEPT_ZOOM ? NEXT_UNIT_ZOOM : map.zoom());
    // Drawn at once: centered, the map is only drawn a little later
    map.pan([0, 0]);
}

/** Center the map on the next address to check of the active sector and select its unit: the panel has the button to keep
 * the address as it is */
export function goToNextWarning(context: iD.Context) {
    const { sector, warnings } = services.addressValidation;
    const current = sector.current();
    if (!current) {
        showMessage(context, t('address_validation.no_sector'));
        return;
    }
    if (isSectorComplete(context)) {
        showMessage(context, t('address_validation.sector_done', { sector: current.name }));
        return;
    }
    const left = warningsLeft(context);
    if (!left) {
        const error = warnings.error();
        warnings.load(current);
        showMessage(context, error
            ? t('address_validation.load_failed', { error: error.message })
            : t('address_validation.checks_loading', { sector: current.name }));
        return;
    }
    const warning = warnings.next(left)!;
    goToItem(context, warnedLoc(context, warning)!, warning.unitId);
}

/** Center the map on a location and select the unit or the RQA point with this id, once it is loaded */
export function goToItem(context: iD.Context, loc: Vec2, id: string) {
    context.enter(modeBrowse(context) as any);
    centerOn(context, loc);
    _unitToSelect.set(context, id);
    selectUnitToSelect(context);
}

/** Select the unit or the RQA point of the last place reached, once it is loaded */
function selectUnitToSelect(context: iD.Context) {
    const id = _unitToSelect.get(context);
    if (!id || !services.addressValidation.getError(id)) return;
    context.enter(modeSelectError(context, id, 'addressValidation') as any);
}

/** Mark a warning as checked. When it fails, it stays there and a message tells it. */
export async function checkWarning(context: iD.Context, warning: Warning): Promise<void> {
    try {
        await services.addressValidation.warnings.check(warning);
    } catch (error) {
        showMessage(context, t('address_validation.warning.check_failed', { error: (error as Error).message }));
    }
}

/** Go somewhere in a sector once it is loaded, unless another one is waited for since. A message tells when it fails. */
export async function whenSectorLoaded(context: iD.Context, loading: Promise<void>, go: () => void): Promise<void> {
    _loadingByContext.set(context, loading);
    const isLast = () => _loadingByContext.get(context) === loading;
    try {
        await loading;
    } catch (error) {
        if (isLast()) showMessage(context, t('address_validation.load_failed', { error: (error as Error).message }));
        return;
    }
    if (isLast()) go();
}

/** Center the map on the next unit to align of the sector, and load the place of the one after */
function goToNextToAlign(context: iD.Context) {
    const { sector, loadTilesAround } = services.addressValidation;
    const next = sector.advance();
    if (!next) {
        goToNextWarning(context);
        return;
    }
    centerOn(context, next.loc);
    const upcoming = sector.upcoming();
    if (upcoming) loadTilesAround(upcoming.loc);
}

/** Save the pending points and, without waiting for it, go to the next unit to align, or address to check, of the sector
 * of the map */
function goToNextUnit(context: iD.Context): Promise<void> {
    savePoints(context);
    const loading = services.addressValidation.sector.follow(context.map().center());
    return whenSectorLoaded(context, loading, () => goToNextToAlign(context));
}

/** Go to the first unit to align of another sector of the municipality */
export function goToSector(context: iD.Context, name: string): Promise<void> {
    return whenSectorLoaded(context, services.addressValidation.sector.choose(name), () => goToNextToAlign(context));
}

/**
 * Go to the next unit to align with `+`, of the numeric pad or of the top row.
 * @returns false when the key is for iD: another one, or the gestures do not apply, or `+` of the top row, typed with
 * Shift, when it makes the selected OSM elements larger
 */
export function nextUnitWithKey(context: iD.Context, d3_event: KeyboardEvent): boolean {
    if (d3_event.key !== '+' || !isAligning(context)) return false;
    if (d3_event.shiftKey && !isShiftForUnits(context)) return false;
    d3_event.preventDefault();
    goToNextUnit(context);
    return true;
}

/**
 * Behavior of the moved units (fork) besides the gestures: they are undone and redone with the edits of iD, saved with
 * a shortcut or after these edits, kept until then for the next page, and the page is not left without a warning before.
 * It also loads the sector of the map.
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

    let _isFollowing = false;
    const followMap = throttle(async () => {
        if (_isFollowing || !isAligning(context)) return;
        _isFollowing = true;
        try {
            await services.addressValidation.sector.follow(context.map().center());
        } catch {
            // Tried again at the next drawing of the map
        }
        _isFollowing = false;
    }, SECTOR_DELAY_MS, { edges: ['trailing'] });

    return () => {
        const service = services.addressValidation;
        if (!service) return;

        context.map().on('drawn.address-points', followMap);
        followMap();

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

        service.onChange(() => { selectUnitToSelect(context); });
        service.onChange(() => { keepPendingMoves(context, service); });
        context.on('enter.address-points', () => { _unitToSelect.delete(context); });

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
