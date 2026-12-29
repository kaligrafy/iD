import { minBy } from 'es-toolkit';

import { t } from '../core/localizer';
import { hasHeading, type StreetLevelProvider } from '../core/street_level_imagery';
import { geoChooseEdge, geoExtent } from '../geo';
import { geoVecEqual, geoVecSubtract, type Vec2 } from '../geo/vector';
import type { OsmEntity, osmWay } from '../osm';
import { osmPathHighwayTagValues, osmRoutableHighwayTagValues } from '../osm/tags';
import { fillImageryUrl, IMAGERY_ZOOM } from '../ui/sections/location_links';
import { showMessage } from './address_points';

/** Where the streets are looked for around a place, in metres (chosen by us) */
const SEARCH_RADIUS_M = 100;

const around = (loc: Vec2) => new geoExtent(loc).padByMeters(SEARCH_RADIUS_M);

/** Whether pictures are usually taken from a way: neither a path nor a driveway or an alley */
function isStreet(entity: OsmEntity): entity is osmWay {
    const { highway } = entity.tags;
    return entity.type === 'way' && highway in osmRoutableHighwayTagValues && !(highway in osmPathHighwayTagValues)
        && highway !== 'service' && highway !== 'track';
}

/** Where the pictures around a place are probably taken from: the nearest street, or else the place itself */
function cameraNear(context: iD.Context, loc: Vec2): Vec2 {
    const graph = context.graph();
    const point = context.projection(loc);
    const edges = context.history().intersects(around(loc))
        .filter(isStreet)
        .map((street: osmWay) => geoChooseEdge(graph.childNodes(street), point, context.projection))
        .filter((edge) => edge !== null);
    return minBy(edges, ({ distance }) => distance)?.loc ?? loc;
}

/** Direction from a point of the map to another one, in pixels: in degrees clockwise from the north, 0 when they are the
 * same */
export function headingBetween(from: Vec2, to: Vec2): number {
    if (geoVecEqual(from, to, 0.5)) return 0;
    const [x, y] = geoVecSubtract(to, from);
    return (Math.round(Math.atan2(x, -y) * 180 / Math.PI) + 360) % 360;
}

/** Direction in which a place is seen from its street */
export function headingFromStreet(context: iD.Context, loc: Vec2): number {
    return headingBetween(context.projection(cameraNear(context, loc)), context.projection(loc));
}

/** Open a street-level imagery in a new tab, at a place and in a direction when its links have one */
export function openStreetLevel(context: iD.Context, { url }: StreetLevelProvider, loc: Vec2, heading?: number) {
    const tab = window.open(fillImageryUrl(url, loc, IMAGERY_ZOOM, heading), '_blank');
    if (tab) tab.opener = null;
    else showMessage(context, t('operations.street_level.blocked'));
}

/** Open a street-level imagery in a direction chosen by the user, or tell that its links have none */
export function openInDirection(context: iD.Context, provider: StreetLevelProvider, loc: Vec2, heading: number) {
    if (hasHeading(provider)) openStreetLevel(context, provider, loc, heading);
    else showMessage(context, t('operations.street_level.no_heading', { name: streetLevelName(provider) }));
}

/** Name of a street-level imagery: the custom one can have none */
export const streetLevelName = ({ name }: StreetLevelProvider) => name || t('inspector.location_links.custom');
