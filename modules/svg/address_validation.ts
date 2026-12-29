import { polygonArea as d3_polygonArea, polygonCentroid as d3_polygonCentroid } from 'd3-polygon';
import { groupBy, maxBy, minBy, partition, throttle } from 'es-toolkit';

import { addressSourcesAround, type SourcesOf } from '../behavior/address_sources';
import { placeDoor } from '../behavior/registry_links';
import { warnedLoc, warningsLeft } from '../behavior/registry_warnings';
import { isSamePoint } from '../core/registry_doors';
import { shapeContains, type PlacedRqaPoint, type PlacedUnit } from '../core/registry_lots';
import type { Lot } from '../core/registry_types';
import { geoExtent, geoVecLength } from '../geo';
import type { Projection } from '../geo/raw_mercator';
import type { Vec2 } from '../geo/vector';
import { modeBrowse } from '../modes/browse';
import { services } from '../services';
import type { RegistryItem } from '../services/address_validation';
import {
    addressLabels,
    ALIGNED,
    APPROXIMATE,
    COUNT,
    DOOR_LINK,
    GONE_LOT,
    LOT,
    MIN_DETAIL_ZOOM,
    MIN_RECENT_YEAR,
    ownersLabel,
    placeLabels,
    RECENT,
    RQA_POINT,
    rqaColor,
    SELECTED,
    TO_ALIGN,
    TO_CHECK,
    unitColor,
    WARNING_LINK
} from './address_validation_styles';
import { svgPath, svgPointTransform } from './helpers';
import type { LayerDispatch } from './layers';
import { LINE_HEIGHT, placeTexts, type Line, type PlacedText, type TextBlock, type TextPosition } from './text_placement';

/** Time during which the changes of the data are drawn together, in milliseconds (chosen by us): the tiles of the map
 * come one after the other, and all of iD is drawn again each time */
const REDRAW_DELAY_MS = 100;

/** Margin around the view, in pixels: a circle whose center is a little outside is partly visible */
const VIEW_MARGIN = 20;

/** Distance between a unit and its texts, in pixels */
const TEXT_OFFSET = 14;

/** Radius of what takes the clicks on a unit, in pixels: larger than the dot of an aligned one, or of an RQA point */
const TARGET_RADIUS = 12;
const SMALL_TARGET_RADIUS = 7;

/** Largest distance between the center of a lot and its owners, in lines: they move away from the texts of its units */
const MAX_OWNERS_SHIFT = 8;

/** Units, or RQA points, with exactly the same location */
interface Place<T> {
    loc: Vec2;
    members: T[];
}

/** Path of all the objects with the same style: one element per object is four times slower in a dense borough */
interface StyledPath {
    className: string;
    d: string;
    fill?: string;
    stroke?: string;
    strokeWidth?: number;
    opacity?: number;
    dash?: string;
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

/** Whether nothing is left to do at a place */
const isAligned = ({ members }: Place<PlacedUnit>) => members.every(({ aligned }) => aligned);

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

    function viewExtent(): geoExtent {
        const [[left, top], [right, bottom]] = projection.clipExtent();
        return new geoExtent(
            projection.invert([left - VIEW_MARGIN, bottom + VIEW_MARGIN]),
            projection.invert([right + VIEW_MARGIN, top - VIEW_MARGIN])
        );
    }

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

    function rqaPaths(places: Place<PlacedRqaPoint>[]): StyledPath[] {
        return pathsByColor(places, ({ members }) => rqaColor(members[0].category), (group, fill) => ({
            className: 'rqa-point',
            d: circles(centersOf(group), RQA_POINT.radius),
            fill,
            ...RQA_POINT
        }));
    }

    function unitPaths(places: Place<PlacedUnit>[]): StyledPath[] {
        const selectedId = context.selectedErrorID();
        const [aligned, toAlign] = partition(places, isAligned);
        const colorOf = ({ members }: Place<PlacedUnit>) => unitColor(Math.max(...members.map(({ flats }) => flats ?? 0)));
        const having = (test: (unit: PlacedUnit) => boolean) => centersOf(places.filter(({ members }) => members.some(test)));
        return [
            {
                className: 'registry-recent',
                d: circles(having(({ builtYear }) => builtYear !== null && builtYear >= MIN_RECENT_YEAR), RECENT.radius),
                ...RECENT
            },
            {
                className: 'registry-approximate',
                d: circles(having(({ approximate }) => approximate), APPROXIMATE.radius),
                ...APPROXIMATE
            },
            {
                className: 'registry-selected',
                d: circles(having(({ id }) => id === selectedId), SELECTED.radius),
                ...SELECTED
            },
            ...pathsByColor(aligned, colorOf, (group, fill) => ({
                className: 'registry-aligned',
                d: circles(centersOf(group), ALIGNED.radius),
                fill,
                ...ALIGNED
            })),
            ...pathsByColor(toAlign, colorOf, (group, stroke) => ({
                className: 'registry-to-align',
                d: circles(centersOf(group), TO_ALIGN.radius),
                stroke,
                strokeWidth: TO_ALIGN.strokeWidth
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
        return [{ className: 'registry-to-check', d: circles(centers, TO_CHECK.radius), ...TO_CHECK }];
    }

    function countPaths(places: Place<PlacedUnit>[]): StyledPath[] {
        return [{ className: 'registry-count-disc', d: circles(centersOf(places), COUNT.radius), fill: COUNT.fill }];
    }

    function countText({ loc, members }: Place<PlacedUnit>): PlacedText {
        const [x, y] = projection(loc);
        const lines = [{ text: String(members.length), color: '#ffffff' }];
        return {
            id: `count-${loc}`,
            className: 'registry-count',
            lines,
            position: { x, top: centeredTop(y, lines), anchor: 'middle' }
        };
    }

    function unitText({ loc, members }: Place<PlacedUnit>, sourcesOf: SourcesOf): TextBlock {
        const [x, y] = projection(loc);
        const lines = placeLabels(members, sourcesOf);
        const top = centeredTop(y, lines);
        return {
            id: `unit-${loc}`,
            className: 'registry-labels',
            lines,
            positions: [
                { x: x + TEXT_OFFSET, top, anchor: 'start' },
                { x: x - TEXT_OFFSET, top, anchor: 'end' },
                { x, top: y + TEXT_OFFSET, anchor: 'middle' },
                { x, top: y - TEXT_OFFSET - lines.length * LINE_HEIGHT, anchor: 'middle' }
            ]
        };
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
        const lines = addressLabels(others, sourcesOf);
        // Farther when the ring of a unit is there
        const tops = [y + RQA_POINT.radius, y + TEXT_OFFSET, y - RQA_POINT.radius - lines.length * LINE_HEIGHT];
        return {
            id: `rqa-${loc}`,
            className: 'rqa-labels',
            lines,
            positions: tops.map((top) => ({ x, top, anchor: 'middle' }))
        };
    }

    function texts(lots: Lot[], units: Place<PlacedUnit>[], rqa: Place<PlacedRqaPoint>[]): PlacedText[] {
        const sourcesOf = addressSourcesAround(context, viewExtent());
        const unitsAt = new Map(units.map(({ loc, members }) => [loc.join(), members]));
        const unitTextOf = (place: Place<PlacedUnit>) => unitText(place, sourcesOf);
        const [aligned, toAlign] = partition(units, isAligned);
        // The unit where the map is centered is the one being aligned: its texts are always written
        const [[left, top], [right, bottom]] = projection.clipExtent();
        const center: Vec2 = [(left + right) / 2, (top + bottom) / 2];
        const centered = minBy(toAlign, ({ loc }) => geoVecLength(projection(loc), center));
        const marks = (places: Place<PlacedUnit>[], radius: number) => centersOf(places).map(([x, y]) => (
            { minX: x - radius, minY: y - radius, maxX: x + radius, maxY: y + radius }
        ));
        const obstacles = [...marks(toAlign, TO_ALIGN.radius), ...marks(aligned, ALIGNED.radius)];
        const blocks = [
            ...(centered ? [{ ...unitTextOf(centered), isRequired: true }] : []),
            ...toAlign.filter((place) => place !== centered).map(unitTextOf),
            ...aligned.map(unitTextOf),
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
            .attr('opacity', ({ opacity }) => opacity ?? null);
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
            .selectAll<SVGTSpanElement, Line & { x: number; y: number }>('tspan')
            // The baseline of a line is at four fifths of its height
            .data(({ lines, position: { x, top } }) => lines.map((line, i) => ({ ...line, x, y: top + (i + 0.8) * LINE_HEIGHT })))
            .join('tspan')
            .attr('x', ({ x }) => x)
            .attr('y', ({ y }) => y)
            .attr('fill', ({ color }) => color)
            .text(({ text }) => text);
    }

    /** Draw what takes the clicks on the units and on the RQA points following them, bound to the items of the units: the
     * behaviors of iD read them on the clicked element */
    function drawTargets(places: Place<PlacedUnit>[]) {
        const itemOf = ({ members }: Place<PlacedUnit>) => {
            const firstId = members.reduce((first, { id }) => (id < first ? id : first), members[0].id);
            return getService()!.getError(firstId)!;
        };
        drawTouchLayer('registry-units', places.map(itemOf));
        drawTouchLayer('rqa-points', places.flatMap((place) => {
            const [point] = getService()!.rqaPointsOf(place.members);
            return point && !isSamePoint(point.loc, place.loc) ? [Object.assign(itemOf(place), { loc: point.loc })] : [];
        }));
    }

    function drawTouchLayer(name: 'registry-units' | 'rqa-points', items: RegistryItem[]) {
        const surface = context.surface();
        if (!surface || surface.empty()) return;
        const color = context.getDebug('target') ? 'pink' : 'nocolor';
        // Where `behaviorDrag` looks for what it drags
        for (const item of items) Object.assign(item, { properties: { entity: item } });
        const isSmall = ({ units }: RegistryItem) => name === 'rqa-points' || units.every(({ aligned }) => aligned);
        surface.selectAll<SVGGElement, unknown>(`.data-layer.touch .layer-touch.${name}`)
            .selectAll<SVGCircleElement, RegistryItem>('circle')
            .data(items, ({ id }) => id)
            .join('circle')
            .attr('class', ({ id, service }) => `qaItem ${service} target ${color} itemId-${id}`)
            .attr('r', (item) => (isSmall(item) ? SMALL_TARGET_RADIUS : TARGET_RADIUS))
            .attr('transform', svgPointTransform(projection));
    }

    function drawAddressValidation(selection: d3.Selection<SVGGElement>) {
        const service = getService();
        _isStale = false;
        const isShown = _isEnabled && service && service.status() !== 'off' && context.map().editableDataEnabled();
        if (!isShown) {
            selection.selectAll('*').remove();
            drawTargets([]);
            return;
        }
        service.loadTiles(projection);

        const extent = viewExtent();
        const lots = service.lots(extent);
        const units = placesOf(service.units(extent), ({ loc }) => loc);
        const rqa = placesOf(service.rqaPoints(extent), ({ loc }) => loc);
        const isDetailed = context.map().zoom() >= MIN_DETAIL_ZOOM;
        const stacks = isDetailed ? units.filter(({ members }) => members.length > 1) : [];

        const links = isDetailed ? [...doorPaths(units), ...warningPaths(extent)] : [];
        drawPaths(selection, 'registry-shapes', [
            ...lotPaths(lots),
            ...toCheckPaths(extent),
            ...links,
            ...rqaPaths(rqa),
            ...unitPaths(units)
        ]);
        drawPaths(selection, 'registry-counts', countPaths(stacks));
        drawTexts(selection, [...(isDetailed ? texts(lots, units, rqa) : []), ...stacks.map(countText)]);
        drawTargets(isDetailed ? units : []);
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
