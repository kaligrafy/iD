import { unionBy } from 'es-toolkit';

import { isInterpolationEnd } from '../core/registry_doors';
import { lotExtent, shapeContains, type LinkedPlace, type PlacedRqaPoint } from '../core/registry_lots';
import type { Lot } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { OsmEntity } from '../osm';
import { services } from '../services';
import { addressSourcesAround } from './address_sources';
import { isOsmLoaded } from './registry_links';

/** Whether a lot has an OSM element with an address: a node, or a building with its center or a corner there */
function hasOsmAddress(context: iD.Context, lot: Lot): boolean {
    const graph = context.graph();
    return context.history().intersects(lotExtent(lot)).some((entity: OsmEntity) => {
        if (!entity.tags['addr:housenumber'] || isInterpolationEnd(graph, entity)) return false;
        const corners = entity.type === 'way' ? graph.childNodes(entity).map(({ loc }) => loc) : [];
        return [entity.extent(graph).center(), ...corners].some((loc) => shapeContains(lot.shape, loc));
    });
}

/**
 * RQA address to add to OSM where a unit is put in its lot (fork), when OSM has none there, nor this one around. Only for
 * a lot with one unit and one RQA point: with more, which one goes where is for the user to tell.
 * @param context The iD application context
 * @param place Units, before they are moved, with their RQA points
 * @param loc Where they are put
 */
export function missingAddress(context: iD.Context, { units, rqaPoints }: LinkedPlace, loc: Vec2): PlacedRqaPoint | undefined {
    const service = services.addressValidation;
    const lot = service.lotPlace(units[0].loc)?.lot;
    if (!lot || units.length > 1 || !rqaPoints.length || !shapeContains(lot.shape, loc) || !isOsmLoaded(context, lot)) return undefined;
    const inLot = service.rqaPoints(lotExtent(lot)).filter((point) => shapeContains(lot.shape, point.loc));
    const [point, ...others] = unionBy(rqaPoints, inLot, ({ id }) => id);
    if (others.length || hasOsmAddress(context, lot)) return undefined;
    return addressSourcesAround(context, new geoExtent(loc))(point.address).includes('OSM') ? undefined : point;
}
