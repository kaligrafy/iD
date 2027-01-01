import { uniq } from 'es-toolkit';

import { civicOf } from '../core/registry_doors';
import { lotExtent, shapeContains, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import type { Vec2 } from '../geo/vector';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { areUnitsShown } from './address_points';
import { hasOneOf } from './address_sources';
import { isDoorNode, placesOfDoor } from './registry_links';

/** What the property registry and the RQA have at a door of OSM (fork) */
export interface DoorAddresses {
    units: PlacedUnit[];
    rqaPoints: PlacedRqaPoint[];
    /** Its civic numbers with their suffix, e.g. `12A`, or else the ones of its units */
    civics: string[];
}

/**
 * Units and RQA points of a door: the ones linked to it, or else the ones of its lot with one of its addresses, which are not
 * linked in a lot with several doors, nor once separated by hand. Nothing when the units are not shown.
 */
export function addressesOfDoor(context: iD.Context, node: OsmEntity): DoorAddresses {
    if (!areUnitsShown(context) || !isDoorNode(context, node)) return { units: [], rqaPoints: [], civics: [] };
    const service = services.addressValidation;
    const lot = service.propertyAt(node.loc);
    const inLot = <T extends { loc: Vec2 }>(points: T[]) => points.filter(({ loc }) => shapeContains(lot!.shape, loc));

    const places = placesOfDoor(context, node);
    let units = places.flatMap((place) => place.units);
    let rqaPoints = places.flatMap((place) => place.rqaPoints);
    if (lot && !units.length) {
        units = inLot(service.units(lotExtent(lot))).filter(({ addresses }) => hasOneOf(node.tags, addresses));
    }
    if (lot && !rqaPoints.length) {
        rqaPoints = inLot(service.rqaPoints(lotExtent(lot))).filter(({ address }) => hasOneOf(node.tags, [address]));
    }

    const own = (node.tags['addr:housenumber'] ?? '').split(';').map(civicOf).filter((civic) => civic !== null);
    const ofUnits = units.flatMap(({ addresses }) => addresses).flatMap(({ civics }) => civics);
    return { units, rqaPoints, civics: uniq(own.length ? own : ofUnits) };
}
