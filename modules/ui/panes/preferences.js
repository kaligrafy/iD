import { t } from '../../core/localizer';
import { uiPane } from '../pane';
import { uiSectionCompletenessZonePreferences } from '../sections/completeness_zone_preferences';
import { uiSectionEditingPreferences } from '../sections/editing_preferences';
import { uiSectionPrivacy } from '../sections/privacy';
import { uiSectionSettingsBackup } from '../sections/settings_backup';
import { uiSectionShortcutList } from '../sections/shortcut_list';

export function uiPanePreferences(context) {

  let preferencesPane = uiPane('preferences', context)
    .key(t('preferences.key'))
    .label(t.append('preferences.title'))
    .description(t.append('preferences.description'))
    .iconName('fas-user-cog')
    .sections([
        uiSectionEditingPreferences(context),
        uiSectionCompletenessZonePreferences(context),
        uiSectionShortcutList(context),
        uiSectionSettingsBackup(context),
        uiSectionPrivacy(context)
    ]);

  return preferencesPane;
}
