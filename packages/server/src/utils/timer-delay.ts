/**
 * The longest a timer can wait. Node keeps the delay in a signed 32-bit
 * integer, and sets a longer one to 1 ms rather than refusing it.
 */
const MAX_TIMER_DELAY_MS = 2 ** 31 - 1; // ~24.8 days

/**
 * `ms`, or the longest delay a timer can hold when that is shorter. For a
 * duration that comes from configuration: past the limit a timeout fires, and
 * an interval repeats, at once.
 */
export function timerDelay(ms: number): number {
    return Math.min(ms, MAX_TIMER_DELAY_MS);
}
