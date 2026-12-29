import { select as d3_select } from 'd3-selection';

import { setAddressApiUrl } from '../modules/core/address_api';
import { localizer } from '../modules/core/localizer';
import type { RegistryTile, Sector, Warning } from '../modules/core/registry_types';
import { geoExtent } from '../modules/geo';
import type { Vec2 } from '../modules/geo/vector';
import { modeBrowse } from '../modules/modes/browse';
import { osmNode, type NodeId } from '../modules/osm';
import { registerCustomStrings } from '../modules/presets/custom_strings';
import { services } from '../modules/services';
import { answerTiles, connectedAddressValidation, FAKE_LOC, fakeOsmConnection, fakeSector } from './fake_address_api';

/** Size of the map, in pixels */
const SIZE = 600;

/**
 * Map of iD at zoom 19 around `FAKE_LOC`, in browse mode, with a fake address API having this content, sector and
 * warnings.
 * `remove` it after the test.
 */
export async function addressMap(
    content: Partial<RegistryTile>,
    sector: Sector | null = fakeSector(),
    warnings: Warning[] = [],
    apiUrl?: string
) {
    registerCustomStrings(localizer);
    // Not in jsdom, called to draw the housenumbers
    (SVGElement.prototype as any).getComputedTextLength = () => 10;
    const api = connectedAddressValidation(apiUrl);
    answerTiles(api.socket, content, sector, warnings);
    services.addressValidation = api.service;

    const container: any = d3_select(document.body).append('div');
    const context = iD.coreContext().assetPath('../dist/').init();
    context.container(container);
    const map: any = context.map();
    container.append('div').attr('class', 'main-map').call(map);
    container.append('div').attr('class', 'flash-wrap');
    const rect = { left: 0, top: 0, right: SIZE, bottom: SIZE, width: SIZE, height: SIZE, x: 0, y: 0 } as DOMRect;
    vi.spyOn(container.select('.main-map').node(), 'getBoundingClientRect').mockReturnValue(rect);
    map.dimensions([SIZE, SIZE]).centerZoom(FAKE_LOC, 19);
    // All the OSM data is loaded: `addNode` gives it
    const isDataLoaded = vi.fn((_: Vec2) => true);
    vi.spyOn(context, 'connection').mockReturnValue(fakeOsmConnection(isDataLoaded));
    context.enter(modeBrowse(context) as any);
    // The tiles are answered one after the other
    await vi.waitFor(() => expect(api.service.lotClick(FAKE_LOC)).not.toEqual({ blocker: 'not_loaded' }));
    map.pan([0, 0]);
    api.socket.requests = [];

    /** Play an event of the mouse at a location, moved by some pixels, on an element or else on the map */
    function mouse(type: string, loc: Vec2, { on, offset = [0, 0], ...options }: MouseOptions = {}) {
        const [x, y] = context.projection(loc);
        const target = on ?? context.surface().node()!;
        target.dispatchEvent(new MouseEvent(type, {
            bubbles: true,
            cancelable: true,
            view: jsdom.window,
            clientX: x + offset[0],
            clientY: y + offset[1],
            ...options
        } as MouseEventInit));
    }

    return {
        ...api,
        context,
        container,
        isDataLoaded,
        mouse,
        /** Add a node to the OSM data, as if it was loaded */
        addNode(loc: Vec2, tags: Tags, id?: NodeId) {
            const node = new osmNode({ ...(id && { id }), loc, tags });
            context.history().merge([node]);
            return node;
        },
        /** Make the API answer with another content and sector */
        answer: (...data: [Partial<RegistryTile>, Sector]) => answerTiles(api.socket, ...data),
        center: (): Vec2 => map.center(),
        click(loc: Vec2, options: MouseOptions = {}) {
            mouse('mousedown', loc, { buttons: 1, ...options });
            mouse('mouseup', loc, options);
        },
        /** What takes the clicks on the units of a place, by the first of their ids */
        target: (id: string) => context.surface().node()!.querySelector(`.registry-units .itemId-${id}`)!,
        /** What takes the clicks on the RQA point following the units of a place, by the first of their ids */
        rqaTarget: (id: string) => context.surface().node()!.querySelector(`.rqa-points .itemId-${id}`)!,
        /** Draw everything again at once */
        redraw: () => map.pan([0, 0]),
        /** What takes the clicks on an OSM node, drawn with the last edits */
        nodeTarget(id: NodeId) {
            map.pan([0, 0]);
            return context.surface().node()!.querySelector(`.layer-touch.points .target.${id}`)!;
        },
        /** Location and alignment of each unit, by id */
        positions() {
            const units = api.service.units(new geoExtent([-180, -85], [180, 85]));
            return Object.fromEntries(units.map(({ id, loc, aligned }) => [id, { loc, aligned }]));
        },
        /** Ids of the units separated from their OSM door */
        separatedIds: () => api.service.units(new geoExtent([-180, -85], [180, 85]))
            .filter(({ separated }) => separated)
            .map(({ id }) => id)
            .sort(),
        /** Location of an OSM node */
        nodeLoc: (id: NodeId): Vec2 => context.entity(id).loc,
        /** Location of each RQA point, by id */
        rqaPositions() {
            const points = api.service.rqaPoints(new geoExtent([-180, -85], [180, 85]));
            return Object.fromEntries(points.map(({ id, loc }) => [id, loc]));
        },
        /** Text shown at the bottom of the map, empty when there is none */
        message: () => container.select('.flash-text').empty() ? '' : container.select('.flash-text').text(),
        remove() {
            vi.restoreAllMocks();
            // What this map still has to do later is not for the service of the next test
            context.layers().layer('address-validation').enabled(false);
            context.mode()?.exit();
            d3_select(document).on('.main', null);
            d3_select(window).on('.address-points', null).on('.precise-cursor', null);
            context.keybinding().unbind();
            container.remove();
            setAddressApiUrl('');
            delete (services as Partial<typeof services>).addressValidation;
            delete (SVGElement.prototype as any).getComputedTextLength;
        }
    };
}

type MouseOptions = Omit<MouseEventInit, 'clientX' | 'clientY'> & { on?: Element; offset?: Vec2 };
