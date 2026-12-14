import { dispatch as d3_dispatch } from 'd3-dispatch';
import { select as d3_select } from 'd3-selection';

import { isPedestrianLane, pedestrianLaneTags } from '../../osm/pedestrian_lane';
import { uiCombobox } from '../combobox';
import { utilGetSetValue, utilNoAuto, utilRebind } from '../../util';

// =============================================================================
// SIDEWALK - a single selector that reads/writes the combination of
// `sidewalk`, `sidewalk:both`, `sidewalk:left`, `sidewalk:right`, `foot` and
// `dual_carriageway` tags used to describe sidewalks along a road, and the
// tags of pedestrian lanes (see `pedestrianLaneTags`).
// =============================================================================

/** Tags written for each selectable value. Keys absent here are cleared on write. */
const VALUE_TAGS: Record<string, Record<string, string>> = {
    both: { sidewalk: 'both' },
    left: { sidewalk: 'left' },
    right: { sidewalk: 'right' },
    no: { sidewalk: 'no' },
    none: { sidewalk: 'none' }, // deprecated in osm wiki
    separate_both: { 'sidewalk:both': 'separate', foot: 'use_sidepath' },
    lane_both: { ...pedestrianLaneTags('left'), ...pedestrianLaneTags('right') },
    separate_left: { 'sidewalk:left': 'separate', 'sidewalk:right': 'no', foot: 'use_sidepath' },
    lane_left: { ...pedestrianLaneTags('left'), 'sidewalk:right': 'no' },
    separate_right: { 'sidewalk:left': 'no', 'sidewalk:right': 'separate', foot: 'use_sidepath' },
    lane_right: { 'sidewalk:left': 'no', ...pedestrianLaneTags('right') },
    lane_left_separate_right: { ...pedestrianLaneTags('left'), 'sidewalk:right': 'separate' },
    lane_right_separate_left: { 'sidewalk:left': 'separate', ...pedestrianLaneTags('right') },
    opposite_use_sidepath: { sidewalk: 'no', foot: 'use_sidepath', dual_carriageway: 'yes' }
};

// Keys reset on every write so switching values never leaves stale tags behind.
// `dual_carriageway` is only written when a value sets it, never cleared.
const RESET_KEYS = [
    'sidewalk', 'sidewalk:both', 'sidewalk:left', 'sidewalk:right', 'foot',
    ...Object.keys(pedestrianLaneTags('left')), ...Object.keys(pedestrianLaneTags('right'))
];

// Human-readable labels for the combobox, in menu order. The preferred,
// "permanent" values come first; `both`/`left`/`right` (meant only as a
// temporary state while sidewalks are being drawn) and the deprecated `none`
// are listed last.
const OPTIONS: { value: string; title: string }[] = [
    { value: 'no', title: 'None (sidewalk=no)' },
    { value: 'separate_both', title: 'Separate, both sides' },
    { value: 'separate_left', title: 'Separate, left side' },
    { value: 'separate_right', title: 'Separate, right side' },
    { value: 'lane_both', title: 'Pedestrian lane, both sides' },
    { value: 'lane_left', title: 'Pedestrian lane, left side' },
    { value: 'lane_right', title: 'Pedestrian lane, right side' },
    { value: 'lane_left_separate_right', title: 'Pedestrian lane left, separate right' },
    { value: 'lane_right_separate_left', title: 'Separate left, pedestrian lane right' },
    { value: 'opposite_use_sidepath', title: 'Opposite (use_sidepath, dual carriageway)' },
    { value: 'both', title: 'Both sides' },
    { value: 'left', title: 'Left side' },
    { value: 'right', title: 'Right side' },
    { value: 'none', title: 'None (sidewalk=none)' }
];

/** Value of `sidewalk:<side>`, or `lane` when the side has all the tags of a pedestrian lane. */
function readSide(tags: Record<string, string>, side: 'left' | 'right'): string {
    return isPedestrianLane(tags, side) ? 'lane' : tags[`sidewalk:${side}`];
}

/** Resolve the selector value from a left/right sidewalk pair, as read by `readSide` (and `foot`). */
function readLeftRight(left: string, right: string, foot: string): string {
    const sidepath = foot === 'use_sidepath';
    const isClear = (v: string) => v === 'no' || v === 'none';

    // separate variants are only meaningful with foot=use_sidepath
    if (sidepath) {
        if (left === 'separate' && right === 'separate') return 'separate_both';
        if (isClear(left) && right === 'separate') return 'separate_right';
        if (left === 'separate' && isClear(right)) return 'separate_left';
    }
    if (left === 'lane' && right === 'lane') return 'lane_both';
    if (isClear(left) && right === 'lane') return 'lane_right';
    if (left === 'lane' && isClear(right)) return 'lane_left';
    if (left === 'lane' && right === 'separate') return 'lane_left_separate_right';
    if (left === 'separate' && right === 'lane') return 'lane_right_separate_left';
    if (left === 'no' && right === 'no') return 'no';
    if (isClear(left) && right === 'none') return 'none';
    if (left === 'none' && right === 'no') return 'none';
    return '';  // anything else is an unsupported (invalid) combination
}

/** Resolve the selector value from the full set of sidewalk-related tags. */
function readValue(tags: Record<string, string>): string {
    const sidewalk = tags.sidewalk;
    const both = tags['sidewalk:both'];
    const left = tags['sidewalk:left'];
    const right = tags['sidewalk:right'];
    const foot = tags.foot;
    const dual = tags.dual_carriageway;

    // mixing single/both with left/right (or sidewalk with sidewalk:both) is invalid
    if ((left || right) && (both || sidewalk)) return '';
    if (sidewalk && both) return '';

    if (sidewalk) {
        if (sidewalk === 'no' && foot === 'use_sidepath' && dual === 'yes') return 'opposite_use_sidepath';
        if (sidewalk === 'no') return 'no';
        if (sidewalk === 'left' || sidewalk === 'right' || sidewalk === 'both' || sidewalk === 'none') return sidewalk;
        return '';  // 'yes' or anything unexpected
    }

    if (both) {
        const byBoth: Record<string, string> = {
            separate: 'separate_both', no: 'no', none: 'none', yes: 'both'
        };
        return byBoth[both] || '';
    }

    if (left && right) return readLeftRight(readSide(tags, 'left'), readSide(tags, 'right'), foot);

    return '';
}

/**
 * Sidewalk preset field: a single combobox mapping to the sidewalk tag family.
 *
 * @param field - the preset field definition (decorated by `presetField`)
 * @param context - the iD application context
 * @returns the field component (callable on a d3 selection)
 */
export function uiFieldSidewalk(field: { type: string }, context: iD.Context) {
    const dispatch = d3_dispatch('change');
    // d3 selections are loosely typed here, like the sibling field components
    let input: any = d3_select(null);
    let wrap: any = d3_select(null);
    let _tags: Record<string, string> = {};

    function sidewalk(selection: any) {
        wrap = selection.selectAll('.form-field-input-wrap')
            .data([0]);

        wrap = wrap.enter()
            .append('div')
            .attr('class', 'form-field-input-wrap form-field-input-' + field.type)
            .merge(wrap);

        input = wrap.selectAll('input')
            .data([0]);

        input = input.enter()
            .append('input')
            .attr('type', 'text')
            .attr('class', 'preset-input-sidewalk')
            .call(utilNoAuto)
            .call(uiCombobox(context, 'sidewalk').data(OPTIONS))
            .merge(input);

        input
            .on('change', change)
            .on('blur', change);

        sidewalk.tags(_tags);
    }

    function change(d3_event: any) {
        const value = utilGetSetValue(d3_select(d3_event.currentTarget));
        const mapping = VALUE_TAGS[value];
        if (!mapping) return;  // ignore free-text / invalid entries

        const tag: Record<string, string | undefined> = {};
        RESET_KEYS.forEach((key) => { tag[key] = mapping[key]; });
        if (mapping.dual_carriageway) tag.dual_carriageway = mapping.dual_carriageway;

        dispatch.call('change', d3_event.currentTarget, tag);
    }

    sidewalk.tags = function(tags: Record<string, string>) {
        _tags = tags || {};
        utilGetSetValue(input, readValue(_tags));
    };

    sidewalk.focus = function() {
        const node = wrap.selectAll('input').node();
        if (node) node.focus();
    };

    return utilRebind(sidewalk, dispatch, 'on');
}
