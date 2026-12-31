import { t } from '../core/localizer';
import { goToNextAddress } from './next_address';
import { groupSelectedAddresses } from './selected_addresses';

/** Action with a shortcut set by the user, as the presets have (fork) */
export interface ShortcutAction {
    /** What the shortcut is kept with, as the id of a preset */
    id: string;
    name(): string;
    icon: string;
    /** @returns false when it does not apply */
    run(context: iD.Context): boolean;
}

/** Actions listed with the shortcuts of the presets, even without a shortcut */
export const SHORTCUT_ACTIONS: ShortcutAction[] = [{
    id: 'action/next-address',
    name: () => t('address_validation.next_address'),
    icon: '#iD-icon-forward',
    run: goToNextAddress
}, {
    id: 'action/group-addresses',
    name: () => t('address_validation.groups.selection.title'),
    icon: '#iD-operation-merge',
    run: groupSelectedAddresses
}];

/** Action with this id, undefined for the id of a preset */
export function shortcutAction(id: string): ShortcutAction | undefined {
    return SHORTCUT_ACTIONS.find((action) => action.id === id);
}
