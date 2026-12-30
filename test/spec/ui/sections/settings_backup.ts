import { select as d3_select } from 'd3-selection';
import { prefs } from '../../../../modules/core/preferences';
import { BACKUP_TYPE, type SettingsMap } from '../../../../modules/core/settings_backup';
import { geoOffsetToMeters } from '../../../../modules/geo';
import {
    CUSTOM_ENTRIES_PREF,
    CUSTOM_ENTRY_NAME_PREF,
    CUSTOM_TEMPLATE_PREF,
    customBackgroundEntries
} from '../../../../modules/renderer/background_custom_entries';
import { uiSectionSettingsBackup } from '../../../../modules/ui/sections';
import { utilStringQs } from '../../../../modules/util';

describe('ui/sections/settings_backup', () => {
    const FORMER = { name: 'Former', template: 'https://former.example/{zoom}/{x}/{y}.png', privateUrl: false, imageryUsedName: '' };
    const NEW = { name: 'New', template: 'https://new.example/{zoom}/{x}/{y}.png', privateUrl: false, imageryUsedName: '', offsetMeters: [3, -2] };
    const MAP = '18.00/45.50000/-73.60000';

    const settingsOf = (entry: typeof FORMER): SettingsMap => ({
        [CUSTOM_ENTRIES_PREF]: JSON.stringify([entry]),
        [CUSTOM_ENTRY_NAME_PREF]: entry.name,
        [CUSTOM_TEMPLATE_PREF]: entry.template
    });

    /** Import these settings. The page is not loaded again: jsdom does not do it. */
    async function importSettings(data: SettingsMap) {
        const container = d3_select('body').append('div');
        const section = uiSectionSettingsBackup(iD.coreContext().assetPath('../dist/').init());
        section.disclosureExpanded(true);
        container.call(section.render);
        const input = container.select('.settings-backup-import-input').node() as HTMLInputElement;
        const file = new File([JSON.stringify({ type: BACKUP_TYPE, version: 1, data })], 'id-settings.json');
        Object.defineProperty(input, 'files', { value: [file] });
        input.dispatchEvent(new Event('change'));
        await vi.waitFor(() => expect(prefs(CUSTOM_ENTRIES_PREF)).toBe(data[CUSTOM_ENTRIES_PREF]));
        container.remove();
    }

    /** Background shown once iD is loaded with the current address and settings */
    async function shownBackground() {
        const background = iD.coreContext().assetPath('../dist/').init().background();
        await background.init();
        const source = background.baseLayerSource();
        return {
            id: source.id,
            template: source.template(),
            offsetMeters: geoOffsetToMeters(source.offset()).map((meters: number) => Math.round(meters))
        };
    }

    beforeEach(() => {
        localStorage.clear();
        // baseLayerSource needs the imagery blocklists of the OSM service
        iD.services.osm = iD.serviceOsm;
        for (const [key, value] of Object.entries(settingsOf(FORMER))) prefs(key, value);
    });

    afterEach(() => {
        Reflect.deleteProperty(iD.services, 'osm');
        window.location.hash = '#background=none';
        localStorage.clear();
    });

    it('shows the imported custom background instead of the former one', async () => {
        window.location.hash = `#map=${MAP}&background=custom:${FORMER.template}&offset=10,10`;
        await importSettings(settingsOf(NEW));
        expect(await shownBackground()).toEqual({ id: 'custom', template: NEW.template, offsetMeters: NEW.offsetMeters });
        expect(prefs(CUSTOM_TEMPLATE_PREF)).toBe(NEW.template);
        expect(utilStringQs(window.location.hash).map).toBe(MAP);
    });

    it('keeps the imported offset of the custom background already shown', async () => {
        window.location.hash = `#map=${MAP}&background=custom:${NEW.template}&offset=10,10`;
        await importSettings(settingsOf(NEW));
        expect((await shownBackground()).offsetMeters).toEqual(NEW.offsetMeters);
        expect(customBackgroundEntries()).toEqual([NEW]);
    });

    it('uses the imported hidden features instead of the ones of the address', async () => {
        window.location.hash = `#map=${MAP}&background=none&disable_features=points`;
        await importSettings({ ...settingsOf(NEW), 'disabled-features': 'buildings' });
        const features = iD.coreContext().assetPath('../dist/').init().features();
        features.init();
        expect(features.disabled()).toEqual(['buildings']);
    });

    it.each([
        { description: 'another background, with its offset', hash: `#map=${MAP}&background=Bing&offset=10,10` },
        { description: 'the default background', hash: `#map=${MAP}` }
    ])('keeps showing $description', async ({ hash }) => {
        window.location.hash = hash;
        await importSettings(settingsOf(NEW));
        expect(window.location.hash).toBe(hash);
    });

    it('shows no custom background when the imported one is empty', async () => {
        window.location.hash = `#map=${MAP}&background=custom:${FORMER.template}&offset=10,10`;
        await importSettings({ ...settingsOf(NEW), [CUSTOM_TEMPLATE_PREF]: '' });
        expect(window.location.hash).toBe(`#map=${MAP}`);
    });
});
