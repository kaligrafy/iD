import {
    COMPLETENESS_ZONE_AREA_DECIMALS,
    COMPLETENESS_TASKS,
    COMPLETENESS_ZONES_PREF,
    SELECTED_COMPLETENESS_ZONE_PREF,
    completeCompletenessTask,
    completenessZoneAreaSquareKm,
    completenessZoneExtent,
    completenessZonesGeoJSON,
    getCompletenessZones,
    getSelectedCompletenessZone,
    removeCompletenessZone,
    reopenCompletenessTask,
    setSelectedCompletenessZone
} from '../../core/completeness_zones';
import type { CompletenessTask, CompletenessZone } from '../../core/completeness_zones';
import { localizer, t } from '../../core/localizer';
import { prefs } from '../../core/preferences';
import { geoOffsetToMeters } from '../../geo/geo';
import { modeDrawCompletenessZone } from '../../modes/draw_completeness_zone';
import { uiSection } from '../section';

const FLASH_DURATION_MS = 6000;
const EXPORT_FILE_NAME = 'completeness-zones.geojson';
const SECTION_ID = 'map-data-completeness-zones';

/**
 * Map data section of the completeness zones (fork): draw a zone, select one, certify each of
 * its tasks complete or reopen it, zoom to or delete a zone, and export all zones as GeoJSON.
 * @param context - the iD application context
 * @returns the section
 */
export function uiSectionCompletenessZones(context: any) {
    // uiSection is authored in JS; its fluent setters are not visible to TS
    const section: any = (uiSection(SECTION_ID, context) as any)
        .label(() => t.append('map_data.completeness_zones.title'))
        .disclosureContent(renderDisclosureContent);

    function formatDate(iso: string) {
        return new Date(iso).toLocaleDateString(localizer.localeCode());
    }

    function flash(messageKey: string) {
        context.ui().flash
            .duration(FLASH_DURATION_MS)
            .iconName('#iD-icon-data')
            .iconClass('')
            .label(t.append('map_data.completeness_zones.' + messageKey))();
    }

    function certify(zone: CompletenessZone, task: CompletenessTask) {
        const history = context.history();
        const difference = history.difference();
        const source = context.background().baseLayerSource();
        const result = completeCompletenessTask({
            zoneId: zone.id,
            task,
            candidates: history.intersects(completenessZoneExtent(zone)),
            graph: context.graph(),
            changed: [
                ...[...difference.created(), ...difference.modified()].map((entity: any) => ({ entity, graph: context.graph() })),
                ...difference.deleted().map((entity: any) => ({ entity, graph: history.base() }))
            ],
            isLoaded: (loc) => Boolean(context.connection()?.isDataLoaded(loc)),
            imagery: { id: source.id, name: source.name(), offset_meters: geoOffsetToMeters(source.offset()) }
        });
        if (result !== 'ok') flash(result);
    }

    /** Download the zones as a GeoJSON file. */
    function exportZones() {
        const blob = new Blob([JSON.stringify(completenessZonesGeoJSON(getCompletenessZones()), null, 1)], { type: 'application/geo+json' });
        const link = document.createElement('a');
        link.href = URL.createObjectURL(blob);
        link.download = EXPORT_FILE_NAME;
        link.click();
        URL.revokeObjectURL(link.href);
    }

    function deleteZone(zone: CompletenessZone) {
        if (window.confirm(t('map_data.completeness_zones.delete_confirm'))) removeCompletenessZone(zone.id);
    }

    function renderDisclosureContent(selection: any) {
        let container = selection.selectAll('.completeness-zones-container').data([0]);
        container = container.enter().append('div').attr('class', 'completeness-zones-container').merge(container);
        container.selectAll('*').remove();

        container.append('button')
            .attr('class', 'button completeness-zones-draw')
            .on('click', () => context.enter(modeDrawCompletenessZone(context)))
            .call(t.append('map_data.completeness_zones.draw'));
        container.append('div')
            .attr('class', 'editing-option-description')
            .call(t.append('map_data.completeness_zones.draw_description'));

        const zones = getCompletenessZones();
        if (!zones.length) {
            container.append('div').attr('class', 'editing-option-description').call(t.append('map_data.completeness_zones.empty'));
            return;
        }
        container.append('button')
            .attr('class', 'button completeness-zones-export')
            .on('click', exportZones)
            .call(t.append('map_data.completeness_zones.export'));
        const selected = getSelectedCompletenessZone();
        const items = container.append('ul').attr('class', 'layer-list completeness-zones-list')
            .selectAll('li').data(zones).enter().append('li')
            .classed('active', (zone: CompletenessZone) => zone.id === selected?.id);
        const label = items.append('label');
        label.append('input')
            .attr('type', 'radio')
            .attr('name', 'completeness-zone')
            .property('checked', (zone: CompletenessZone) => zone.id === selected?.id)
            // a radio cannot be unchecked: a click on the selected zone deselects it
            .on('click', (_event: Event, zone: CompletenessZone) => {
                setSelectedCompletenessZone(zone.id === getSelectedCompletenessZone()?.id ? null : zone.id);
            });
        label.append('span').text((zone: CompletenessZone) => t('map_data.completeness_zones.zone', { date: formatDate(zone.created_at) }));
        items.append('button')
            .attr('class', 'button completeness-zone-zoom')
            .on('click', (_event: Event, zone: CompletenessZone) => context.map().zoomToEase(completenessZoneExtent(zone)))
            .call(t.append('map_data.completeness_zones.zoom'));
        items.append('button')
            .attr('class', 'button completeness-zone-delete')
            .on('click', (_event: Event, zone: CompletenessZone) => deleteZone(zone))
            .call(t.append('map_data.completeness_zones.delete'));

        if (!selected) return;
        const area = new Intl.NumberFormat(localizer.localeCode(), { maximumFractionDigits: COMPLETENESS_ZONE_AREA_DECIMALS }).format(completenessZoneAreaSquareKm(selected));
        container.append('div')
            .attr('class', 'completeness-zone-area')
            .text(t('map_data.completeness_zones.area', { area }));
        const tasks = container.append('ul').attr('class', 'completeness-zone-tasks')
            .selectAll('li').data(COMPLETENESS_TASKS).enter().append('li')
            .classed('complete', (task: CompletenessTask) => Boolean(selected.tasks[task]));
        tasks.append('span')
            .attr('class', 'completeness-zone-task-name')
            .text((task: CompletenessTask) => t('map_data.completeness_zones.tasks.' + task));
        tasks.append('span')
            .attr('class', 'completeness-zone-task-status')
            .text((task: CompletenessTask) => {
                const completion = selected.tasks[task];
                return completion
                    ? t('map_data.completeness_zones.completed_on', { date: formatDate(completion.completed_at) })
                    : t('map_data.completeness_zones.to_do');
            });
        tasks.append('button')
            .attr('class', 'button')
            .on('click', (_event: Event, task: CompletenessTask) => {
                if (selected.tasks[task]) reopenCompletenessTask(selected.id, task);
                else certify(selected, task);
            })
            .text((task: CompletenessTask) => t(selected.tasks[task] ? 'map_data.completeness_zones.reopen' : 'map_data.completeness_zones.complete'));
    }

    /** Select a zone, then show this section, unfolded and scrolled to, in the Map Data pane. */
    function reveal(zoneId: string) {
        setSelectedCompletenessZone(zoneId);
        // The disclosure key and its preference follow uiSection and uiDisclosure
        prefs(`disclosure.${SECTION_ID.replace(/-/g, '_')}.expanded`, 'true');
        section.disclosure()?.expanded(true);
        const pane = context.container().select('.map-data-pane');
        if (!pane.classed('shown')) context.ui().togglePanes(pane);
        section.reRender();
        // Scroll the pane only: `scrollIntoView` also scrolls the map's containers, whose
        // overflow is hidden but scrollable, and the map would then place the pointer off
        // the cursor (it caches its position on the page, see `utilFastMouse`)
        const node = section.selection().node();
        const paneContent = pane.select('.pane-content').node();
        if (!node || !paneContent) return;
        const top = paneContent.scrollTop + node.getBoundingClientRect().top - paneContent.getBoundingClientRect().top;
        paneContent.scrollTo({ top, behavior: 'smooth' });
    }

    context.layers().layer('completeness-zones').onZoneClick(reveal);
    prefs.onChange(COMPLETENESS_ZONES_PREF, section.reRender);
    prefs.onChange(SELECTED_COMPLETENESS_ZONE_PREF, section.reRender);

    return section;
}
