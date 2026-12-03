/**
 * Timer of an editing session done by hand (fork), started and stopped by the user. Its time
 * comes from `Date.now()` values: the duration of the previous runs plus the start of the
 * current run, so it does not drift when a background tab slows down the refresh intervals.
 */
export type ActionTimerState = {
    /** duration of the previous runs, in milliseconds */
    previousMs: number;
    /** `Date.now()` at the start of the current run, null when stopped */
    startedAt: number | null;
};

/** A stopped timer at zero. */
export const ACTION_TIMER_ZERO: ActionTimerState = { previousMs: 0, startedAt: null };

/**
 * Start a stopped timer, or stop a running one; started again, it goes on from its duration.
 * @param timer - the timer
 * @param now - `Date.now()`
 * @returns the new state
 */
export function toggleActionTimer(timer: ActionTimerState, now: number): ActionTimerState {
    if (timer.startedAt === null) return { previousMs: timer.previousMs, startedAt: now };
    return { previousMs: timer.previousMs + now - timer.startedAt, startedAt: null };
}

/**
 * Whole seconds timed.
 * @param timer - the timer
 * @param now - `Date.now()`
 */
export function actionTimerSeconds(timer: ActionTimerState, now: number): number {
    const runningMs = timer.startedAt === null ? 0 : now - timer.startedAt;
    return Math.floor((timer.previousMs + runningMs) / 1000);
}

/**
 * Duration in seconds, then in minutes and seconds, e.g. `125 s (2:05)`.
 * @param seconds - whole seconds, not negative
 */
export function formatActionDuration(seconds: number): string {
    return `${seconds} s (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')})`;
}

/**
 * Text copied for a timed session: its category, its seconds, the area of its zone and the id
 * of the zone, separated by tabs, which a spreadsheet pastes in four columns.
 * @param category - label of the category, as shown
 * @param seconds - whole seconds
 * @param zoneArea - area of the zone in square kilometres, formatted for the spreadsheet
 * @param zoneId - id of the zone, to group the sessions by zone
 */
export function actionTimingText(category: string, seconds: number, zoneArea: string, zoneId: string): string {
    return `${category}\t${seconds}\t${zoneArea}\t${zoneId}`;
}
