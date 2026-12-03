import {
    COMPLETENESS_REGIONS_PREF,
    addCompletenessRegion,
    getCompletenessRegions,
    randomPointInRegion,
    randomZoneRequirement,
    randomZoneSizeMeters,
    rectangleAround,
    regionRingsOf,
    removeCompletenessRegion,
    zoneHoldsFeatures
} from '../../core/completeness_regions';
import type { CompletenessRegion } from '../../core/completeness_regions';
import {
    COMPLETENESS_ZONE_AREA_DECIMALS,
    COMPLETENESS_TASKS,
    addCompletenessZone,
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
import { coreGraph } from '../../core/graph';
import { localizer, t } from '../../core/localizer';
import { prefs } from '../../core/preferences';
import { geoExtent } from '../../geo/extent';
import { geoOffsetToMeters } from '../../geo/geo';
import type { Vec2 } from '../../geo/vector';
import type { OsmEntity } from '../../osm';
import { utilDisplayName } from '../../util';
import { modeDrawCompletenessZone } from '../../modes/draw_completeness_zone';
import { uiSection } from '../section';

const FLASH_DURATION_MS = 6000;
const EXPORT_FILE_NAME = 'completeness-zones.geojson';
const SECTION_ID = 'map-data-completeness-zones';
/** Random zones drawn in a region before giving up, each one loading its data from the OSM API (chosen by us) */
const MAX_RANDOM_ZONE_ATTEMPTS = 20;
/**
 * Size of the area loaded around a random zone, in zone sizes: the OSM API returns the ways
 * with a node in the box, so a box larger than the zone also catches the long segments that
 * cross the zone without a node in it.
 */
const RANDOM_ZONE_LOAD_FACTOR = 3;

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

    /** Entities of an OSM API call, outside the editing graph. */
    function loadEntities(path: string): Promise<OsmEntity[]> {
        return new Promise((resolve, reject) => {
            context.connection().loadFromAPI(path, (error: Error | null, entities: OsmEntity[]) => {
                if (error) reject(error);
                else resolve(entities);
            }, { skipSeen: false });
        });
    }

    /** The selected feature with its nodes and members, loaded from OSM when the graph misses some. */
    async function selectedFeatureGraph(id: string): Promise<coreGraph> {
        const graph = context.graph();
        const entity = graph.entity(id);
        if (entity.type !== 'relation' || entity.isComplete(graph)) return graph;
        const entities: OsmEntity[] = await new Promise((resolve, reject) => {
            context.connection().loadEntity(id, (error: Error | null, result: { data: OsmEntity[] }) => {
                if (error) reject(error);
                else resolve(result.data);
            });
        });
        return new coreGraph(entities);
    }

    /** Copy the selected area, multipolygon or boundary as a region. */
    async function addSelectedRegion() {
        const ids = context.selectedIDs();
        if (ids.length !== 1 || !['w', 'r'].includes(ids[0][0])) {
            flash('select_region');
            return;
        }
        try {
            const graph = await selectedFeatureGraph(ids[0]);
            const entity = graph.entity(ids[0]);
            const rings = regionRingsOf(entity, graph);
            if (!rings.length) {
                flash('select_region');
                return;
            }
            addCompletenessRegion({ id: entity.id, name: utilDisplayName(entity) || entity.id, rings });
        } catch (error) {
            console.error(error);
            flash('load_failed');
        }
    }

    /**
     * Whether a random zone holds the OSM features required in the preferences, loaded from the
     * API around it; with no requirement, nothing is loaded.
     * @param ring - the zone
     * @param center - its centre
     */
    async function holdsFeatures(ring: Vec2[], center: Vec2): Promise<boolean> {
        const requirement = randomZoneRequirement();
        if (requirement === 'none') return true;
        const { width, height } = randomZoneSizeMeters();
        const box = rectangleAround(center, width * RANDOM_ZONE_LOAD_FACTOR, height * RANDOM_ZONE_LOAD_FACTOR);
        const entities = await loadEntities('/api/0.6/map.json?bbox=' + geoExtent(box[0], box[2]).toParam());
        return zoneHoldsFeatures(ring, entities, requirement);
    }

    /**
     * Draw a random zone of the size set in the preferences, centred in the region, that holds
     * OSM features (a highway, when the preference asks for one); select it and zoom to it.
     */
    async function addRandomZone(region: CompletenessRegion, button: HTMLButtonElement) {
        const { width, height } = randomZoneSizeMeters();
        button.disabled = true;
        try {
            for (let attempt = 0; attempt < MAX_RANDOM_ZONE_ATTEMPTS; attempt++) {
                const center = randomPointInRegion(region);
                if (!center) break;
                const ring = rectangleAround(center, width, height);
                if (await holdsFeatures(ring, center)) {
                    const zone = addCompletenessZone(ring);
                    context.map().zoomToEase(completenessZoneExtent(zone));
                    return;
                }
            }
            flash('no_random_zone');
        } catch (error) {
            console.error(error);
            flash('load_failed');
        } finally {
            button.disabled = false;
        }
    }

    function renderRegions(container: any) {
        container.append('h4').call(t.append('map_data.completeness_zones.regions'));
        container.append('button')
            .attr('class', 'button completeness-regions-add')
            .on('click', addSelectedRegion)
            .call(t.append('map_data.completeness_zones.add_region'));
        container.append('div')
            .attr('class', 'editing-option-description')
            .call(t.append('map_data.completeness_zones.add_region_description'));
        const items = container.append('ul').attr('class', 'layer-list completeness-regions-list')
            .selectAll('li').data(getCompletenessRegions()).enter().append('li');
        items.append('span')
            .attr('class', 'completeness-region-name')
            .text((region: CompletenessRegion) => region.name);
        items.append('button')
            .attr('class', 'button completeness-region-random')
            .on('click', function(this: HTMLButtonElement, _event: Event, region: CompletenessRegion) { addRandomZone(region, this); })
            .call(t.append('map_data.completeness_zones.random_zone'));
        items.append('button')
            .attr('class', 'button completeness-region-delete')
            .on('click', (_event: Event, region: CompletenessRegion) => removeCompletenessRegion(region.id))
            .call(t.append('map_data.completeness_zones.delete'));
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
        renderRegions(container);

        container.append('h4').call(t.append('map_data.completeness_zones.zones'));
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
    prefs.onChange(COMPLETENESS_REGIONS_PREF, section.reRender);
    prefs.onChange(SELECTED_COMPLETENESS_ZONE_PREF, section.reRender);

    return section;
}
