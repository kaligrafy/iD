import type { Vec2 } from '../geo/vector';

/** Answers of the address API about the property registry (rust/backend/src/db/cadastre and
 * rust/backend/src/db/combined/registry_alignment of address_integrator). The lots and their owners are licensed and
 * name people: they stay in memory, and are never written in the edits, the preferences, nor a log. */

/** Lot of the cadastre, compared with the former cadastre, the last one with the owners */
export interface Lot {
    number: string;
    /** Coordinates of a GeoJSON MultiPolygon */
    shape: Vec2[][][];
    /** Names of the owners in the former cadastre */
    owners: string[];
    /** `new`: its number is not in the former cadastre; `gone`: former lot whose number no longer exists */
    state: 'current' | 'new' | 'gone';
}

/** Property registry unit */
export interface RegistryUnit {
    /** `id_provinc` */
    id: string;
    lon: number;
    lat: number;
    /** Whether its point is on its door, null when it was never checked */
    aligned: boolean | null;
    /** Whether its original point is approximate */
    approximate: boolean;
    flats: number | null;
    rentalRooms: number | null;
    /** Spaces which are not flats, e.g. shops */
    otherSpaces: number | null;
    levels: number | null;
    builtYear: number | null;
    /** Area of all the levels of the building */
    levelsAreaM2: number | null;
    landAreaM2: number | null;
    /** In dollars */
    buildingValue: number | null;
    useCode: number | null;
    useDescription: string | null;
    addresses: string[];
}

/** Current RQA addresses with the same point, civic number and street name */
export interface RqaPoint {
    lon: number;
    lat: number;
    /** Civic number, its suffix and street name */
    text: string;
    /** Most frequent category, e.g. `RESI` */
    category: string | null;
}

/** Answer of `propertyRegistry.tile` */
export interface RegistryTile {
    /** null without cadastre in the database of the API */
    lots: Lot[] | null;
    /** Year of the owners of the lots */
    formerYear: number | null;
    units: RegistryUnit[];
    rqaPoints: RqaPoint[];
}

/** Answer of `propertyRegistry.sectorAt` and `propertyRegistry.sector`: a borough, a former municipality, or a whole
 * municipality */
export interface Sector {
    municipalityCode: number;
    name: string;
    /** Names of the other boroughs or former municipalities of the municipality */
    others: string[];
    /** Where the sector stays the active one: its area with a margin (coordinates of a GeoJSON MultiPolygon) */
    area: Vec2[][][];
    /** Units not aligned yet, from south to north: id, longitude and latitude */
    units: [id: string, lon: number, lat: number][];
}
