import { compact, omit, partition, unionBy, uniq, uniqBy } from 'es-toolkit';

import { actionChangeTags } from '../actions/change_tags';
import { actionDeleteNode } from '../actions/delete_node';
import { actionMoveNode } from '../actions/move_node';
import type { Action } from '../core/history';
import { t } from '../core/localizer';
import { accuracyTags, ACCURACY_TAG, approximationOf } from '../core/registry_approximation';
import { roundedLoc } from '../core/registry_doors';
import { lotExtent, shapeContains, type LinkedPlace, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import { joinedMoves } from '../core/registry_moves';
import { isSetAside } from '../core/registry_postponed';
import type { Lot, RegistryAddress } from '../core/registry_types';
import { geoExtent, geoSphericalDistance } from '../geo';
import type { Vec2 } from '../geo/vector';
import { modeSelect } from '../modes/select';
import type { OsmEntity, osmNode } from '../osm';
import { sortedHouseNumbers } from '../osm/house_numbers';
import { services } from '../services';
import { utilOldestID } from '../util';
import { buildingsWith } from './address_areas';
import { addressNodesActions, movesToNodes, separatedNodes, type AddressNode, type AddressPlace } from './address_nodes';
import { performMoves } from './address_points';
import { addressSourcesAround, hasOneOf, isAmong, MAX_DISTANCE_M, osmKeys, type SourcesOf } from './address_sources';
import { isOsmPlaceConfirmed } from './decisions';
import { addressAction, addressesElsewhere, rqaAddressesOf, type RqaAddress } from './missing_address';
import { doorAt, doorsIn, isAddressDoor, isMovable, isOsmLoadedIn, linkedPlace, placeDoor, placesOfDoor, rqaPointsAloneAt } from './registry_links';

/** Addresses of a lot on one OSM node, or each one on its own (fork). The same edits for suffixes, for units and for civic
 * numbers: only what is done by default when units are put on their door differs (see `placeUnits`). */

/** What makes addresses different, to name them: `addresses` when they differ in several ways */
export type AddressKind = 'suffixes' | 'units' | 'numbers' | 'addresses';

/** Largest number of units put on their own node: the ones of a larger building share its entrances (chosen by us) */
const MAX_UNIT_DOORS = 10;

/** Largest distance from a node to the next one of a group, in metres (chosen by us): more than the one between the nodes
 * made by separating addresses (`SPACING_M` of `address_nodes.ts`), and less than between the doors of two row houses */
const GROUP_DISTANCE_M = 1.5;

/** Tags of an address telling which part of it a node is */
const PART_TAGS = ['addr:housenumber', 'addr:flats', 'addr:unit', 'addr:door', 'addr:floor'];

/** Address of the RQA to add to a node, with all its tags */
export interface MissingAddress extends RqaAddress {
    osmTags: Tags;
    /** What has it in OSM: a building, which gives it to the node, or only another area around, e.g. a park, which keeps it */
    areaKind?: 'building' | 'area';
    /** Tags of the address of this building which are not the ones of the RQA: without `rqa` when it does not have them */
    differences?: { key: string; building: string; rqa?: string }[];
}

/** What can be done with the OSM addresses of a lot */
export interface AddressChoices {
    lot: Lot;
    /** Node to separate, undefined without any at the place of the units */
    node?: osmNode;
    /** Units at the same place: the ones of this node, or else the ones of the lot, elsewhere */
    units: PlacedUnit[];
    /** Whether the units are the ones of this node, or there is no node */
    areUnitsHere: boolean;
    /** Addresses that the RQA has there and that no OSM node has */
    missing: MissingAddress[];
    /** OSM buildings with some of the missing addresses */
    buildings: OsmEntity[];
    /** Other addresses of the units, which neither the RQA nor OSM has around: only when nothing else can be separated */
    elsewhere: { text: string; osmTags: Tags }[];
    /** RQA points of the missing addresses which are not the ones of the units, e.g. on another street: each follows its node */
    alone: PlacedRqaPoint[];
    /** Whether a single address is missing, without any on the node */
    isCreation: boolean;
    /** What can be put on distinct nodes */
    separate?: AddressKind;
    /** Number of nodes for the units, when they are what can be separated */
    unitDoorCount: number;
    /** What can be put on a single node: the addresses close to each other, or the selected nodes */
    group?: AddressKind;
    /** Whether they cannot be on a single node only because their postal codes differ */
    hasOtherPostcode: boolean;
    /** Nodes to group */
    grouped: osmNode[];
    /** Missing addresses to group with them: none when their units are farther */
    groupedMissing: AddressChoices['missing'];
}

const numbersOf = (tags: Tags) => compact((tags['addr:housenumber'] ?? '').split(';').map((number) => number.trim()));

/** Kind of the differences between civic numbers, the ones written several times being the ones of units */
function kindOf(numbers: string[]): AddressKind {
    const distinct = uniq(numbers);
    if (distinct.length === 1) return 'units';
    const bases = uniq(distinct.map((number) => Number.parseInt(number, 10)));
    if (distinct.length < numbers.length || (bases.length > 1 && bases.length < distinct.length)) return 'addresses';
    return bases.length === 1 ? 'suffixes' : 'numbers';
}

const tagsWhere = (tags: Tags, isKept: (key: string) => boolean): Tags => Object.fromEntries(
    Object.entries(tags).filter(([key]) => isKept(key))
);
const addressTags = (tags: Tags): Tags => tagsWhere(tags, (key) => key.startsWith('addr:'));
/** Tags of an address which are not written on the nodes: the province is known by its boundary */
const PROVINCE_TAGS = ['addr:province', 'addr:state'];
/** Tags of the place of an address, e.g. its street and its city */
const placeTags = (tags: Tags): Tags => tagsWhere(addressTags(tags), (key) => !PART_TAGS.includes(key));

/** All the numbers of addresses, once each and in their order, as in `addr:housenumber` */
const joinedNumbers = (addresses: Tags[]) => sortedHouseNumbers(uniq(addresses.flatMap(numbersOf))).join(';');

/** Whether several addresses can be on the same node: none has a street, a city, etc. that another one contradicts, and
 * OSM accepts a value with all their numbers */
function canBeGrouped(context: iD.Context, addresses: Tags[]): boolean {
    const values = uniqBy(addresses.flatMap((tags) => Object.entries(placeTags(tags))), (tag) => tag.join('='));
    return addresses.length > 1
        && uniqBy(values, ([key]) => key).length === values.length
        && joinedNumbers(addresses).length <= context.maxCharsForTagValue();
}

/** Doors around a location, each one close to it or to another one of them */
function doorsNear(loc: Vec2, doors: osmNode[]): osmNode[] {
    const near: osmNode[] = [];
    let left = doors;
    for (let locs = [loc]; locs.length;) {
        const [found, others] = partition(left, (door) => locs.some((other) => geoSphericalDistance(door.loc, other) <= GROUP_DISTANCE_M));
        near.push(...found);
        left = others;
        locs = found.map((door) => door.loc);
    }
    return near;
}

/** Whether only their postal codes prevent several addresses from being on the same node */
function differByPostcode(context: iD.Context, addresses: Tags[]): boolean {
    const withoutPostcode = addresses.map((tags) => tagsWhere(tags, (key) => key !== 'addr:postcode'));
    return !canBeGrouped(context, addresses) && canBeGrouped(context, withoutPostcode);
}

/** Whether units are on their door and follow it, neither postponed nor ignored */
const areOnDoor = (units: PlacedUnit[]) => (
    units.length > 0 && units.every((unit) => unit.aligned && !unit.separated && !isSetAside(unit))
);

/** Addresses of units which are in the RQA and not in OSM, with all their tags. None before the units are on their door,
 * nor when they are postponed, ignored or separated from OSM.
 * @param options Where OSM can have them, see `addressSourcesAround` */
function missingAddresses(context: iD.Context, units: PlacedUnit[], options: { withPois?: boolean; withAreas?: boolean }): AddressChoices['missing'] {
    if (!areOnDoor(units)) return [];
    return rqaAddressesOf(units, addressSourcesAround(context, new geoExtent(units[0].loc), options))
        .filter((address): address is MissingAddress => !address.isInOsm && Boolean(address.osmTags));
}

const registryAddressOf = ({ civic, street, text }: RqaAddress): RegistryAddress => ({ civics: [civic], street, text, sources: [] });

/** Whether an OSM element has an address, among others or not */
const hasAddress = ({ tags }: Pick<OsmEntity, 'tags'>, address: RqaAddress) => hasOneOf(tags, [registryAddressOf(address)]);

/** Addresses that no OSM node has, with what has them: the ones of a building have its other address tags too, e.g.
 * `addr:flats` when it is its only address, without the province */
function onAreas(addresses: MissingAddress[], buildings: OsmEntity[], sourcesOf: SourcesOf): MissingAddress[] {
    return addresses.map((address) => {
        const building = buildings.find((entity) => hasAddress(entity, address));
        if (!building) return sourcesOf(registryAddressOf(address)).includes('OSM') ? { ...address, areaKind: 'area' } : address;
        const numbers = numbersOf(building.tags);
        const number = numbers.find((other) => hasAddress({ tags: { ...building.tags, 'addr:housenumber': other } }, address))!;
        const tags = tagsWhere(
            { ...(numbers.length > 1 ? placeTags(building.tags) : addressTags(building.tags)), 'addr:housenumber': number },
            (key) => !PROVINCE_TAGS.includes(key)
        );
        const differences = Object.entries(tags).filter(([key, value]) => value !== address.osmTags[key])
            .map(([key, value]) => ({ key, building: value, rqa: address.osmTags[key] as string | undefined }));
        return { ...address, osmTags: { ...tags, ...address.osmTags }, areaKind: 'building', differences };
    });
}

/** What to check before the address of a building goes to a node: its tags that the RQA has otherwise, or does not have */
export function buildingWarnings({ missing }: AddressChoices): string[] {
    return missing.flatMap(({ text, differences = [] }) => differences.map(({ key, building, rqa }) => (
        rqa === undefined
            ? t('address_validation.groups.not_in_rqa', { address: text, key, building })
            : t('address_validation.groups.differs', { address: text, key, building, rqa })
    )));
}

/** Edits removing from buildings the addresses given to nodes: the other numbers of a building stay */
export function buildingActions({ buildings, missing }: AddressChoices): Action[] {
    return buildings.map(({ id, tags }) => {
        const left = numbersOf(tags).filter((number) => !isAmong({ ...tags, 'addr:housenumber': number }, missing.map(registryAddressOf)));
        return actionChangeTags(id, left.length ? { ...tags, 'addr:housenumber': left.join(';') } : withoutAddress(tags));
    });
}

/** Addresses of units to put on their own node while neither the RQA nor OSM has them around: none once the place of their
 * OSM nodes is confirmed, which can be anywhere */
function missingElsewhere(context: iD.Context, units: PlacedUnit[]): AddressChoices['elsewhere'] {
    if (!areOnDoor(units) || isOsmPlaceConfirmed({ units, rqaPoints: [] })) return [];
    return addressesElsewhere(units, addressSourcesAround(context, new geoExtent(units[0].loc)));
}

/** RQA points at a node which follow no unit and whose address is missing in OSM, e.g. on the other street of a corner lot */
function missingAlone(context: iD.Context, node: osmNode): (PlacedRqaPoint & { civic: string; osmTags: Tags })[] {
    const sourcesOf = addressSourcesAround(context, new geoExtent(node.loc));
    return rqaPointsAloneAt(context, node).filter((point): point is PlacedRqaPoint & { civic: string; osmTags: Tags } => (
        Boolean(point.civic && point.osmTags) && !isSetAside(point) && !sourcesOf(point.address).includes('OSM')
    ));
}

/** Number of nodes on which the units of the only address of a node can be put: 1 when they cannot, or already are */
function unitDoorsOf(context: iD.Context, node: osmNode, units: PlacedUnit[]): number {
    const extent = new geoExtent(node.loc).padByMeters(MAX_DISTANCE_M);
    const [key] = osmKeys(node.tags);
    const doors = doorsIn(context, extent).filter(({ tags }) => osmKeys(tags).includes(key));
    if (!key || doors.length > 1 || !units.length) return 1;
    const known = rqaAddressesOf(units, () => []);
    return known.find(({ osmTags }) => osmTags && osmKeys(osmTags).includes(key))?.unitDoorCount ?? 1;
}

/**
 * What can be done with the OSM addresses of units at the same place, or of selected nodes (fork).
 * @param context The iD application context
 * @param selected Selected nodes: with several ones, only them can be grouped. The doors with an address count, and a
 * single entrance.
 * @param placeUnits Units at the same place, when they are what is selected
 * @returns Undefined when nothing can be done: without cadastre too
 */
export function addressChoices(context: iD.Context, selected: osmNode[], placeUnits: PlacedUnit[] = []): AddressChoices | undefined {
    const service = services.addressValidation;
    const [place] = [...selected, ...placeUnits];
    const lot = place && service.propertyAt(place.loc);
    if (!lot || !isOsmLoadedIn(context, lot, place.loc, MAX_DISTANCE_M)) return undefined;
    if (selected.length > 1) {
        const grouped = selected.filter((node) => isAddressDoor(context, node));
        if (!grouped.every(({ loc }) => shapeContains(lot.shape, loc))) return undefined;
        const addresses = grouped.map(({ tags }) => tags);
        const group = canBeGrouped(context, addresses) ? kindOf(addresses.flatMap(numbersOf)) : undefined;
        const hasOtherPostcode = differByPostcode(context, addresses);
        return group || hasOtherPostcode
            ? { lot, units: [], areUnitsHere: false, missing: [], buildings: [], elsewhere: [], alone: [], isCreation: false, unitDoorCount: 1, group, hasOtherPostcode, grouped, groupedMissing: [] }
            : undefined;
    }

    const node = selected[0] ?? placeDoor(context, placeUnits);
    const ownUnits = node ? placesOfDoor(context, node).flatMap(({ units }) => units) : placeUnits;
    // An address of the lot which is not the one of its units, e.g. a suffix
    const lotUnits = ownUnits.length ? ownUnits : service.lotPlace(place.loc)?.units ?? [];
    const own = node ? numbersOf(node.tags) : [];
    // A node for these units has no address yet: it can have the one of their building and, on an entrance, of an area around
    const isToFill = !own.length && ownUnits.length > 0;
    // Without door, an address which is only on a point of interest, e.g. a shop, is missing too
    const notOnNodes = missingAddresses(context, lotUnits, { withPois: Boolean(node), withAreas: !isToFill });
    const buildings = isToFill ? buildingsWith(context, place.loc, notOnNodes.map(registryAddressOf)) : [];
    const missingOfUnits = onAreas(notOnNodes, buildings, addressSourcesAround(context, new geoExtent(place.loc), { withPois: Boolean(node) }))
        .filter(({ areaKind }) => node || areaKind !== 'area');
    // The ones of units elsewhere are made first
    const alone = node && own.length && (ownUnits.length || !missingOfUnits.length)
        ? missingAlone(context, node).filter(({ address }) => missingOfUnits.every(({ text }) => text !== address.text))
        : [];
    const units = alone.length ? ownUnits : lotUnits;
    const missing = [...missingOfUnits, ...uniqBy(alone, ({ address }) => address.text).map(({ civic, address, osmTags }) => (
        { civic, street: address.street, text: address.text, osmTags, unitDoorCount: 1, isInOsm: false }
    ))];
    const numbers = [...own, ...missing.map(({ civic }) => civic)];
    const isAlone = numbers.length === 1;
    const unitDoorCount = isAlone ? (missing[0]?.unitDoorCount ?? unitDoorsOf(context, node!, units)) : 1;
    const hasUnitDoors = unitDoorCount > 1 && unitDoorCount <= MAX_UNIT_DOORS;
    const elsewhere = numbers.length > 1 || alone.length || hasUnitDoors ? [] : missingElsewhere(context, units);
    if (!numbers.length && !elsewhere.length) return undefined;

    const areUnitsHere = !node || ownUnits.length > 0 || alone.length > 0;
    const grouped = doorsNear((node ?? units[0]).loc, doorsIn(context, lotExtent(lot))
        .filter((door) => isAddressDoor(context, door) && shapeContains(lot.shape, door.loc)));
    const areUnitsNear = areUnitsHere || units.some(({ loc }) => doorsNear(loc, grouped).length > 0);
    const groupedMissing = areUnitsNear ? missingOfUnits : [];
    const addresses = [...grouped.map(({ tags }) => tags), ...groupedMissing.map(({ osmTags }) => osmTags)];
    const isGroup = canBeGrouped(context, addresses);
    const choices: AddressChoices = {
        lot,
        node,
        units,
        areUnitsHere,
        missing,
        buildings,
        elsewhere,
        alone,
        isCreation: isAlone && missing.length === 1,
        separate: alone.length || elsewhere.length ? 'addresses' : hasUnitDoors || !isAlone ? kindOf(numbers) : undefined,
        unitDoorCount,
        group: isGroup ? kindOf(addresses.flatMap(numbersOf)) : undefined,
        hasOtherPostcode: differByPostcode(context, addresses),
        grouped,
        groupedMissing
    };
    return choices.isCreation || choices.separate || choices.group || choices.hasOtherPostcode ? choices : undefined;
}

/**
 * Creation of the OSM address of an RQA point which follows no unit, e.g. the one of a house to build (fork).
 * @param context The iD application context
 * @param point The RQA point, alone at its place
 * @returns Undefined when its address is already in OSM around, other than on a building, postponed, ignored or without number, when the door there has
 * another address, and when it is not known: without cadastre or before the OSM data is loaded
 */
export function rqaPointChoices(context: iD.Context, point: PlacedRqaPoint): AddressChoices | undefined {
    const { loc, civic, address, osmTags } = point;
    const lot = services.addressValidation.propertyAt(loc);
    if (!civic || !osmTags || isSetAside(point) || !lot || !isOsmLoadedIn(context, lot, loc, MAX_DISTANCE_M)) return undefined;
    const node = doorAt(context, loc);
    const buildings = buildingsWith(context, loc, [address]);
    const sourcesOf = addressSourcesAround(context, new geoExtent(loc), { withAreas: !buildings.length });
    if (node?.tags['addr:housenumber'] || sourcesOf(address).includes('OSM')) return undefined;
    return {
        lot,
        node,
        units: [],
        areUnitsHere: true,
        missing: onAreas([{ civic, street: address.street, text: address.text, osmTags, unitDoorCount: 1, isInOsm: false }], buildings, sourcesOf),
        buildings,
        elsewhere: [],
        alone: [point],
        isCreation: true,
        unitDoorCount: 1,
        hasOtherPostcode: false,
        grouped: [],
        groupedMissing: []
    };
}

/** Perform edits of OSM as one step with the moves of the units, then select a node: this one, or the one made where these
 * units are, or else at this location */
function performAndSelect(
    context: iD.Context,
    { actions, moves, annotation, node, units, loc }: {
        actions: Action[];
        moves: Parameters<typeof performMoves>[1];
        annotation: string;
        node?: osmNode;
        units: PlacedUnit[];
        loc?: Vec2;
    }
) {
    performMoves(context, moves, { action: (graph) => actions.reduce((edited, action) => action(edited), graph), annotation });
    const id = node?.id ?? (units.length ? placeDoor(context, services.addressValidation.getError(units[0].id)!.units)?.id : undefined)
        ?? (loc && doorAt(context, loc)?.id);
    if (id) context.enter(modeSelect(context, [id]));
}

/** Nodes of the addresses at the place of units (see `separatedNodes`), then of the ones elsewhere beside them: never at this
 * place, which would take the units with them when they are put in theirs */
function nodesOfUnits(
    context: iD.Context,
    { addresses, elsewhere }: { addresses: Tags[]; elsewhere: Tags[] },
    units: PlacedUnit[],
    place: AddressPlace,
    taken?: Vec2[]
): AddressNode[] {
    if (addresses.length) return separatedNodes(context, [...addresses, ...elsewhere], units, place, taken);
    return elsewhere.length ? separatedNodes(context, [{}, ...elsewhere], units, place, taken).slice(1) : [];
}

/** Put addresses on their own nodes: the ones of the selected node beside it, and the missing ones with them, or where
 * their units are when it is elsewhere */
function putOnNodes(
    context: iD.Context,
    choices: AddressChoices,
    { own = [], missing, elsewhere = [] }: { own?: Tags[]; missing: Tags[]; elsewhere?: Tags[] },
    annotation: string
) {
    const { lot, node, units, areUnitsHere, alone } = choices;
    const unitsPlace = { loc: units[0]?.loc, door: units.length ? placeDoor(context, units) : undefined, lot };
    const here = [...own, ...missing];
    const nodes = areUnitsHere
        ? nodesOfUnits(context, { addresses: here, elsewhere }, units, node ? { loc: node.loc, door: node, lot } : unitsPlace)
        : separatedNodes(context, own, [], { loc: node!.loc, door: node, lot });
    if (!areUnitsHere) {
        nodes.push(...nodesOfUnits(context, { addresses: missing, elsewhere }, units, unitsPlace, nodes.map(({ loc }) => loc)));
    }
    const aloneMoves = alone.flatMap((point) => {
        const target = nodes.find(({ tags }) => isAmong(tags, [point.address]));
        return target ? [services.addressValidation.movesTo({ units: [], rqaPoints: [point] }, target.loc)] : [];
    });
    performAndSelect(context, {
        actions: [...addressNodesActions(nodes), ...buildingActions(choices)],
        // The units of the first address are already on its node, or where it is made
        moves: joinedMoves([movesToNodes(here.length ? nodes.slice(1) : nodes), ...aloneMoves]),
        annotation,
        node,
        units,
        loc: nodes[0].loc
    });
}

/** Add the only missing address to OSM: to the entrance of the units, or on a node where they are. The same where an RQA
 * point without unit is, which does not move. */
export function createAddress(context: iD.Context, choices: AddressChoices) {
    const { node, units, missing, alone: [point] } = choices;
    const annotation = t('address_validation.groups.create.annotation');
    if (units.length) {
        putOnNodes(context, choices, { missing: missing.map(({ osmTags }) => osmTags) }, annotation);
        return;
    }
    performAndSelect(context, {
        actions: [addressAction(missing[0].osmTags, point.loc, node), ...buildingActions(choices)],
        moves: { units: [], rqaPoints: [] },
        annotation,
        node,
        units,
        loc: point.loc
    });
}

/**
 * Put each address of the selected node, or of the units, on its own node, with the ones missing in OSM, in one step to
 * undo. The node stays where it is with its first number and its other tags. The units of an address on several nodes are
 * not written: these nodes have the same tags.
 */
export function separateAddresses(context: iD.Context, choices: AddressChoices) {
    const { node, separate, unitDoorCount } = choices;
    const own = node ? numbersOf(node.tags).map((number) => ({ ...placeTags(node.tags), 'addr:housenumber': number })) : [];
    const missing = choices.missing.map(({ osmTags }) => osmTags);
    const annotation = t(`address_validation.groups.separate.annotation.${separate}`);
    const onUnits = (addresses: Tags[]) => (
        separate === 'units' ? addresses.flatMap((tags) => Array.from({ length: unitDoorCount }, () => tags)) : addresses
    );
    const elsewhere = choices.elsewhere.map(({ osmTags }) => osmTags);
    putOnNodes(context, choices, { own: onUnits(own), missing: onUnits(missing), elsewhere }, annotation);
}

const isEntrance = ({ tags }: osmNode) => Boolean(tags.entrance || tags['routing:entrance']);

/** Node which keeps the addresses grouped: an entrance or the corner of a building, which do not move, the main one first,
 * or else the oldest one */
function keptNode(context: iD.Context, nodes: osmNode[]): { node?: osmNode; isFixed: boolean } {
    const fixed = nodes.filter((node) => isEntrance(node) || !isMovable(context, node));
    const main = fixed.find(({ tags }) => tags['routing:entrance'] === 'main') ?? fixed.find(({ tags }) => tags.entrance === 'main');
    const oldest = utilOldestID((fixed.length ? fixed : nodes).map(({ id }) => id));
    return { node: main ?? nodes.find(({ id }) => id === oldest), isFixed: fixed.length > 0 };
}

const centerOf = (locs: Vec2[]): Vec2 => roundedLoc([0, 1].map((axis) => (
    locs.reduce((sum, loc) => sum + loc[axis], 0) / locs.length
)) as Vec2);

/** Without the tags of its address, nor the one of its accuracy */
export const withoutAddress = (tags: Tags): Tags => tagsWhere(tags, (key) => !key.startsWith('addr:') && key !== ACCURACY_TAG);

/** Whether a node stays once it has no address: an entrance, a corner of a building or a member of a relation */
export function staysWithoutAddress(context: iD.Context, node: osmNode): boolean {
    return isEntrance(node) || !isMovable(context, node) || context.graph().parentRelations(node).length > 0;
}

/**
 * Edits of OSM and moves of units putting addresses on a single node, with the ones missing in OSM: at the center of their
 * nodes, or on the entrance that one of them is. Their units and their other tags go there. The nodes left are deleted,
 * except an entrance or a corner of a building, which only lose their address. The node is as accurate as the least
 * accurate one.
 * @returns Them, with the node which keeps the addresses, undefined when it is a new one
 */
export function groupEdit(context: iD.Context, choices: AddressChoices) {
    const { node: door, units, groupedMissing, grouped } = choices;
    const service = services.addressValidation;
    const { node, isFixed } = keptNode(context, unionBy(grouped, door ? [door] : [], ({ id }) => id));
    const others = grouped.filter(({ id }) => id !== node?.id);
    const isLeft = (other: osmNode) => staysWithoutAddress(context, other);

    const [firstMissing] = groupedMissing;
    const loc = isFixed ? node!.loc : centerOf(node ? grouped.map((other) => other.loc) : [units[0].loc]);
    const housenumber = joinedNumbers([...grouped.map(({ tags }) => tags), ...groupedMissing.map(({ osmTags }) => osmTags)]);

    const accuracy = accuracyTags([...grouped.map(({ tags }) => approximationOf(tags)), ...units]);
    const actions: Action[] = buildingActions({ ...choices, missing: groupedMissing });
    if (node) {
        const merged = others.reduce((sum, other) => (
            sum.mergeTags(isLeft(other) ? addressTags(other.tags) : omit(other.tags, [ACCURACY_TAG]))
        ), node);
        actions.push(actionChangeTags(node.id, { ...placeTags(firstMissing?.osmTags ?? {}), ...merged.tags, ...accuracy, 'addr:housenumber': housenumber }));
        actions.push(actionMoveNode(node.id, loc), ...others.map((other) => (
            isLeft(other) ? actionChangeTags(other.id, withoutAddress(other.tags)) : actionDeleteNode(other.id)
        )));
    } else {
        actions.push(addressAction({ ...firstMissing.osmTags, ...accuracy, 'addr:housenumber': housenumber }, loc, undefined));
    }

    const places = grouped.flatMap((other) => placesOfDoor(context, other));
    const isPlaced = ({ id }: PlacedUnit) => places.some((place) => place.units.some((unit) => unit.id === id));
    const hasNumber = ({ civic }: PlacedUnit) => civic === null || numbersOf({ 'addr:housenumber': housenumber }).includes(civic);
    // The units of the lot at another place, already on their door, with a missing address of the group
    const areFollowing = units.some(hasNumber) && units.every((unit) => unit.aligned && !unit.separated && !isPlaced(unit));
    const here: LinkedPlace[] = areFollowing ? [linkedPlace(context, units)] : [];
    return { actions, moves: joinedMoves([...places, ...here].map((place) => service.movesTo(place, loc, { door: node }))), node };
}

/** Put addresses on a single node, in one step to undo (see `groupEdit`), then select it */
export function groupAddresses(context: iD.Context, choices: AddressChoices) {
    performAndSelect(context, {
        ...groupEdit(context, choices),
        annotation: t(`address_validation.groups.group.annotation.${choices.group}`),
        units: choices.units
    });
}

export type AddressActionId = 'create' | 'separate' | 'group';

/** Action making one of the choices */
export interface AddressAction {
    id: AddressActionId;
    /** Short name, for the menu */
    name: string;
    /** What it does, for the buttons of the panels */
    description: string;
    perform: (context: iD.Context, choices: AddressChoices) => void;
}

/** Actions making these choices */
export function addressActions({ isCreation, buildings, separate, group }: AddressChoices): AddressAction[] {
    const create = t(`address_validation.groups.create.${buildings.length ? 'from_building' : 'title'}`);
    return [
        ...(isCreation ? [{ id: 'create' as const, name: create, description: create, perform: createAddress }] : []),
        ...(separate ? [{
            id: 'separate' as const,
            name: t(`address_validation.groups.separate.annotation.${separate}`),
            description: t(`address_validation.groups.separate.title.${separate}`),
            perform: separateAddresses
        }] : []),
        ...(group ? [{
            id: 'group' as const,
            name: t(`address_validation.groups.group.annotation.${group}`),
            description: t(`address_validation.groups.group.title.${group}`),
            perform: groupAddresses
        }] : [])
    ];
}
