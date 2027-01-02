import { uniqBy } from 'es-toolkit';

import type { SourcesOf } from '../behavior/address_sources';
import { t } from '../core/localizer';
import type { PlacedUnit } from '../core/registry_lots';
import { postponedText } from '../core/registry_postponed';
import type { Lot, RegistryAddress, RemovedAddress } from '../core/registry_types';
import type { Line } from './text_placement';

/** Styles of the lots, property registry units and RQA points (fork): colors, sizes in pixels and texts */

/** Zoom from which the texts are written */
export const MIN_DETAIL_ZOOM = 18;

/** Largest number of addresses written at a place, and of owners in a lot */
const MAX_ADDRESSES = 5;
const MAX_OWNERS = 3;

export const LOT = { stroke: '#c69ace', strokeWidth: 2, opacity: 0.6 };
export const GONE_LOT = { ...LOT, dash: '6,4' };

/**
 * Radius of the open middle of the rings, where the imagery and the door are visible. As the widths of the rings, it is
 * a distance on the ground, but at least these pixels, and at most what it is at this zoom.
 */
export const INNER_RADIUS = { meters: 2, minPixels: 2, maxZoom: 22 };
/** Width of the empty space between the ring of an OSM address and the one of the units */
export const RINGS_SPACE = { meters: 0.3, minPixels: 1 };
/** Rings around a point, with their widths. The first one is around the open middle, the next one around this space, and
 * the others are at this distance in pixels (`gap`) from the one of the units. */
export const RINGS = {
    /** Address of OSM, instead of the marker of iD */
    osmAddress: { meters: 0.3, minPixels: 2, stroke: '#ffffff', opacity: 0.6 },
    /** Units to align, with the color of their number of flats */
    toAlign: { meters: 0.8, minPixels: 4, opacity: 1 },
    /** Dots, on units to align or not: see `dotted` */
    approximate: { gap: 1.5, meters: 0.3, minPixels: 3, stroke: '#ffb0b1' },
    /** Building maybe missing from the imagery */
    recent: { gap: 2, meters: 0.2, minPixels: 2, stroke: '#FFFF00', dash: '4,3' },
    selected: { gap: 1.5, meters: 0.3, minPixels: 3, stroke: '#ffffff' },
    /** Aligned units whose address is not in OSM: outside the previous ones */
    notInOsm: { gap: 5, meters: 0.3, minPixels: 3, stroke: '#ff0000', dash: '6,3' },
    /** OSM address without some of the tags of the RQA one: where the previous one would be */
    incomplete: { gap: 5, meters: 0.3, minPixels: 3, stroke: '#ff8c00', dash: '3,3' },
    /** OSM address which is postponed: at the same place */
    toRemove: { gap: 5, meters: 0.3, minPixels: 3, stroke: '#b44dff' },
    /** Address to check: the color of the entities highlighted by iD (20_map.css) */
    toCheck: { gap: 4, meters: 0.6, minPixels: 6, stroke: '#7092ff', opacity: 0.95 }
};
export type RingName = keyof typeof RINGS;
export const MIN_RECENT_YEAR = 2020;
/** Distances between the rings of a point and its texts: the second one when the rings of the neighbours are there,
 * e.g. in a row of houses */
export const TEXT_MARGINS = { near: 4, far: 17 };
/** Line between a unit and its door elsewhere in the lot */
export const DOOR_LINK = { stroke: '#ffffff', strokeWidth: 2, opacity: 0.8 };
/** Line between an address to check and its unit */
export const WARNING_LINK = { stroke: '#ff8c00', strokeWidth: 3, dash: '3,4' };
/** Dot of units on their door, with the color of their number of flats: nothing is left to do there. Once it is saved, it
 * has this opacity, with its texts. It is only shown from this zoom. */
export const ALIGNED_POINT = { radius: 2.5, stroke: '#ffffff', strokeWidth: 1, savedOpacity: 0.5, minZoom: 17 };
export const RQA_POINT = { radius: 3.5, stroke: '#ffffff', strokeWidth: 1, opacity: 0.5 };
/** Cross on a destroyed RQA address, with half its width, and its text */
export const DESTROYED = { radius: 4, stroke: '#ff6b6b', strokeWidth: 2 };
/** The same for an address the RQA removed without telling why */
export const REMOVED = { ...DESTROYED, stroke: '#cccccc' };
/** When an address the RQA removed was still there, e.g. `from 2026-03-01 to 2026-05-01`, or `from …` when it can be
 * older than the versions the API has */
export const removedVersions = ({ firstVersion, lastVersion }: RemovedAddress) => (
    t('address_validation.removed.versions', { first: firstVersion ?? '…', last: lastVersion })
);
/** Where a point is while it is dragged: the center of the cursor (`insert-waypoint.svg`), elsewhere once snapped */
export const DRAGGED_POINT = { radius: 2, fill: '#ff0000', stroke: '#ffffff', strokeWidth: 1, strokeOpacity: 0.5 };
/** Text of the postponed units, and once they are to validate again */
const POSTPONED_COLORS = { postponed: '#cccccc', toValidate: '#ff8c00' };
/** Disc under the number of units at the same place */
export const COUNT = { radius: 8, fill: '#000000' };

export const OWNERS = { color: '#ffd5ff', opacity: 0.5 };
const FLATS_COLORS = ['#1FBCFF', '#00FFF0', '#99FF1C', '#FFC400', '#FF9417'];
const RQA_COLORS: Record<string, string> = {
    AGRI: '#f6ea00',
    COMM: '#ff5900',
    INLE: '#ff00f9',
    INLO: '#8c003f',
    INST: '#00c8a6',
    PARE: '#359800',
    REHE: '#ff2f32',
    REIN: '#0000c8',
    RESI: '#2a598a',
    SACO: '#898989',
    SERV: '#ff7500',
    VILL: '#917aff'
};

/** Use code of the dwellings (CUBF): not written, most of the units have it */
const DWELLING_USE = 1000;

/** Style of a line of dots with this width, and a space as wide between them */
export const dotted = (strokeWidth: number) => ({ dash: `0,${2 * strokeWidth}`, linecap: 'round' });

/** Ring on the map, in pixels: the radius is the one of the center of its line */
export interface PlacedRing {
    radius: number;
    strokeWidth: number;
    outerRadius: number;
}

/** Place each ring around the previous ones, at this scale */
export function placeRings(pixelsPerMeter: number): Record<RingName, PlacedRing> {
    const pixels = ({ meters, minPixels }: { meters: number; minPixels: number }) => Math.max(minPixels, meters * pixelsPerMeter);
    const ringAround = (innerRadius: number, name: RingName): PlacedRing => {
        const strokeWidth = pixels(RINGS[name]);
        return { radius: innerRadius + strokeWidth / 2, strokeWidth, outerRadius: innerRadius + strokeWidth };
    };
    const osmAddress = ringAround(pixels(INNER_RADIUS), 'osmAddress');
    const spaceRadius = osmAddress.outerRadius + pixels(RINGS_SPACE);
    const toAlign = ringAround(spaceRadius, 'toAlign');
    const ringOutside = (name: 'approximate' | 'recent' | 'selected' | 'notInOsm' | 'incomplete' | 'toRemove' | 'toCheck') => (
        ringAround(toAlign.outerRadius + RINGS[name].gap, name)
    );
    return {
        osmAddress,
        toAlign,
        approximate: ringOutside('approximate'),
        recent: ringOutside('recent'),
        selected: ringOutside('selected'),
        notInOsm: ringOutside('notInOsm'),
        incomplete: ringOutside('incomplete'),
        toRemove: ringOutside('toRemove'),
        toCheck: ringOutside('toCheck')
    };
}

/** Color of a unit with this number of flats */
export function unitColor(flats: number | null): string {
    if (!flats) return '#FF59D0';
    return FLATS_COLORS[flats - 1] ?? '#FF1226';
}

/** Color of an RQA point with this category */
export function rqaColor(category: string | null): string {
    return RQA_COLORS[category ?? ''] ?? '#ffffff';
}

/** Order of addresses: by their first number, or unit */
export const byNumber = new Intl.Collator('fr', { numeric: true });

/** Addresses of a place with their sources, once each and by civic number: the first ones, then how many others there
 * are */
export function addressLabels(addresses: RegistryAddress[], sourcesOf: SourcesOf): Line[] {
    const texts = addresses.map((address) => (
        [address.text, sourcesOf(address).join(' ')].filter((part) => part).join(' · ')
    ));
    const sorted = [...new Set(texts)].sort(byNumber.compare);
    const lines = sorted.slice(0, MAX_ADDRESSES);
    if (sorted.length > MAX_ADDRESSES) lines.push(`+${sorted.length - MAX_ADDRESSES}`);
    return lines.map((text) => ({ text, color: '#ffffff' }));
}

/** Texts of a unit besides its addresses, only those which are not the ones of any house */
function detailLabels(unit: PlacedUnit): Line[] {
    const { flats, rentalRooms, otherSpaces, levels, levelsAreaM2, builtYear, buildingValue, landAreaM2 } = unit;
    const lines: Line[] = [];
    const add = (color: string, text: string) => lines.push({ text, color });

    if (unit.useCode !== null && unit.useCode !== DWELLING_USE) {
        add('#fae1ff', [unit.useDescription, unit.useCode].filter((part) => part !== null).join(' | '));
    }
    if (rentalRooms) add('#75c6ff', `${flats ?? 0}+${rentalRooms}`);
    else if (flats && flats > 1) add('#75c6ff', String(flats));
    if (otherSpaces) add('#ffe641', String(otherSpaces));
    if (levels && levels > 1) add('#ffa5ff', String(levels));
    if (levelsAreaM2 !== null) add('#c0ffc6', `${Math.round(levelsAreaM2 / 5) * 5} m² ${builtYear ?? '?'}`);
    else if (buildingValue !== null) add('#c0ffc6', `${buildingValue} $`);
    if (landAreaM2 !== null) add('#c59e9e', `${Math.round(landAreaM2)} m²`);
    if (unit.approximate) add('#ffcbcc', '*');
    return lines;
}

/** Decisions postponing units, once each */
function postponedLabels(units: PlacedUnit[]): Line[] {
    const lines = units.flatMap(({ postponed }) => (postponed ? [{
        text: postponedText(postponed),
        color: postponed.revalidate ? POSTPONED_COLORS.toValidate : POSTPONED_COLORS.postponed
    }] : []));
    return uniqBy(lines, ({ text }) => text);
}

/** Text of the OSM area whose address is accepted for a place, by its name */
export function areaLabels(area: string | undefined): Line[] {
    return area ? [{ text: t('address_validation.address_of_area', { area }), color: '#ffffff' }] : [];
}

/** Texts of the units at the same place: only the addresses, their area, and whether they are postponed, when there are several
 * @param area See `areaLabels` */
export function placeLabels(units: PlacedUnit[], sourcesOf: SourcesOf, area?: string): Line[] {
    const addresses = units.flatMap((unit) => unit.addresses);
    const lines = [...addressLabels(addresses, sourcesOf), ...areaLabels(area), ...postponedLabels(units)];
    return units.length === 1 ? [...lines, ...detailLabels(units[0])] : lines;
}

/**
 * Names of the owners of a lot: the first ones, then how many others there are.
 * @param lot Lot
 * @param formerYear Year of the owners, null when unknown, written for a new lot: they are those of the lots it
 * replaces
 */
export function ownersLabel({ owners, state }: Lot, formerYear: number | null): Line[] {
    const lines = owners.slice(0, MAX_OWNERS);
    if (owners.length > MAX_OWNERS) lines.push(`+${owners.length - MAX_OWNERS}`);
    if (owners.length && state === 'new') lines.push(`(${formerYear ?? '?'})`);
    return lines.map((text) => ({ text, color: OWNERS.color }));
}
