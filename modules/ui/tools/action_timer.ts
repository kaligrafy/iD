import {
    ACTION_TIMER_ZERO,
    actionTimerSeconds,
    actionTimingText,
    formatActionDuration,
    toggleActionTimer
} from '../../core/action_timer';
import type { ActionTimerState } from '../../core/action_timer';
import {
    COMPLETENESS_TASKS,
    COMPLETENESS_ZONE_AREA_DECIMALS,
    addCompletenessTaskTime,
    completenessZoneAreaSquareKm,
    getSelectedCompletenessZone
} from '../../core/completeness_zones';
import type { CompletenessTask } from '../../core/completeness_zones';
import { localizer, t } from '../../core/localizer';

/** Interval of the refresh of the time shown while the timer runs, in milliseconds */
const REFRESH_INTERVAL_MS = 250;
const FLASH_DURATION_MS = 3000;

/**
 * Top bar timer of an editing session (fork): Start/Stop, the time, and once stopped, the
 * category of the session, Save, which adds the seconds to the time spent on that task in the
 * selected completeness zone and resets the timer, a button that copies the category, the
 * seconds, the area and the id of the zone to paste them in a spreadsheet, and Cancel, which
 * resets the timer. Started again before Save or Cancel, it goes on from its duration. The top
 * bar shows it while a completeness zone is selected; it keeps running while hidden.
 * @param context - the iD application context
 * @returns the tool
 */
export function uiToolActionTimer(context: any) {
    const tool: any = {
        id: 'action_timer',
        label: t.append('action_timer.label')
    };

    let timer: ActionTimerState = ACTION_TIMER_ZERO;
    let category: CompletenessTask | '' = '';
    let interval: ReturnType<typeof setInterval> | undefined;
    let content: any;

    function categoryLabel(task: CompletenessTask) {
        return t('map_data.completeness_zones.tasks.' + task);
    }

    function stopRefresh() {
        clearInterval(interval);
        interval = undefined;
    }

    /**
     * Refresh the time while the timer runs, and only then. Only its text changes: buttons
     * rebuilt between the press and the release of the mouse would lose the click.
     */
    function syncRefresh() {
        if (timer.startedAt === null) stopRefresh();
        else if (interval === undefined) interval = setInterval(renderDuration, REFRESH_INTERVAL_MS);
    }

    function renderDuration() {
        content?.select('.action-timer-duration').text(formatActionDuration(actionTimerSeconds(timer, Date.now())));
    }

    function toggle() {
        timer = toggleActionTimer(timer, Date.now());
        syncRefresh();
        render();
    }

    function cancel() {
        timer = ACTION_TIMER_ZERO;
        category = '';
        render();
    }

    function save() {
        const zone = getSelectedCompletenessZone();
        if (!category || !zone) return;
        const seconds = actionTimerSeconds(timer, Date.now());
        addCompletenessTaskTime(zone.id, category, seconds);
        context.ui().flash
            .duration(FLASH_DURATION_MS)
            .iconName('#iD-icon-data')
            .iconClass('')
            .label(t.append('action_timer.saved', { duration: formatActionDuration(seconds), category: categoryLabel(category) }))();
        cancel();
    }

    function copy() {
        const zone = getSelectedCompletenessZone();
        if (!category || !zone) return;
        // In the decimal format of the locale, without grouping, that a spreadsheet of the same locale reads as a number
        const area = new Intl.NumberFormat(localizer.localeCode(), { maximumFractionDigits: COMPLETENESS_ZONE_AREA_DECIMALS, useGrouping: false })
            .format(completenessZoneAreaSquareKm(zone));
        const text = actionTimingText(categoryLabel(category), actionTimerSeconds(timer, Date.now()), area, zone.id);
        navigator.clipboard.writeText(text).then(() => {
            context.ui().flash
                .duration(FLASH_DURATION_MS)
                .iconName('#iD-icon-data')
                .iconClass('')
                .label(t.append('action_timer.copied', { text: text.replaceAll('\t', ' ') }))();
        }, (error: Error) => console.error(error));
    }

    function render() {
        if (!content) return;
        const seconds = actionTimerSeconds(timer, Date.now());
        const running = timer.startedAt !== null;
        content.selectAll('*').remove();

        content.append('span')
            .attr('class', 'action-timer-duration')
            .text(formatActionDuration(seconds));
        content.append('button')
            .attr('class', 'bar-button action-timer-toggle')
            .classed('running', running)
            .on('click', toggle)
            .call(t.append(running ? 'action_timer.stop' : 'action_timer.start'));

        if (running || seconds === 0) return;
        const select = content.append('select')
            .attr('class', 'action-timer-category')
            .on('change', (event: Event) => {
                category = (event.target as HTMLSelectElement).value as CompletenessTask | '';
                render();
            });
        select.append('option')
            .attr('value', '')
            .text(t('action_timer.category'));
        select.selectAll('option.action-timer-task')
            .data(COMPLETENESS_TASKS)
            .enter()
            .append('option')
            .attr('class', 'action-timer-task')
            .attr('value', (task: CompletenessTask) => task)
            .text(categoryLabel);
        select.property('value', category);
        content.append('button')
            .attr('class', 'bar-button action-timer-save')
            .attr('title', t('action_timer.save_tooltip'))
            .property('disabled', !category)
            .on('click', save)
            .call(t.append('action_timer.save'));
        content.append('button')
            .attr('class', 'bar-button action-timer-copy')
            .attr('title', t('action_timer.copy_tooltip'))
            .property('disabled', !category)
            .on('click', copy)
            .call(t.append('action_timer.copy'));
        content.append('button')
            .attr('class', 'bar-button action-timer-cancel')
            .on('click', cancel)
            .call(t.append('action_timer.cancel'));
    }

    tool.render = (selection: any) => {
        content = selection;
        syncRefresh();
        render();
    };

    tool.uninstall = () => {
        stopRefresh();
        content = undefined;
    };

    return tool;
}
