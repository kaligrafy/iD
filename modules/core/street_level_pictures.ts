import type { Point } from 'geojson';
import { minBy } from 'es-toolkit';

import { geoExtent, geoSphericalDistance } from '../geo';
import type { Vec2 } from '../geo/vector';
import { accessToken as MAPILLARY_TOKEN, apiUrl as MAPILLARY_API } from '../services/mapillary';
import { apiUrl as PANORAMAX_API } from '../services/panoramax';

/** Farthest picture from the place to look from, in metres (chosen by us): farther, the direction drawn there no longer
 * shows the same thing */
const MAX_DISTANCE_M = 30;

/** Largest angle between the direction to look at and the center of a flat picture, in degrees: half of the usual field of
 * view of a phone or an action camera */
const MAX_OFF_CENTER = 35;

/** How long the API of an imagery is waited for, in milliseconds (chosen by us): 1 to 2 seconds in a dense city */
const TIMEOUT_MS = 10000;

/** Largest number of pictures asked for: the limit of the API of Mapillary. About 150 are within 30 m in the center of
 * Montréal. */
const MAX_PICTURES = 2000;

interface Picture {
    id: string;
    loc: Vec2;
    /** Direction of the center of the picture, in degrees clockwise from the north */
    heading: number;
    is360: boolean;
}

/** Imagery whose links have a direction for a picture, not for a place */
interface PictureSource {
    /** Pictures in a bounding box (west, south, east, north), without those whose direction is unknown */
    search(bbox: string): Promise<Picture[]>;
    /** Link to a 360° picture turned to a direction, or to a flat one */
    link(picture: Picture, heading: number): string;
}

interface MapillaryImage {
    id: string;
    computed_geometry?: Point;
    computed_compass_angle?: number | null;
    camera_type?: string;
}

interface PanoramaxItem {
    id: string;
    geometry: Point;
    properties: {
        'view:azimuth'?: number | null;
        'pers:interior_orientation'?: { field_of_view?: number };
    };
}

/** Difference between two directions, from -180 to 180 degrees */
const angleBetween = (from: number, to: number) => (to - from + 540) % 360 - 180;

async function fetchJson(url: string, params: Record<string, string | number>) {
    const query = new URLSearchParams(Object.entries(params).map(([name, value]) => [name, String(value)]));
    const response = await fetch(`${url}?${query}`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    return response.json();
}

const SOURCES: Record<string, PictureSource> = {
    // https://www.mapillary.com/developer/api-documentation#image
    mapillary: {
        async search(bbox) {
            // The angle of the camera (`compass_angle`, the one of the tiles) can be wrong by more than 90°: the viewer
            // uses the one computed from the pictures
            const { data }: { data: MapillaryImage[] } = await fetchJson(`${MAPILLARY_API}images`, {
                access_token: MAPILLARY_TOKEN,
                fields: 'id,computed_geometry,computed_compass_angle,camera_type',
                bbox,
                limit: MAX_PICTURES
            });
            return data.flatMap(({ id, computed_geometry: geometry, computed_compass_angle: heading, camera_type: camera }) => (
                geometry && typeof heading === 'number'
                    ? [{ id, loc: geometry.coordinates as Vec2, heading, is360: camera === 'spherical' || camera === 'equirectangular' }]
                    : []
            ));
        },
        link({ id, heading: center, is360 }, heading) {
            const link = `https://www.mapillary.com/app/?pKey=${id}&focus=photo`;
            if (!is360) return link;
            // Position in the picture, from 0 (left) to 1: its center is in the direction of the camera
            const x = (angleBetween(center, heading) / 360 + 0.5) % 1;
            return `${link}&x=${x.toFixed(4)}&y=0.5&zoom=0`;
        }
    },
    // https://docs.panoramax.fr/web-viewer/03_URL_settings/
    panoramax: {
        async search(bbox) {
            const { features }: { features: PanoramaxItem[] } = await fetchJson(`${PANORAMAX_API}api/search`, { bbox, limit: MAX_PICTURES });
            return features.flatMap(({ id, geometry, properties }) => {
                const heading = properties['view:azimuth'];
                const is360 = properties['pers:interior_orientation']?.field_of_view === 360;
                return typeof heading === 'number' ? [{ id, loc: geometry.coordinates as Vec2, heading, is360 }] : [];
            });
        },
        link({ id, is360 }, heading) {
            const link = `${PANORAMAX_API}?focus=pic&pic=${id}`;
            return is360 ? `${link}&xyz=${heading}/0/0` : link;
        }
    }
};

/** Whether the pictures of an imagery can be searched, by the id of its provider */
export const hasPictures = (providerId: string) => providerId in SOURCES;

/**
 * Link to the nearest picture of an imagery showing a direction from a place.
 * @param providerId Id of the provider of an imagery for which `hasPictures`
 * @param loc Place to look from
 * @param heading Direction to look at, in degrees clockwise from the north
 * @returns undefined when no picture near there shows this direction, or when the API does not answer
 */
export async function pictureUrl(providerId: string, loc: Vec2, heading: number): Promise<string | undefined> {
    const { search, link } = SOURCES[providerId];
    let pictures: Picture[];
    try {
        pictures = await search(new geoExtent(loc).padByMeters(MAX_DISTANCE_M).toParam());
    } catch (error) {
        console.error(error);
        return undefined;
    }
    const showing = pictures.filter((picture) => (
        geoSphericalDistance(picture.loc, loc) <= MAX_DISTANCE_M
        && (picture.is360 || Math.abs(angleBetween(picture.heading, heading)) <= MAX_OFF_CENTER)
    ));
    const nearest = minBy(showing, (picture) => geoSphericalDistance(picture.loc, loc));
    return nearest && link(nearest, heading);
}
