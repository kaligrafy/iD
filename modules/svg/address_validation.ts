import { polygonArea as d3_polygonArea, polygonCentroid as d3_polygonCentroid } from 'd3-polygon';
import { groupBy, maxBy, minBy, partition, throttle } from 'es-toolkit';

import { acceptedArea } from '../behavior/address_areas';
import { addressSourcesAround, isAmong, MAX_DISTANCE_M, osmAddressSourcesAround, type SourcesOf } from '../behavior/address_sources';
import { draggedLoc } from '../behavior/dragged_point';
import { addressesToComplete } from '../behavior/incomplete_address';
import { selectedPlaces } from '../behavior/selected_units';
import { areMissingInOsm } from '../behavior/missing_address';
import { doorsIn, placeDoor } from '../behavior/registry_links';
import { warnedLoc, warningsLeft } from '../behavior/registry_warnings';
import { elementsStillInOsm } from '../behavior/removed_address';
import { t } from '../core/localizer';
import { isSamePoint, roundedLoc } from '../core/registry_doors';
import { shapeContains, type DecidedPlace, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import { isSetAside } from '../core/registry_postponed';
import type { Lot, RegistryAddress } from '../core/registry_types';
import { geoExtent, geoMetersToLon, geoVecLength, geoZoomToScale } from '../geo';
import type { Projection } from '../geo/raw_mercator';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from '../modes/browse';
import type { osmNode } from '../osm';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import { utilDisplayLabel } from '../util/utilDisplayLabel';
import {
    addressLabels,
    ALIGNED_POINT,
    areaLabels,
    COUNT,
    DESTROYED,
    DOOR_LINK,
    dotted,
    DRAGGED_POINT,
    GONE_LOT,
    INNER_RADIUS,
    LOT,
    MIN_DETAIL_ZOOM,
    MIN_RECENT_YEAR,
    OWNERS,
    ownersLabel,
    placeLabels,
    placeRings,
    REMOVED,
    removedVersions,
    RINGS,
    RQA_POINT,
    rqaColor,
    TEXT_MARGINS,
    unitColor,
    WARNING_LINK,
    type RingName
} from './address_validation_styles';
import { svgPath, svgPointTransform } from './helpers';
import { isAddressPoint } from './labels';
import type { LayerDispatch } from './layers';
import { LINE_HEIGHT, placeTexts, type Line, type PlacedText, type TextBlock, type TextPosition } from './text_placement';

/** Time during which the changes of the data are drawn together, in milliseconds (chosen by us): the tiles of the map
 * come one after the other, and all of iD is drawn again each time */
const REDRAW_DELAY_MS = 100;

/** Radius of what takes the clicks on a unit, in the middle of its ring, and on an RQA point, larger than its dot, in
 * pixels */
const TARGET_RADIUS = 15;
const RQA_TARGET_RADIUS = 7;

/** Largest distance between the center of a lot and its owners, in lines: they move away from the texts of its units */
const MAX_OWNERS_SHIFT = 8;

/** Units, or RQA points, with exactly the same location */
interface Place<T> {
    loc: Vec2;
    members: T[];
}

/** RQA address destroyed or removed, with its class in `GONE_STYLES` and its text */
interface GoneAddress {
    id: string;
    lon: number;
    lat: number;
    className: string;
    label: string;
}

const GONE_STYLES: Record<string, typeof DESTROYED> = { 'rqa-destroyed': DESTROYED, 'rqa-removed': REMOVED };

/** Path of all the objects with the same style: one element per object is four times slower in a dense borough */
interface StyledPath {
    className: string;
    d: string;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
    dash?: string;
    linecap?: string;
}

function placesOf<T>(members: T[], locOf: (member: T) => Vec2): Place<T>[] {
    const places = new Map<string, Place<T>>();
    for (const member of members) {
        const loc = locOf(member);
        const place = places.get(loc.join());
        if (place) place.members.push(member);
        else places.set(loc.join(), { loc, members: [member] });
    }
    return [...places.values()];
}

type OsmSourcesOf = ReturnType<typeof osmAddressSourcesAround>;

/** Key of a location, the same for two points at the same place */
const keyOf = (loc: Vec2) => roundedLoc(loc).join();

/** Color of the units of a place, by their largest number of flats */
const placeColor = ({ members }: Place<PlacedUnit>) => unitColor(Math.max(...members.map(({ flats }) => flats ?? 0)));

/** Whether nothing is left to do for a unit: it is on its door, postponed or ignored */
const isUnitSettled = (unit: PlacedUnit) => unit.aligned || isSetAside(unit);
const isSettled = ({ members }: Place<PlacedUnit>) => members.every(isUnitSettled);

/** Path of circles */
function circles(centers: Vec2[], radius: number): string {
    return centers
        .map(([x, y]) => `M${x - radius},${y}a${radius},${radius} 0 1,0 ${2 * radius},0a${radius},${radius} 0 1,0 ${-2 * radius},0`)
        .join('');
}

/** One path per color of the places */
function pathsByColor<T>(
    places: Place<T>[],
    colorOf: (place: Place<T>) => string,
    pathOf: (places: Place<T>[], color: string) => StyledPath
): StyledPath[] {
    return Object.entries(groupBy(places, colorOf)).map(([color, group]) => pathOf(group, color));
}

/** Center of the largest part of a lot */
function lotCenter({ shape }: Lot): Vec2 {
    const [originX, originY] = shape[0][0][0];
    // From a corner of the lot: with whole degrees, the rounding errors of the products are of several metres
    const outlines = shape.map(([outline]) => outline.map(([x, y]): Vec2 => [x - originX, y - originY]));
    const largest = maxBy(outlines, (outline) => Math.abs(d3_polygonArea(outline)))!;
    const [x, y] = d3_polygonCentroid(largest);
    return [originX + x, originY + y];
}

/** Top of lines centered on this height */
const centeredTop = (y: number, lines: Line[]) => y - (lines.length * LINE_HEIGHT) / 2;

/**
 * Map layer of the cadastre lots, the property registry units and the RQA addresses (fork), drawn when the OSM data can
 * be edited. It loads what it needs.
 * @param projection The map projection
 * @param context The iD application context
 * @param dispatch Calls `change` when the layer is to be drawn again
 */
export function svgAddressValidation(projection: Projection, context: iD.Context, dispatch: LayerDispatch) {
    let _isEnabled = true;
    let _service: typeof services.addressValidation | undefined;
    /** Whether the data changed since the last drawing */
    let _isStale = false;
    /** Element of the layer, with the OSM data as edited and what was dragged at the last drawing */
    let _layer: d3.Selection<SVGGElement> | undefined;
    let _drawnGraph: ReturnType<typeof context.graph> | undefined;
    let _isDragging = false;
    let _rings = placeRings(0);
    /** Keys of the places of aligned units whose address is not in OSM */
    let _missingKeys = new Set<string>();
    /** Keys of the places of the OSM addresses without all their tags */
    let _incompleteKeys = new Set<string>();
    /** Keys of the places of the postponed addresses which are still in OSM */
    let _toRemoveKeys = new Set<string>();
    /** OSM addresses with a ring */
    let _ringIds = new Set<string>();
    const redrawIfStale = throttle(() => {
        if (_isStale) dispatch.call('change');
    }, REDRAW_DELAY_MS, { edges: ['trailing'] });

    function getService() {
        if (!_service && services.addressValidation) {
            _service = services.addressValidation;
            _service.onChange(() => {
                _isStale = true;
                redrawIfStale();
            });
        } else if (!services.addressValidation) {
            _service = undefined;
        }
        return _service;
    }

    /** Center of the view, in pixels */
    function viewCenter(): Vec2 {
        const [[left, top], [right, bottom]] = projection.clipExtent();
        return [(left + right) / 2, (top + bottom) / 2];
    }

    /** Extent of the view, with the points outside whose rings are partly inside */
    function viewExtent(): geoExtent {
        const [[left, top], [right, bottom]] = projection.clipExtent();
        const margin = _rings.toCheck.outerRadius;
        return new geoExtent(
            projection.invert([left - margin, bottom + margin]),
            projection.invert([right + margin, top - margin])
        );
    }

    /** Scale of the rings: they no longer grow from their largest zoom */
    function pixelsPerMeter(): number {
        const [lon, lat] = projection.invert(viewCenter());
        const pixels = projection([lon + geoMetersToLon(1, lat), lat])[0] - projection([lon, lat])[0];
        return pixels * Math.min(1, geoZoomToScale(INNER_RADIUS.maxZoom) / projection.scale());
    }

    /** Path of a ring around points, in pixels */
    const ringPath = (name: RingName, centers: Vec2[]) => (
        { ...RINGS[name], d: circles(centers, _rings[name].radius), strokeWidth: _rings[name].strokeWidth }
    );

    const centersOf = <T>(places: Place<T>[]) => places.map(({ loc }) => projection(loc));

    function lotPaths(lots: Lot[]): StyledPath[] {
        const path = svgPath(projection);
        const [gone, existing] = partition(lots, ({ state }) => state === 'gone');
        return [{ shown: existing, style: LOT }, { shown: gone, style: GONE_LOT }].map(({ shown, style }) => ({
            className: 'registry-lots',
            d: path.geojson({ type: 'MultiPolygon', coordinates: shown.flatMap(({ shape }) => shape) }) ?? '',
            ...style
        }));
    }

    /** Dots of the RQA points */
    function rqaPaths(places: Place<PlacedRqaPoint>[]): StyledPath[] {
        return pathsByColor(places, ({ members }) => rqaColor(members[0].category), (group, fill) => ({
            className: 'rqa-point',
            d: circles(centersOf(group), RQA_POINT.radius),
            fill,
            ...RQA_POINT
        }));
    }

    /** RQA addresses of an extent which are destroyed, and removed from it while its history is shown */
    function goneAddresses(extent: geoExtent): GoneAddress[] {
        const destroyed = getService()!.destroyedAddresses(extent).map((address) => ({
            ...address,
            className: 'rqa-destroyed',
            label: t('address_validation.destroyed.label', { address: address.text, date: address.destroyedOn })
        }));
        const removed = getService()!.removedAddresses(extent).map((address) => ({
            ...address,
            className: address.destroyedOn ? 'rqa-destroyed' : 'rqa-removed',
            label: address.destroyedOn
                ? t('address_validation.destroyed.label', { address: address.text, date: address.destroyedOn })
                : t('address_validation.removed.label', { address: address.text, versions: removedVersions(address) })
        }));
        return [...destroyed, ...removed];
    }

    /** Crosses on the destroyed and removed RQA addresses */
    function gonePaths(addresses: GoneAddress[]): StyledPath[] {
        return Object.entries(GONE_STYLES).map(([className, { radius: r, ...style }]) => {
            const crosses = addresses.filter((address) => address.className === className).map(({ lon, lat }) => {
                const [x, y] = projection([lon, lat]);
                return `M${x - r},${y - r}L${x + r},${y + r}M${x - r},${y + r}L${x + r},${y - r}`;
            });
            return { className, d: crosses.join(''), ...style };
        });
    }

    /** Opacity of units, or of the texts at their place: opaque while something is left to do or to save */
    const opacityOf = (units: PlacedUnit[]) => (
        units.length && units.every((unit) => isUnitSettled(unit) && !unit.postponed?.revalidate && !getService()!.isPending(unit.id)) ? ALIGNED_POINT.savedOpacity : 1
    );

    /** Radius of what is drawn at a place of units, but for the rings which are there for a while */
    function outerRadiusOf(place: Place<PlacedUnit>): number {
        if (_missingKeys.has(keyOf(place.loc))) return _rings.notInOsm.outerRadius;
        if (_incompleteKeys.has(keyOf(place.loc))) return _rings.incomplete.outerRadius;
        if (_toRemoveKeys.has(keyOf(place.loc))) return _rings.toRemove.outerRadius;
        if (place.members.some(({ approximate }) => approximate)) return _rings.approximate.outerRadius;
        if (!isSettled(place)) return _rings.toAlign.outerRadius;
        return place.members.length > 1 ? COUNT.radius : ALIGNED_POINT.radius;
    }

    /** Radius of what is drawn at an OSM address without units */
    function osmRadiusOf({ loc }: osmNode): number {
        if (_incompleteKeys.has(keyOf(loc))) return _rings.incomplete.outerRadius;
        return _toRemoveKeys.has(keyOf(loc)) ? _rings.toRemove.outerRadius : _rings.osmAddress.outerRadius;
    }

    /** Where the OSM elements with a postponed address are in the view: the center of a building. Their units and RQA
     * points can be around it. */
    function locsToRemove(extent: geoExtent): Vec2[] {
        const graph = context.graph();
        const { units, rqaPoints } = getService()!;
        const around = extent.padByMeters(MAX_DISTANCE_M);
        return elementsStillInOsm(context, { units: units(around), rqaPoints: rqaPoints(around) })
            .map((entity) => entity.extent(graph).center())
            .filter((loc) => extent.contains(loc));
    }

    /** Dots of the aligned units */
    function alignedPaths(places: Place<PlacedUnit>[]): StyledPath[] {
        return Object.values(groupBy(places, ({ members }) => opacityOf(members))).flatMap((group) => (
            pathsByColor(group, placeColor, (sameColor, fill) => ({
                className: 'registry-aligned',
                d: circles(centersOf(sameColor), ALIGNED_POINT.radius),
                fill,
                stroke: ALIGNED_POINT.stroke,
                strokeWidth: ALIGNED_POINT.strokeWidth,
                opacity: opacityOf(sameColor[0].members)
            }))
        ));
    }

    function unitPaths(places: Place<PlacedUnit>[], rqa: Place<PlacedRqaPoint>[]): StyledPath[] {
        const selectedIds = new Set([context.selectedErrorID(), ...(selectedPlaces(context) ?? []).flat().map(({ id }) => id)]);
        const selected = [...places, ...rqa].filter(({ members }) => members.some(({ id }) => selectedIds.has(id)));
        const [aligned, toAlign] = partition(places, isSettled);
        const areAlignedShown = context.map().zoom() >= ALIGNED_POINT.minZoom;
        const having = (among: Place<PlacedUnit>[], test: (unit: PlacedUnit) => boolean) => (
            centersOf(among.filter(({ members }) => members.some(test)))
        );
        return [
            {
                className: 'registry-recent',
                ...ringPath('recent', having(toAlign, ({ builtYear }) => builtYear !== null && builtYear >= MIN_RECENT_YEAR))
            },
            {
                className: 'registry-selected',
                ...ringPath('selected', centersOf<PlacedUnit | PlacedRqaPoint>(selected))
            },
            // Over the previous one, which is where its dots are
            {
                className: 'registry-approximate',
                ...ringPath('approximate', having(areAlignedShown ? places : toAlign, ({ approximate }) => approximate)),
                ...dotted(_rings.approximate.strokeWidth)
            },
            {
                className: 'registry-not-in-osm',
                ...ringPath('notInOsm', centersOf(places.filter(({ loc }) => _missingKeys.has(keyOf(loc)))))
            },
            ...(areAlignedShown ? alignedPaths(aligned) : []),
            ...pathsByColor(toAlign, placeColor, (group, stroke) => ({
                className: 'registry-to-align',
                ...ringPath('toAlign', centersOf(group)),
                stroke
            }))
        ];
    }

    function doorPaths(places: Place<PlacedUnit>[]): StyledPath[] {
        const lines = places.flatMap(({ loc, members }) => {
            const door = placeDoor(context, members);
            return door && !isSamePoint(door.loc, loc) ? [`M${projection(loc)}L${projection(door.loc)}`] : [];
        });
        return [{ className: 'registry-door', d: lines.join(''), ...DOOR_LINK }];
    }

    function warningPaths(extent: geoExtent): StyledPath[] {
        const lines = (warningsLeft(context) ?? []).flatMap((warning) => {
            const [from, to] = [warnedLoc(context, warning), getService()!.unitLoc(warning.unitId)];
            const isInView = from && to && (extent.contains(from) || extent.contains(to));
            return isInView ? [`M${projection(from)}L${projection(to)}`] : [];
        });
        return [{ className: 'registry-warning', d: lines.join(''), ...WARNING_LINK }];
    }

    /** Rings around the addresses to check, also from farther: there are few of them in a sector */
    function toCheckPaths(extent: geoExtent): StyledPath[] {
        const centers = (warningsLeft(context) ?? []).flatMap((warning) => {
            const loc = warnedLoc(context, warning);
            return loc && extent.contains(loc) ? [projection(loc)] : [];
        });
        return [{ className: 'registry-to-check', ...ringPath('toCheck', centers) }];
    }

    function incompletePaths(nodes: osmNode[]): StyledPath[] {
        const centers = nodes.filter(({ loc }) => _incompleteKeys.has(keyOf(loc))).map(({ loc }) => projection(loc));
        return [{ className: 'registry-incomplete', ...ringPath('incomplete', centers) }];
    }

    function toRemovePaths(locs: Vec2[]): StyledPath[] {
        return [{ className: 'registry-to-remove', ...ringPath('toRemove', locs.map((loc) => projection(loc))) }];
    }

    function countPaths(places: Place<PlacedUnit>[]): StyledPath[] {
        return Object.values(groupBy(places, ({ members }) => opacityOf(members))).map((group) => ({
            className: 'registry-count-disc',
            d: circles(centersOf(group), COUNT.radius),
            fill: COUNT.fill,
            opacity: opacityOf(group[0].members)
        }));
    }

    function countText({ loc, members }: Place<PlacedUnit>): PlacedText {
        const [x, y] = projection(loc);
        const lines = [{ text: String(members.length), color: '#ffffff' }];
        return {
            id: `count-${loc}`,
            className: 'registry-count',
            opacity: opacityOf(members),
            lines,
            position: { x, top: centeredTop(y, lines), anchor: 'middle' }
        };
    }

    /** Positions of lines around a point with this radius, rings included */
    function positionsAround([x, y]: Vec2, lines: Line[], radius: number): TextPosition[] {
        const top = centeredTop(y, lines);
        const near = radius + TEXT_MARGINS.near;
        const beside = (offset: number): TextPosition[] => [
            { x: x + offset, top, anchor: 'start' },
            { x: x - offset, top, anchor: 'end' }
        ];
        return [
            ...beside(near),
            { x, top: y + near, anchor: 'middle' },
            { x, top: y - near - lines.length * LINE_HEIGHT, anchor: 'middle' },
            ...beside(radius + TEXT_MARGINS.far)
        ];
    }

    /** Addresses of OSM nodes, whose marker is hidden, with all their sources */
    const osmLines = (nodes: osmNode[], osmSourcesOf: OsmSourcesOf) => addressLabels(nodes.map(({ tags }) => ({
        text: [tags['addr:housenumber'], tags['addr:street'] ?? tags['addr:place']].filter((part) => part).join(' '),
        street: null,
        civics: [],
        sources: osmSourcesOf(tags)
    })), ({ sources }) => sources);

    /** Texts of units, after the address of OSM when it is another one */
    /** Name of the OSM area whose address is accepted for a place */
    function areaNameOf(place: DecidedPlace): string | undefined {
        const area = acceptedArea(context, place);
        return area && utilDisplayLabel(area, context.graph());
    }

    function unitText(place: Place<PlacedUnit>, sourcesOf: SourcesOf, others: osmNode[], osmSourcesOf: OsmSourcesOf): TextBlock {
        const { loc, members } = place;
        const lines = [...osmLines(others, osmSourcesOf), ...placeLabels(members, sourcesOf, areaNameOf({ units: members, rqaPoints: [] }))];
        const positions = positionsAround(projection(loc), lines, outerRadiusOf(place));
        return { id: `unit-${loc}`, className: 'registry-labels', opacity: opacityOf(members), lines, positions };
    }

    function osmText(node: osmNode, osmSourcesOf: OsmSourcesOf): TextBlock {
        const lines = osmLines([node], osmSourcesOf);
        const positions = positionsAround(projection(node.loc), lines, osmRadiusOf(node));
        return { id: `osm-${node.id}`, className: 'osm-labels', lines, positions };
    }

    /** Owners of a lot at its center, or else over or under it, inside the lot */
    function ownersText(lot: Lot): TextBlock {
        const [x, y] = projection(lotCenter(lot));
        const lines = ownersLabel(lot, getService()!.formerYear());
        const heights = [y];
        for (let shift = 1; shift <= MAX_OWNERS_SHIFT; shift++) {
            heights.push(y - shift * LINE_HEIGHT, y + shift * LINE_HEIGHT);
        }
        return {
            id: `lot-${lot.number}`,
            className: 'registry-owners',
            opacity: OWNERS.opacity,
            lines,
            positions: heights
                .filter((height) => shapeContains(lot.shape, projection.invert([x, height])))
                .map((height): TextPosition => ({ x, top: centeredTop(height, lines), anchor: 'middle' }))
        };
    }

    /** Addresses of RQA points, besides the ones of the units there, with the same texts */
    function rqaText({ loc, members }: Place<PlacedRqaPoint>, units: PlacedUnit[], sourcesOf: SourcesOf): TextBlock {
        const [x, y] = projection(loc);
        const written = units.flatMap(({ addresses }) => addresses).map(({ text }) => text);
        const others = members.map(({ address }) => address).filter(({ text }) => !written.includes(text));
        // Written on the units when there are some
        const area = units.length ? undefined : areaNameOf({ units: [], rqaPoints: members });
        const lines = [...addressLabels(others, sourcesOf), ...areaLabels(area)];
        // Farther when the ring of a unit is there
        const tops = [y + RQA_POINT.radius, y + _rings.notInOsm.outerRadius + TEXT_MARGINS.near, y - RQA_POINT.radius - lines.length * LINE_HEIGHT];
        return {
            id: `rqa-${loc}`,
            className: 'rqa-labels',
            opacity: opacityOf(units),
            lines,
            positions: tops.map((top) => ({ x, top, anchor: 'middle' }))
        };
    }

    function goneText({ id, lon, lat, className, label }: GoneAddress): TextBlock {
        const { radius, stroke } = GONE_STYLES[className];
        const lines = [{ text: label, color: stroke }];
        const positions = positionsAround(projection([lon, lat]), lines, radius);
        return { id: `${className}-${id}`, className: `${className}-labels`, lines, positions };
    }

    function texts(lots: Lot[], units: Place<PlacedUnit>[], rqa: Place<PlacedRqaPoint>[], osm: osmNode[], gone: GoneAddress[], sourcesOf: SourcesOf): PlacedText[] {
        const unitsAt = new Map(units.map(({ loc, members }) => [loc.join(), members]));
        const addressesAt = groupBy([
            ...units.flatMap(({ members }) => members.map(({ loc, addresses }) => ({ loc, addresses }))),
            ...rqa.flatMap(({ members }) => members.map(({ loc, address }) => ({ loc, addresses: [address] })))
        ], ({ loc }) => keyOf(loc));
        const writtenAt = (loc: Vec2): RegistryAddress[] => (addressesAt[keyOf(loc)] ?? []).flatMap(({ addresses }) => addresses);
        const unitKeys = new Set(units.map(({ loc }) => keyOf(loc)));
        const [osmOnUnits, osmAlone] = partition(osm.filter(({ loc, tags }) => !isAmong(tags, writtenAt(loc))), ({ loc }) => unitKeys.has(keyOf(loc)));
        const osmSourcesOf = osmAddressSourcesAround(viewExtent());
        const unitTextOf = (place: Place<PlacedUnit>) => (
            unitText(place, sourcesOf, osmOnUnits.filter(({ loc }) => isSamePoint(loc, place.loc)), osmSourcesOf)
        );
        const [aligned, toAlign] = partition(units, isSettled);
        // The unit where the map is centered is the one being aligned: its texts are always written
        const center = viewCenter();
        const centered = minBy(toAlign, ({ loc }) => geoVecLength(projection(loc), center));
        const mark = (loc: Vec2, radius: number) => {
            const [x, y] = projection(loc);
            return { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius };
        };
        const obstacles = [
            ...units.map((place) => mark(place.loc, outerRadiusOf(place))),
            ...osm.filter(({ loc }) => !unitKeys.has(keyOf(loc))).map((node) => mark(node.loc, osmRadiusOf(node)))
        ];
        const blocks = [
            ...(centered ? [{ ...unitTextOf(centered), isRequired: true }] : []),
            ...toAlign.filter((place) => place !== centered).map(unitTextOf),
            ...aligned.map(unitTextOf),
            ...osmAlone.map((node) => osmText(node, osmSourcesOf)),
            ...gone.map(goneText),
            ...lots.map(ownersText),
            ...rqa.map((place) => rqaText(place, unitsAt.get(place.loc.join()) ?? [], sourcesOf))
        ];
        return placeTexts(blocks, obstacles);
    }

    function drawPaths(layer: d3.Selection<SVGGElement>, className: string, data: StyledPath[]) {
        const group = layer.selectAll<SVGGElement, string>(`g.${className}`)
            .data([className])
            .join('g')
            .attr('class', className);
        group.selectAll<SVGPathElement, StyledPath>('path')
            .data(data.filter(({ d }) => d))
            .join('path')
            .attr('class', (path) => path.className)
            .attr('d', ({ d }) => d)
            .attr('fill', ({ fill }) => fill ?? 'none')
            .attr('stroke', ({ stroke }) => stroke ?? 'none')
            .attr('stroke-width', ({ strokeWidth }) => strokeWidth ?? null)
            .attr('stroke-dasharray', ({ dash }) => dash ?? null)
            .attr('stroke-linecap', ({ linecap }) => linecap ?? null)
            .attr('opacity', ({ opacity }) => opacity ?? null);
    }

    /** Rings of the OSM addresses, one element for each: iD marks the elements with the id of the node under the mouse,
     * the selected ones and the highlighted ones (80_app.css). On aligned units, only these ones are visible. */
    function drawOsmAddresses(layer: d3.Selection<SVGGElement>, nodes: osmNode[], units: Place<PlacedUnit>[]) {
        const alignedKeys = new Set(units.filter(isSettled).map(({ loc }) => keyOf(loc)));
        const group = layer.selectAll<SVGGElement, string>('g.osm-addresses')
            .data(['osm-addresses'])
            .join('g')
            .attr('class', 'osm-addresses');
        const selectedIds = context.selectedIDs();
        group.selectAll<SVGCircleElement, osmNode>('circle')
            .data(nodes, ({ id }) => id)
            .join((enter) => enter.append('circle').attr('class', ({ id }) => `osm-address ${id}`))
            .classed('selected', ({ id }) => selectedIds.includes(id))
            .attr('r', _rings.osmAddress.radius)
            .attr('fill', 'none')
            .attr('stroke', RINGS.osmAddress.stroke)
            .attr('stroke-width', _rings.osmAddress.strokeWidth)
            .attr('opacity', ({ loc }) => (alignedKeys.has(keyOf(loc)) ? 0 : RINGS.osmAddress.opacity))
            .attr('transform', svgPointTransform(projection));
        _ringIds = new Set(nodes.map(({ id }) => id));
    }

    function drawDraggedPoint(layer: d3.Selection<SVGGElement>, loc: Vec2 | undefined) {
        layer.selectAll<SVGCircleElement, { loc: Vec2 }>('circle.dragged-point')
            .data(loc ? [{ loc }] : [])
            .join('circle')
            .attr('class', 'dragged-point')
            .attr('r', DRAGGED_POINT.radius)
            .attr('fill', DRAGGED_POINT.fill)
            .attr('stroke', DRAGGED_POINT.stroke)
            .attr('stroke-width', DRAGGED_POINT.strokeWidth)
            .attr('stroke-opacity', DRAGGED_POINT.strokeOpacity)
            .attr('transform', svgPointTransform(projection));
    }

    /** Follow what iD does without drawing the layers: the edits of OSM, the start and the end of a drag, and the markers
     * to hide under the rings */
    function followOsm() {
        const isDrawn = context.graph() === _drawnGraph && Boolean(draggedLoc(context)) === _isDragging;
        if (_layer && !isDrawn) drawAddressValidation(_layer);
        const osm = context.surface().selectAll('.layer-osm');
        osm.selectAll<SVGGElement, osmNode>('g.point').classed('under-ring', (node) => _ringIds.has(node.id) && isAddressPoint(node.tags));
        osm.selectAll<SVGTextElement, { entity: osmNode }>('.pointlabel, .pointlabel-halo')
            .classed('under-ring', ({ entity }) => _ringIds.has(entity.id));
    }

    function drawTexts(layer: d3.Selection<SVGGElement>, blocks: PlacedText[]) {
        const group = layer.selectAll<SVGGElement, string>('g.registry-texts')
            .data(['registry-texts'])
            .join('g')
            .attr('class', 'registry-texts');
        group.selectAll<SVGTextElement, PlacedText>('text')
            .data(blocks, ({ id }) => id)
            .join('text')
            .attr('class', ({ className }) => className)
            .attr('text-anchor', ({ position }) => position.anchor)
            // Not an attribute: the style of iD for the texts of the map (20_map.css) has priority over it
            .style('opacity', ({ opacity }) => opacity ?? null)
            .selectAll<SVGTSpanElement, Line & { x: number; y: number }>('tspan')
            // The baseline of a line is at four fifths of its height
            .data(({ lines, position: { x, top } }) => lines.map((line, i) => ({ ...line, x, y: top + (i + 0.8) * LINE_HEIGHT })))
            .join('tspan')
            .attr('x', ({ x }) => x)
            .attr('y', ({ y }) => y)
            .attr('fill', ({ color }) => color)
            .text(({ text }) => text);
    }

    /** Draw what takes the clicks on the units and on the RQA points following them, bound to the items of the units, and on
     * the RQA points alone, bound to their own: the behaviors of iD read them on the clicked element */
    function drawTargets(places: Place<PlacedUnit>[], rqaPoints: PlacedRqaPoint[]) {
        const itemOf = ({ members }: Place<PlacedUnit>) => {
            const firstId = members.reduce((first, { id }) => (id < first ? id : first), members[0].id);
            return getService()!.getError(firstId)!;
        };
        drawTouchLayer('registry-units', places.map(itemOf));
        const followed = places.map((place) => ({ place, points: getService()!.rqaPointsOf(place.members) }));
        const followedIds = new Set(followed.flatMap(({ points }) => points).map(({ id }) => id));
        const alone = rqaPoints.filter((point) => !followedIds.has(point.id) && getService()!.isAlone(point));
        drawTouchLayer('rqa-points', [
            ...followed.flatMap(({ place, points: [point] }) => {
                const isDrawn = point && !isSamePoint(point.loc, place.loc) && !getService()!.isRepeated(point);
                return isDrawn ? [Object.assign(itemOf(place), { loc: point.loc })] : [];
            }),
            ...alone.map(({ id }) => getService()!.getError(id)!)
        ]);
    }

    function drawTouchLayer(name: 'registry-units' | 'rqa-points', items: RegistryItem[]) {
        const surface = context.surface();
        if (!surface || surface.empty()) return;
        const color = context.getDebug('target') ? 'pink' : 'nocolor';
        // Where `behaviorDrag` looks for what it drags
        for (const item of items) Object.assign(item, { properties: { entity: item } });
        surface.selectAll<SVGGElement, unknown>(`.data-layer.touch .layer-touch.${name}`)
            .selectAll<SVGCircleElement, RegistryItem>('circle')
            .data(items, ({ id }) => id)
            .join('circle')
            .attr('class', ({ id, service }) => `qaItem ${service} target ${color} itemId-${id}`)
            .attr('r', name === 'rqa-points' ? RQA_TARGET_RADIUS : TARGET_RADIUS)
            .attr('transform', svgPointTransform(projection));
    }

    function drawAddressValidation(selection: d3.Selection<SVGGElement>) {
        const service = getService();
        _isStale = false;
        if (!_layer) {
            context.map().on('drawn.address-validation', followOsm);
            context.on('enter.address-validation', followOsm);
        }
        const dragged = draggedLoc(context);
        _layer = selection;
        _drawnGraph = context.graph();
        _isDragging = Boolean(dragged);
        const isShown = _isEnabled && service && service.status() !== 'off' && context.map().editableDataEnabled();
        if (!isShown) {
            selection.selectAll('*').remove();
            _ringIds = new Set();
            drawTargets([], []);
            return;
        }
        service.loadTiles(projection);

        _rings = placeRings(pixelsPerMeter());
        const extent = viewExtent();
        const isLeft = ({ loc }: { loc: Vec2 }) => !dragged || !isSamePoint(loc, dragged);
        const isDetailed = context.map().zoom() >= MIN_DETAIL_ZOOM;
        const lots = service.lots(extent);
        const places = placesOf(service.units(extent), ({ loc }) => loc);
        const units = places.filter(isLeft);
        const rqaPoints = service.rqaPoints(extent).filter((point) => !service.isRepeated(point));
        const rqa = placesOf(rqaPoints, ({ loc }) => loc).filter(isLeft);
        const osm = doorsIn(context, extent).filter(({ tags }) => tags['addr:housenumber']).filter(isLeft);
        const ringed = new Set([...units, ...osm].map(({ loc }) => keyOf(loc)));
        /** Whether the texts and the links are there: they would hide where a point is dragged */
        const isWritten = isDetailed && !dragged;
        const sourcesOf = addressSourcesAround(context, extent);
        _missingKeys = new Set(units
            .filter((place) => isSettled(place) && areMissingInOsm(context, place.members, sourcesOf))
            .map(({ loc }) => keyOf(loc)));
        const toRemove = locsToRemove(extent).filter((loc) => isLeft({ loc }));
        _toRemoveKeys = new Set(toRemove.map(keyOf));
        // Nothing is to complete in an address to remove
        _incompleteKeys = new Set(addressesToComplete(osm).map(({ loc }) => keyOf(loc)).filter((key) => !_toRemoveKeys.has(key)));
        const gone = isWritten ? goneAddresses(extent) : [];
        const stacks = isWritten ? units.filter(({ members }) => members.length > 1) : [];

        drawOsmAddresses(selection, osm, units);
        drawPaths(selection, 'registry-shapes', [
            ...lotPaths(lots),
            ...toCheckPaths(extent),
            ...incompletePaths(osm),
            ...toRemovePaths(toRemove),
            ...(isWritten ? [...doorPaths(units), ...warningPaths(extent)] : []),
            ...rqaPaths(rqa.filter(({ loc }) => !ringed.has(keyOf(loc)))),
            ...unitPaths(units, rqa),
            ...gonePaths(gone)
        ]);
        drawPaths(selection, 'registry-counts', countPaths(stacks));
        drawTexts(selection, [...(isWritten ? texts(lots, units, rqa, osm, gone, sourcesOf) : []), ...stacks.map(countText)]);
        drawDraggedPoint(selection, dragged);
        // The dragged ones too: their target takes the events of the mouse
        drawTargets(isDetailed ? places : [], isDetailed ? rqaPoints : []);
    }

    function enabled(): boolean;
    function enabled(value: boolean): void;
    function enabled(value?: boolean) {
        if (value === undefined) return _isEnabled;
        _isEnabled = value;
        const selectedId = context.selectedErrorID();
        if (!value && selectedId && _service?.getError(selectedId)) context.enter(modeBrowse(context));
        dispatch.call('change');
    }
    drawAddressValidation.enabled = enabled;

    /** Draw the last changes at once, instead of with the next ones */
    drawAddressValidation.redraw = () => redrawIfStale.flush();

    return drawAddressValidation;
}
