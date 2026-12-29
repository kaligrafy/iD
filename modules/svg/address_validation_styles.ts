import type { SourcesOf } from '../behavior/address_sources';
import type { PlacedUnit } from '../core/registry_lots';
import type { Lot, RegistryAddress } from '../core/registry_types';
import type { Line } from './text_placement';

/** Styles of the lots, property registry units and RQA points (fork): colors, sizes in pixels and texts */

/** Zoom from which the texts are written */
export const MIN_DETAIL_ZOOM = 18;

/** Largest number of addresses written at a place, and of owners in a lot */
const MAX_ADDRESSES = 5;
const MAX_OWNERS = 3;

export const LOT = { stroke: '#c69ace', strokeWidth: 2 };
export const GONE_LOT = { ...LOT, dash: '6,4' };

/** The rings are what is left to do: an aligned unit is only a dot */
export const TO_ALIGN = { radius: 10, strokeWidth: 4 };
export const ALIGNED = { radius: 3.5, stroke: '#ffffff', strokeWidth: 1, opacity: 0.5 };
export const APPROXIMATE = { radius: 11.5, stroke: '#ffb0b1', strokeWidth: 3 };
/** Line between a unit and its door elsewhere in the lot */
export const DOOR_LINK = { stroke: '#ffffff', strokeWidth: 2, opacity: 0.8 };
/** Line between an address to check and its unit */
export const WARNING_LINK = { stroke: '#ff8c00', strokeWidth: 3, dash: '3,4' };
/** Ring around an address to check: the color of the entities highlighted by iD (20_map.css) */
export const TO_CHECK = { radius: 19, stroke: '#7092ff', strokeWidth: 6, opacity: 0.95 };
/** Building maybe missing from the imagery */
export const RECENT = { radius: 15, stroke: '#FFFF00', strokeWidth: 2, dash: '4,3' };
export const MIN_RECENT_YEAR = 2020;
export const RQA_POINT = { radius: 3.5, stroke: '#ffffff', strokeWidth: 1, opacity: 0.5 };
export const SELECTED = { radius: 15, stroke: '#ffffff', strokeWidth: 3 };
/** Disc under the number of units at the same place */
export const COUNT = { radius: 8, fill: '#000000' };

const OWNER_COLOR = '#ffd5ff';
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

/** Texts of the units at the same place: only the addresses when there are several */
export function placeLabels(units: PlacedUnit[], sourcesOf: SourcesOf): Line[] {
    const addresses = addressLabels(units.flatMap((unit) => unit.addresses), sourcesOf);
    return units.length === 1 ? [...addresses, ...detailLabels(units[0])] : addresses;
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
    return lines.map((text) => ({ text, color: OWNER_COLOR }));
}
