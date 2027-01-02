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

/** Address of a unit or of an RQA point */
export interface RegistryAddress {
    /** The one of an apartment starts with its number: `407 575 Rue A` */
    text: string;
    /** Corrected name of its street, null when it is not a combined street: `text` then has the one of its source */
    street: string | null;
    /** Civic number with its suffix, e.g. `12A`, the first and last ones of a range, none without number */
    civics: string[];
    /** Sources with this address besides OSM: `PR` (property registry), `RQA`, `DGEQ`. None when its street is not a
     * combined one. */
    sources: string[];
}

/** Property registry unit */
export interface RegistryUnit {
    /** `id_provinc` */
    id: string;
    lon: number;
    lat: number;
    /** Whether its point is on its door, null when it was never checked */
    aligned: boolean | null;
    /** Whether it was separated by hand from its OSM door */
    separated: boolean;
    /** Whether its point is approximate */
    approximate: boolean;
    /** Largest distance between its approximate point and the right one, in metres, null when it is not known, undefined with
     * an API older than it */
    maxErrorM?: number | null;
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
    addresses: RegistryAddress[];
    /** Civic number of its addresses with its suffix, e.g. `12A`, null without one, or when they have several */
    civic: string | null;
    /** null when its addresses are not postponed, undefined with an API older than this decision */
    postponed?: Postponed | null;
    /** Reports and notes on its addresses, undefined with an API older than them */
    remarks?: Remark[];
    /** Those of its addresses which are ignored, undefined with an API older than the decision to ignore only one. Once all
     * the ones with a civic number are, `remarks` has it too. */
    ignoredAddresses?: IgnoredAddress[];
}

/** Ignored address of a unit */
export interface IgnoredAddress {
    /** `text` of the address */
    text: string;
    reason: string | null;
}

/** Decision to validate the addresses of a unit, or of an RQA point, again later */
export interface Postponed {
    reason: string | null;
    /** Whether their source changed since, or a year passed: they are to validate again */
    revalidate: boolean;
}

/** Decision taken by hand on the addresses of a door. `report`: to the RQA; `report_mamh`: to the MAMH, which produces the
 * property registry; `ignore`: not an address, in any source; `no_postal_code`: its RQA addresses have no postal code of
 * Canada Post, e.g. a station; `confirm_osm_place`: its OSM nodes are at the right place, even far from its point; `note`: a
 * text only. */
export type DoorDecision = 'postpone' | 'report' | 'report_mamh' | 'ignore' | 'no_postal_code' | 'confirm_osm_place' | 'note';

/** Report, ignored address, address without postal code, confirmed place in OSM or note */
export interface Remark {
    kind: Exclude<DoorDecision, 'postpone'>;
    text: string | null;
}

/** Answer of `propertyRegistry.decide` and `propertyRegistry.undoDecision`: what is then saved on the units and the RQA
 * addresses of the door, by id, without the ones having nothing */
export interface SavedDecisions {
    units: Record<string, { postponed: Postponed | null; remarks: Remark[]; ignoredAddresses?: IgnoredAddress[] }>;
    rqa: Record<string, Remark[]>;
    /** Undefined with an API older than the postponed RQA addresses */
    rqa_postponed?: Record<string, Postponed>;
}

/** What was at the point of an RQA address when it was placed there by hand */
export interface RqaLink {
    /** Property registry unit it follows, null when it was placed alone: the registry does not have the building yet */
    unitId: string | null;
    /** Number of their lot, null outside any lot */
    lot: string | null;
    /** Door, null without one in OSM, or when its node was not sent to OSM yet */
    osmNodeId: number | null;
}

/** Current RQA addresses with the same point, civic number and street name */
export interface RqaPoint {
    /** `identifiant_unique_adresse` of the addresses, sorted */
    ids: string[];
    lon: number;
    lat: number;
    /** Civic number with its suffix, e.g. `12A` */
    civic: string | null;
    address: RegistryAddress;
    /** Most frequent category, e.g. `RESI` */
    category: string | null;
    /** Number of distinct unit numbers of the addresses, undefined with an API older than it */
    unitCount?: number;
    /** Numbers of the lots the RQA gives to the addresses: their point can be in another lot */
    declaredLots: string[];
    /** For a point placed by hand, null at the point of the RQA */
    link: RqaLink | null;
    /** Tags of its address when it is added to OSM, null when they are not all known: its street is not a combined one, or
     * its postal code or its city is to choose. Without postal code once it is decided that it has none. Undefined with an API older than this module. */
    osmTags?: Record<string, string> | null;
    /** null when its addresses are not postponed, undefined with an API older than this decision */
    postponed?: Postponed | null;
    /** Reports and notes on its addresses, undefined with an API older than them */
    remarks?: Remark[];
}

/** RQA addresses with the same point, civic number and street name, whose building was destroyed: the RQA no longer has
 * them elsewhere. It only keeps the ones destroyed in the last year. */
export interface DestroyedAddress {
    /** First `identifiant_unique_adresse` of the addresses */
    id: string;
    lon: number;
    lat: number;
    /** Civic number and street name in the RQA */
    text: string;
    /** e.g. `2026-01-31` */
    destroyedOn: string;
}

/** RQA addresses with the same last known point, civic number and street name, missing from the latest version of the RQA */
export interface RemovedAddress {
    /** First `identifiant_unique_adresse` of the addresses */
    id: string;
    lon: number;
    lat: number;
    /** Civic number and street name in the RQA */
    text: string;
    /** First version of the RQA with them, e.g. `2026-03-01`, null for the oldest one the API has: they can be older */
    firstVersion: string | null;
    /** Last version with them */
    lastVersion: string;
    /** null when the RQA removed them without telling why, as most of them */
    destroyedOn: string | null;
}

/** Answer of `propertyRegistry.tile` */
export interface RegistryTile {
    /** null without cadastre in the database of the API */
    lots: Lot[] | null;
    /** Year of the owners of the lots */
    formerYear: number | null;
    units: RegistryUnit[];
    rqaPoints: RqaPoint[];
    /** Undefined with an API older than this module */
    destroyedAddresses?: DestroyedAddress[];
    /** Undefined with an API older than this property */
    removedAddresses?: RemovedAddress[];
}

/** RQA address with the values of its columns, null when they are empty */
export interface RqaDetails {
    /** `identifiant_unique_adresse` */
    id: string;
    /** Civic number with its suffix, e.g. `12A` */
    civic: string | null;
    street: string | null;
    unitType: string | null;
    unitNumber: string | null;
    postalCode: string | null;
    municipality: string | null;
    borough: string | null;
    state: string | null;
    category: string | null;
    useCode: string | null;
    /** Number of units of the building */
    unitCount: number | null;
    /** How its point was placed */
    positioning: string | null;
    characteristic: string | null;
    /** Numbers of its lots, e.g. `1234567,2345678` */
    lots: string | null;
    /** `matricule_unite_evaluation` */
    assessmentId: string | null;
    /** e.g. `2026-01-31` */
    createdOn: string | null;
    modifiedOn: string | null;
}

/** What changed in an RQA address from a version of the RQA to the next one */
export interface RqaChange {
    /** e.g. `2026-03-01` */
    version: string;
    /** Civic number and street name in the RQA */
    address: string;
    /** `absent` from this version, `returned` in it, `added` in it, or the value which changed */
    kind: 'absent' | 'returned' | 'added' | 'end_date' | 'civic_number' | 'unit' | 'street' | 'postal_code' | 'municipality' | 'lot' | 'point';
    oldValue: string | null;
    /** Distance in metres for a moved point, without old value */
    newValue: string | null;
}

/** DGEQ address */
export interface DgeqDetails {
    id: number;
    /** Civic number with its suffix, e.g. `12A` */
    civic: string;
    unitNumber: string | null;
    postalCode: string | null;
    /** Code of its category, null for most of the addresses */
    category: string | null;
    categoryDescription: string | null;
    /** e.g. `2026-01-31` */
    modifiedOn: string | null;
}

/** Answer of `propertyRegistry.addressDetails`, by civic number and unit */
export interface AddressDetails {
    rqa: RqaDetails[];
    /** By version, undefined with an API older than this property */
    rqaChanges?: RqaChange[];
    dgeq: DgeqDetails[];
}

/** Address of a sector to check by hand, with the unit it is about (answer of `propertyRegistry.warnings`) */
export interface Warning {
    /** `other_lot`: the lot of the address has no unit with its number, and another lot near it has one */
    kind: 'other_lot';
    source: 'rqa' | 'osm';
    /** Those of the RQA addresses, as in `RqaPoint`, or the one of the OSM node, e.g. `node/123` */
    ids: string[];
    lon: number;
    lat: number;
    /** Civic number and street name */
    text: string;
    /** Nearest unit with this number and street */
    unitId: string;
}

/** Address of a sector left to process (answer of `propertyRegistry.addressesToProcess`) */
export interface AddressToProcess {
    /** null for an RQA address without unit */
    unitId: string | null;
    /** null for most of the addresses of a unit */
    rqaId: string | null;
    lon: number;
    lat: number;
    /** `not_in_osm`: neither in OSM nor reported; `to_complete`: without some address tags in OSM; `to_remove`: postponed and
     * still in OSM; `to_correct_in_osm`: too far or several times in OSM, or on another section of its street; `to_validate`: the
     * sources differ, or only one has it */
    problem: 'not_in_osm' | 'to_complete' | 'to_remove' | 'to_correct_in_osm' | 'to_validate';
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
