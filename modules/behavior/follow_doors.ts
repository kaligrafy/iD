import { partition } from 'es-toolkit';

import type { LinkedPlace } from '../core/registry_lots';
import { joinedMoves, type LinkedMoves } from '../core/registry_moves';
import type { Vec2 } from '../geo/vector';
import type { NodeId } from '../osm';
import { services } from '../services';
import { areUnitsShown, keepMoves, showMoves } from './address_points';
import { placesOfDoor, rqaPointsAloneAt } from './registry_links';

/** Modes of iD moving nodes with the mouse */
const MOVING_MODES = new Set(['drag-node', 'move']);

/** Door being moved */
interface FollowedDoor {
    id: NodeId;
    /** Where it was before */
    start: Vec2;
    places: LinkedPlace[];
    /** Moves of the units to where it is */
    moves: LinkedMoves;
}

const movesOf = (doors: FollowedDoor[]) => joinedMoves(doors.map(({ moves }) => moves));

/**
 * Behavior of the property registry units, and of the RQA points alone, while their OSM door is moved with the mouse in iD
 * (fork): they follow it, and are undone with it.
 * @param context The iD application context
 * @returns The behavior, to call once iD is shown
 */
export function behaviorFollowDoors(context: iD.Context) {
    let _doors: FollowedDoor[] = [];
    /** Whether iD has ended the move: it is neither refused, nor cancelled, nor left for another mode */
    let _isEnded = false;

    const isMoved = ({ id, start }: FollowedDoor) => context.hasEntity(id)?.loc.join() !== start.join();

    function start() {
        const mode = context.mode() as any;
        if (!MOVING_MODES.has(mode.id) || !areUnitsShown(context)) return;
        _isEnded = false;
        _doors = (mode.selectedIDs() as NodeId[]).flatMap((id) => {
            const node = context.entity(id);
            const rqaPoints = rqaPointsAloneAt(context, node);
            const places = [...placesOfDoor(context, node), ...(rqaPoints.length ? [{ units: [], rqaPoints }] : [])];
            return places.length ? [{ id, start: node.loc, places, moves: joinedMoves([]) }] : [];
        });
    }

    function follow() {
        if (!_doors.length) return;
        const service = services.addressValidation;
        for (const door of _doors) {
            const node = context.hasEntity(door.id);
            // Merged with another node: the units stay there
            if (!node) continue;
            service.replay(door.moves, 'from');
            const places = isMoved(door) ? door.places : [];
            door.moves = joinedMoves(places.map((place) => service.movesTo(place, node.loc, { door: node })));
        }
        showMoves(context, movesOf(_doors), 'to');
    }

    function stop() {
        if (!_doors.length) return;
        const [moved, back] = partition(_doors, (door) => _isEnded && isMoved(door));
        _doors = [];
        showMoves(context, movesOf(back), 'from');
        // Without moved door, the step of the edits can be an older one, with its own moves
        if (moved.length) keepMoves(context, movesOf(moved));
    }

    return () => {
        if (!services.addressValidation) return;
        context.on('enter.follow-doors', start);
        context.on('exit.follow-doors', stop);
        context.history()
            // Only the last step of a move has a name
            .on('replaced.follow-doors', ({ annotation }) => { _isEnded = Boolean(annotation); })
            .on('change.follow-doors', follow);
    };
}
