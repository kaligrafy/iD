import {
    COMPLETENESS_TASKS,
    COMPLETENESS_ZONES_PREF,
    SELECTED_COMPLETENESS_ZONE_PREF,
    getSelectedCompletenessZone
} from '../core/completeness_zones';
import type { CompletenessZone } from '../core/completeness_zones';
import { prefs } from '../core/preferences';
import type { Projection } from '../geo/raw_mercator';
import type { Vec2 } from '../geo/vector';
import { svgPath } from './helpers';

type Shape = { type: 'Feature'; properties: { className: string; zoneId?: string }; geometry: { type: string; coordinates: unknown } };

function zoneShape(zone: CompletenessZone): Shape {
    const certified = COMPLETENESS_TASKS.filter((task) => zone.tasks[task]).length;
    let className = 'completeness-zone';
    if (certified === COMPLETENESS_TASKS.length) className += ' complete';
    else if (certified > 0) className += ' partial';
    return { type: 'Feature', properties: { className, zoneId: zone.id }, geometry: { type: 'Polygon', coordinates: [[...zone.ring, zone.ring[0]]] } };
}

/**
 * Map layer of the completeness zones (fork): the outline of the selected zone, no zone when
 * none is selected, and the polygon being drawn. Only a band along the outline takes clicks (see
 * `onZoneClick`), in the browse and select modes: inside the zone, and while drawing, clicks
 * reach the map.
 * @param projection - the map projection
 */
export function svgCompletenessZones(projection: Projection) {
    let _container: any = null;
    let _draft: Vec2[] = [];
    let _onZoneClick: (zoneId: string) => void = () => {};

    function render() {
        if (!_container) return;
        let layer = _container.selectAll('.layer-completeness-zones').data([0]);
        layer = layer.enter().append('g').attr('class', 'layer-completeness-zones').merge(layer);

        const selected = getSelectedCompletenessZone();
        const shapes = selected ? [zoneShape(selected)] : [];
        if (_draft.length >= 2) {
            shapes.push({ type: 'Feature', properties: { className: 'completeness-zone-draft' }, geometry: { type: 'LineString', coordinates: _draft } });
        }
        const paths = layer.selectAll('path.completeness-zone-shape').data(shapes);
        paths.exit().remove();
        paths.enter().append('path')
            .merge(paths)
            .attr('class', (d: Shape) => 'completeness-zone-shape ' + d.properties.className)
            .attr('d', svgPath(projection).geojson);

        const targets = layer.selectAll('path.completeness-zone-target').data(shapes.filter((shape) => shape.properties.zoneId));
        targets.exit().remove();
        targets.enter().append('path')
            .attr('class', 'completeness-zone-target')
            .on('click', (d3_event: MouseEvent, d: Shape) => {
                d3_event.stopPropagation();
                _onZoneClick(d.properties.zoneId!);
            })
            .merge(targets)
            .attr('d', svgPath(projection).geojson);
    }

    function drawCompletenessZones(selection: any) {
        _container = selection;
        render();
    }

    /**
     * Show the polygon being drawn, or nothing with an empty array.
     * @param points - its [lon, lat] vertices, then the mouse location
     */
    drawCompletenessZones.draft = function(points: Vec2[]) {
        _draft = points;
        render();
    };

    /**
     * Set what a click on the outline of a zone does.
     * @param callback - receives the id of the zone
     */
    drawCompletenessZones.onZoneClick = function(callback: (zoneId: string) => void) {
        _onZoneClick = callback;
        return drawCompletenessZones;
    };

    prefs.onChange(COMPLETENESS_ZONES_PREF, render);
    prefs.onChange(SELECTED_COMPLETENESS_ZONE_PREF, render);

    return drawCompletenessZones;
}
