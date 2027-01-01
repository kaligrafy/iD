import type { Vec2 } from '../geo/vector';
import type { AddressApi } from './address_api';
import { shapeContains } from './registry_lots';
import type { UnitPosition } from './registry_moves';
import type { Sector } from './registry_types';

/** Unit to align, where it is now */
export interface UnitToAlign {
    id: string;
    loc: Vec2;
}

export interface RegistrySector {
    /** Active sector, null before it is loaded and out of Quebec */
    current(): Sector | null;
    /** Load the sector of a location, unless it is in the area of the current one or the current one is frozen. Rejects, the sector staying the
     * same, when the API refuses or does not answer. */
    follow(loc: Vec2): Promise<void>;
    /** Load another sector of the same municipality. Rejects as `follow`. */
    choose(name: string): Promise<void>;
    /** Whether the active sector stays the same wherever the map goes */
    isFrozen(): boolean;
    /** Keep the active sector wherever the map goes, or follow the map again. Another one can still be chosen. Nothing is
     * frozen without active sector. */
    freeze(isFrozen: boolean): void;
    /** Number of units to align in the sector */
    remaining(): number;
    /** Units to align in the sector, from south to north */
    left(): UnitToAlign[];
    /** Go to the next unit to align, from south to north, then from the south again. The other units of a place come
     * only once none is left elsewhere. null when all are aligned. */
    advance(): UnitToAlign | null;
    /** The unit `advance` would give, without going to it */
    upcoming(): UnitToAlign | null;
    /** Call the handler each time another sector is loaded */
    onChange(handler: () => void): void;
}

/**
 * Active sector of the property registry (borough, former municipality or municipality) and its units to align.
 * @param api Connection to the address API
 * @param positionOf Where a unit is now, undefined when it is not loaded: it is then as the sector tells
 * @param isSetAside Whether a unit was postponed or ignored since the sector is loaded, which does not have the ones set
 * aside before
 */
export function createRegistrySector(
    api: AddressApi,
    positionOf: (id: string) => UnitPosition | undefined,
    isSetAside: (id: string) => boolean
): RegistrySector {
    let _current: Sector | null = null;
    let _isFrozen = false;
    /** Index of the last unit given, -1 before the first one */
    let _last = -1;
    /** Last sector asked for */
    let _loading = Promise.resolve();
    /** Location whose sector is asked for, null without request in progress for a location */
    let _followed: Vec2 | null = null;
    const _handlers: (() => void)[] = [];

    function load(event: string, arg: unknown, followed: Vec2 | null): Promise<void> {
        _followed = followed;
        const loading: Promise<void> = api.request<Sector | null>(event, arg).then((sector) => {
            // Another one was asked for since: it is the one to wait for
            if (loading !== _loading) return _loading;
            _followed = null;
            if (!sector && !_current) return undefined;
            _current = sector;
            _last = -1;
            for (const handler of _handlers) handler();
            return undefined;
        }, (error) => {
            if (loading !== _loading) return _loading;
            _followed = null;
            throw error;
        });
        _loading = loading;
        return loading;
    }

    const isLeft = ([id]: Sector['units'][number]) => positionOf(id)?.aligned !== true && !isSetAside(id);

    function nextIndex(): number | null {
        const units = _current?.units ?? [];
        const last = units[_last];
        let atSamePlace: number | null = null;
        for (let i = 1; i <= units.length; i++) {
            const index = (_last + i) % units.length;
            const unit = units[index];
            if (!isLeft(unit)) continue;
            if (!last || unit[1] !== last[1] || unit[2] !== last[2]) return index;
            atSamePlace ??= index;
        }
        return atSamePlace;
    }

    function unitAt(index: number | null): UnitToAlign | null {
        if (index === null) return null;
        const [id, lon, lat] = _current!.units[index];
        return { id, loc: positionOf(id)?.loc ?? [lon, lat] };
    }

    return {
        current: () => _current,

        async follow(loc) {
            if (_current && (_isFrozen || shapeContains(_current.area, loc))) return;
            if (loc.join() === _followed?.join()) return _loading;
            await load('propertyRegistry.sectorAt', { lon: loc[0], lat: loc[1] }, loc);
        },

        choose: (name) => load(
            'propertyRegistry.sector',
            { municipalityCode: _current!.municipalityCode, name },
            null
        ),

        isFrozen: () => _isFrozen,

        freeze(isFrozen) {
            _isFrozen = isFrozen && _current !== null;
            if (!_isFrozen || !_followed) return;
            // The sector of the location asked for would replace the frozen one
            _followed = null;
            _loading = Promise.resolve();
        },

        remaining: () => (_current?.units ?? []).filter(isLeft).length,

        left: () => (_current?.units ?? []).filter(isLeft).map(([id, lon, lat]) => ({
            id,
            loc: positionOf(id)?.loc ?? [lon, lat]
        })),

        advance() {
            const next = nextIndex();
            _last = next ?? _last;
            return unitAt(next);
        },

        upcoming: () => unitAt(nextIndex()),

        onChange(handler) {
            _handlers.push(handler);
        }
    };
}
