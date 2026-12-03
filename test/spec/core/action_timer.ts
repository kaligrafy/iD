import {
    ACTION_TIMER_ZERO,
    actionTimerSeconds,
    actionTimingText,
    formatActionDuration,
    toggleActionTimer
} from '../../../modules/core/action_timer';

describe('action timer', function () {
    const START_MS = 1_000_000;

    describe('toggleActionTimer and actionTimerSeconds', function () {
        it('counts the whole seconds of the current run', function () {
            const timer = toggleActionTimer(ACTION_TIMER_ZERO, START_MS);

            expect(timer).toEqual({ previousMs: 0, startedAt: START_MS });
            expect(actionTimerSeconds(timer, START_MS + 2_999)).toEqual(2);
        });

        it('keeps the duration of a stopped timer, whatever the time', function () {
            const stopped = toggleActionTimer(toggleActionTimer(ACTION_TIMER_ZERO, START_MS), START_MS + 5_400);

            expect(stopped).toEqual({ previousMs: 5_400, startedAt: null });
            expect(actionTimerSeconds(stopped, START_MS + 60_000)).toEqual(5);
        });

        it('goes on from its duration when started again', function () {
            const stopped = toggleActionTimer(toggleActionTimer(ACTION_TIMER_ZERO, START_MS), START_MS + 5_400);
            const restarted = toggleActionTimer(stopped, START_MS + 100_000);

            expect(actionTimerSeconds(restarted, START_MS + 101_700)).toEqual(7);
        });

        it('gives 0 for a timer at zero', function () {
            expect(actionTimerSeconds(ACTION_TIMER_ZERO, START_MS)).toEqual(0);
        });
    });

    describe('formatActionDuration', function () {
        test.each([
            { seconds: 0, expected: '0 s (0:00)' },
            { seconds: 9, expected: '9 s (0:09)' },
            { seconds: 125, expected: '125 s (2:05)' },
            { seconds: 3_600, expected: '3600 s (60:00)' }
        ])('formats $seconds s as $expected', function ({ seconds, expected }) {
            expect(formatActionDuration(seconds)).toEqual(expected);
        });
    });

    describe('actionTimingText', function () {
        it('separates the category, the seconds, the area and the id of the zone with tabs', function () {
            expect(actionTimingText('Trees', 125, '0.15', 'zone-abc')).toEqual('Trees\t125\t0.15\tzone-abc');
        });
    });
});
