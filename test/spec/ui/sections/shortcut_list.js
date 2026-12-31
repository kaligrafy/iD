import { select as d3_select, selectAll as d3_selectAll } from 'd3-selection';

import { setAddressApiUrl } from '../../../../modules/core/address_api';
import { localizer } from '../../../../modules/core/localizer';
import { presetShortcuts } from '../../../../modules/core/preset_shortcuts';
import { uiSectionShortcutList } from '../../../../modules/ui/sections/shortcut_list';
import { registerCustomStrings } from '../../../../modules/presets/custom_strings';

describe('uiSectionShortcutList', function () {
    // `point` is one of the fallback presets, known without loading the preset data
    const knownPresetId = 'point';
    let element;

    beforeEach(function () {
        registerCustomStrings(localizer);
        presetShortcuts.clearAll();
        const context = iD.coreContext().assetPath('../dist/').init();
        const section = uiSectionShortcutList(context);
        element = d3_select('body')
            .append('div')
            .attr('class', 'ui-wrap');
        // the section listens to the shortcut changes and renders itself again
        section.render(element);
    });

    afterEach(function () {
        d3_selectAll('.ui-wrap').remove();
        setAddressApiUrl('');
        presetShortcuts.clearAll();
    });

    it('shows no obsolete notice when every shortcut has a known preset', function () {
        presetShortcuts.setShortcut(knownPresetId, '8');

        expect(element.selectAll('.shortcut-item').size()).toBe(1);
        expect(element.selectAll('.obsolete-shortcuts').size()).toBe(0);
    });

    it('lists the actions of the address validation first, with or without shortcut, once its API is set', function () {
        const actionId = 'action/next-address';
        const numbers = () => element.selectAll('.shortcut-number').nodes().map((node) => node.textContent);
        const deleteDisplay = () => element.select('.shortcut-delete-btn').style('display');
        presetShortcuts.setShortcut(knownPresetId, '8');
        expect(numbers()).toEqual(['8']);

        setAddressApiUrl('localhost:3001');
        expect(numbers()).toEqual(['No shortcut', 'No shortcut', '8']);
        expect(deleteDisplay()).toBe('none');

        element.select('.shortcut-edit-btn').dispatch('click');
        element.select('.shortcut-input').property('value', '9');
        element.select('.shortcut-save-btn').dispatch('click');
        expect(presetShortcuts.getShortcut(actionId)).toBe('9');
        expect(numbers()).toEqual(['9', 'No shortcut', '8']);
        expect(element.selectAll('.obsolete-shortcuts').size()).toBe(0);
        expect(deleteDisplay()).not.toBe('none');

        element.select('.shortcut-delete-btn').dispatch('click');
        expect(presetShortcuts.getAllShortcuts()).toEqual({ 8: knownPresetId });
        expect(numbers()).toEqual(['No shortcut', 'No shortcut', '8']);
    });

    function obsoleteLabels() {
        return element.selectAll('.obsolete-shortcut-label').nodes().map((node) => node.textContent);
    }

    it('lists the shortcuts of unknown presets in the obsolete notice', function () {
        presetShortcuts.setShortcut(knownPresetId, '8');
        presetShortcuts.setShortcut('gone/first', '9');
        presetShortcuts.setShortcut('gone/second', '42a');

        expect(obsoleteLabels()).toEqual(['9 (gone/first)', '42a (gone/second)']);
    });

    it('the delete button of an obsolete shortcut removes that shortcut only', function () {
        presetShortcuts.setShortcut(knownPresetId, '8');
        presetShortcuts.setShortcut('gone/first', '9');
        presetShortcuts.setShortcut('gone/second', '42a');

        element.select('.obsolete-shortcut-delete-btn').dispatch('click');

        expect(presetShortcuts.getAllShortcuts()).toEqual({ 8: knownPresetId, '42a': 'gone/second' });
        expect(obsoleteLabels()).toEqual(['42a (gone/second)']);
        expect(element.selectAll('.shortcut-item').size()).toBe(1);
    });

    it('removes the obsolete notice with its last shortcut', function () {
        presetShortcuts.setShortcut('gone/first', '9');

        element.select('.obsolete-shortcut-delete-btn').dispatch('click');

        expect(element.selectAll('.obsolete-shortcuts').size()).toBe(0);
    });

    it('shows the obsolete notice when no shortcut has a known preset', function () {
        presetShortcuts.setShortcut('gone/first', '9');

        expect(element.selectAll('.obsolete-shortcuts').size()).toBe(1);
        expect(element.selectAll('.no-shortcuts-message').size()).toBe(1);
    });
});
