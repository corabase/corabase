/**
 * Run `check` until it no longer throws, for ten seconds at most, and then let
 * it throw. For what happens a moment later on a slow machine: a fixed pause
 * long enough here was too short on a busy CI runner.
 */
export async function patiently(check: () => unknown, ms = 10_000): Promise<void> {
    for (const end = Date.now() + ms; ;) {
        try {
            await check();
            return;
        } catch (error) {
            if (Date.now() >= end) throw error;
        }
        await new Promise(resolve => setTimeout(resolve, 10));
    }
}
