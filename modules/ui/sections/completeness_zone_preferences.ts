import {
    RANDOM_ZONE_HEIGHT_PREF,
    RANDOM_ZONE_REQUIREMENTS,
    RANDOM_ZONE_REQUIREMENT_PREF,
    RANDOM_ZONE_WIDTH_PREF,
    randomZoneRequirement,
    randomZoneSizeMeters
} from '../../core/completeness_regions';
import type { RandomZoneRequirement } from '../../core/completeness_regions';
import { t } from '../../core/localizer';
import { prefs } from '../../core/preferences';
import { uiSection } from '../section';

/**
 * Preferences of the random completeness zones (fork): their width and height in metres, and
 * what a random zone must hold, one choice among the requirements.
 * @param context - the iD application context
 * @returns the section
 */
export function uiSectionCompletenessZonePreferences(context: any) {
    // uiSection is authored in JS; its fluent setters are not visible to TS
    const section: any = (uiSection('preferences-completeness-zones', context) as any)
        .label(() => t.append('preferences.completeness_zones.title'))
        .disclosureContent(renderDisclosureContent);

    /** Store a size typed by the user; an empty or invalid value falls back to the default. */
    function setSize(key: string, value: string) {
        const meters = Number(value);
        prefs(key, Number.isFinite(meters) && meters > 0 ? String(meters) : null);
        section.reRender();
    }

    function renderDisclosureContent(selection: any) {
        let container = selection.selectAll('.completeness-zone-preferences').data([0]);
        container = container.enter().append('div').attr('class', 'display-options-container completeness-zone-preferences').merge(container);
        container.selectAll('*').remove();

        const size = randomZoneSizeMeters();
        [
            { key: RANDOM_ZONE_WIDTH_PREF, label: 'preferences.completeness_zones.width', value: size.width },
            { key: RANDOM_ZONE_HEIGHT_PREF, label: 'preferences.completeness_zones.height', value: size.height }
        ].forEach(({ key, label, value }) => {
            const control = container.append('label').attr('class', 'display-control');
            control.call(t.append(label));
            control.append('input')
                .attr('type', 'number')
                .attr('min', 1)
                .attr('step', 1)
                .property('value', value)
                .on('change', (event: Event) => setSize(key, (event.target as HTMLInputElement).value));
        });

        container.append('div')
            .attr('class', 'completeness-zone-requirement-title')
            .call(t.append('preferences.completeness_zones.requirement.title'));
        const selected = randomZoneRequirement();
        RANDOM_ZONE_REQUIREMENTS.forEach((requirement: RandomZoneRequirement) => {
            const control = container.append('label').attr('class', 'display-control completeness-zone-requirement');
            control.append('input')
                .attr('type', 'radio')
                .attr('name', 'completeness-zone-requirement')
                .property('checked', requirement === selected)
                .on('change', () => prefs(RANDOM_ZONE_REQUIREMENT_PREF, requirement));
            control.call(t.append('preferences.completeness_zones.requirement.' + requirement));
        });
        container.append('div')
            .attr('class', 'editing-option-description')
            .call(t.append('preferences.completeness_zones.requirement.description'));
    }

    return section;
}
