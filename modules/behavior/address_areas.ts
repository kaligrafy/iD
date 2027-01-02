import { minBy } from 'es-toolkit';

import { shapeContains, type DecidedPlace } from '../core/registry_lots';
import type { RegistryAddress } from '../core/registry_types';
import { geoExtent } from '../geo';
import type { Vec2 } from '../geo/vector';
import type { OsmEntity } from '../osm';
import { hasOneOf, MAX_DISTANCE_M } from './address_sources';
import { isOsmPlaceConfirmed } from './decisions';
import { doorsIn } from './registry_links';

/** Whether an OSM element is an area around a location */
function isAreaAround(context: iD.Context, entity: OsmEntity, loc: Vec2): boolean {
    const shape = entity.asGeoJSON(context.graph());
    if (shape.type === 'Polygon') return shapeContains([shape.coordinates as Vec2[][]], loc);
    return shape.type === 'MultiPolygon' && shapeContains(shape.coordinates as Vec2[][][], loc);
}

/**
 * OSM area having the address of a place, when no address node around has it (fork), e.g. a park without door. The smallest one
 * with the place in it when there are several.
 * @returns Undefined before the OSM data of the place is loaded too
 */
export function areaWithAddress(context: iD.Context, { units, rqaPoints }: DecidedPlace): OsmEntity | undefined {
    const [first] = [...units, ...rqaPoints];
    if (!first || !context.connection().isDataLoaded(first.loc)) return undefined;
    const { loc } = first;
    const addresses = [...units.flatMap((unit) => unit.addresses), ...rqaPoints.map(({ address }) => address)];
    const around = new geoExtent(loc).padByMeters(MAX_DISTANCE_M);
    if (doorsIn(context, around).some(({ tags }) => hasOneOf(tags, addresses))) return undefined;
    const areas = context.history().intersects(new geoExtent(loc)).filter((entity: OsmEntity) => (
        entity.type !== 'node' && hasOneOf(entity.tags, addresses) && isAreaAround(context, entity, loc)
    ));
    return minBy(areas, (area: any) => area.area(context.graph()));
}

/** OSM buildings around a location with some of these addresses on them (fork), and not on a node */
export function buildingsWith(context: iD.Context, loc: Vec2, addresses: RegistryAddress[]): OsmEntity[] {
    return context.history().intersects(new geoExtent(loc).padByMeters(MAX_DISTANCE_M)).filter((entity: OsmEntity) => (
        entity.type !== 'node' && Boolean(entity.tags.building) && hasOneOf(entity.tags, addresses)
    ));
}

/** The address of an area (see `areaWithAddress`) once the place of its OSM address is confirmed by hand: the address of the area is then accepted, without node */
export function acceptedArea(context: iD.Context, place: DecidedPlace): OsmEntity | undefined {
    return isOsmPlaceConfirmed(place) ? areaWithAddress(context, place) : undefined;
}
