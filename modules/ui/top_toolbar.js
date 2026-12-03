import {
    select as d3_select
} from 'd3-selection';

import { debounce } from 'es-toolkit';
import { COMPLETENESS_ZONES_PREF, SELECTED_COMPLETENESS_ZONE_PREF, getSelectedCompletenessZone } from '../core/completeness_zones';
import { prefs } from '../core/preferences';
import { uiToolActionTimer, uiToolDrawModes, uiToolLanduseToggle, uiToolNotes, uiToolSave, uiToolSidebarToggle, uiToolUndoRedo } from './tools';


export function uiTopToolbar(context) {

    var sidebarToggle = uiToolSidebarToggle(context),
        modes = uiToolDrawModes(context),
        notes = uiToolNotes(context),
        undoRedo = uiToolUndoRedo(context),
        save = uiToolSave(context),
        actionTimer = uiToolActionTimer(context),
        landuseToggle = uiToolLanduseToggle(context);

    function notesEnabled() {
        var noteLayer = context.layers().layer('notes');
        return noteLayer && noteLayer.enabled();
    }

    function topToolbar(bar) {

        bar.on('wheel.topToolbar', function(d3_event) {
            if (!d3_event.deltaX) {
                // translate vertical scrolling into horizontal scrolling in case
                // the user doesn't have an input device that can scroll horizontally
                bar.node().scrollLeft += d3_event.deltaY;
            }
        });

        var debouncedUpdate = debounce(update, 500, { edges: ['leading', 'trailing'] });
        context.layers()
            .on('change.topToolbar', debouncedUpdate);
        // the action timer is shown while a completeness zone is selected
        prefs.onChange(SELECTED_COMPLETENESS_ZONE_PREF, debouncedUpdate);
        prefs.onChange(COMPLETENESS_ZONES_PREF, debouncedUpdate);

        update();

        function update() {

            var tools = [
                sidebarToggle,
                'spacer',
                modes,
                'spacer',
                landuseToggle
            ];

            tools.push('spacer');

            if (notesEnabled()) {
                tools = tools.concat([notes, 'spacer']);
            }

            if (getSelectedCompletenessZone()) {
                tools = tools.concat([actionTimer, 'spacer']);
            }

            tools = tools.concat([undoRedo, save]);

            var toolbarItems = bar.selectAll('.toolbar-item')
                .data(tools, function(d) {
                    return d.id || d;
                });

            toolbarItems.exit()
                .each(function(d) {
                    if (d.uninstall) {
                        d.uninstall();
                    }
                })
                .remove();

            var itemsEnter = toolbarItems
                .enter()
                .append('div')
                .attr('class', function(d) {
                    var classes = 'toolbar-item ' + (d.id || d).replaceAll('_', '-');
                    if (d.klass) classes += ' ' + d.klass;
                    return classes;
                });

            var actionableItems = itemsEnter.filter(function(d) { return d !== 'spacer'; });

            actionableItems
                .append('div')
                .attr('class', 'item-content')
                .each(function(d) {
                    d3_select(this).call(d.render, bar);
                });

            actionableItems
                .append('div')
                .attr('class', 'item-label')
                .each(function(d) { d.label(d3_select(this)); });
        }

    }

    return topToolbar;
}
