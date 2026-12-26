import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import { ApiError } from "@corabase/server";
import { RefetchQueue, isFinalRefetchFailure, refetchRetryDelayMs, type QueuedRefetch, type RefetchOutcome } from "../src/services/realtime-refetch-queue";

/**
 * Who is read next when reads are slow, stuck or failing. The service's side,
 * what subscribers hear of it, is realtime-refetch-retry.test.ts.
 */

interface Group extends QueuedRefetch { name: string }
const group = (table: string, name = table): Group => ({ table, name, failures: 0 });

async function flush() {
    for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** A queue over reads the test ends by hand, or that `verdict` ends at once. */
function stand(limit: number, verdict?: (group: Group) => RefetchOutcome | undefined) {
    const open: Array<{ group: Group; end: (outcome: RefetchOutcome) => void }> = [];
    const reads: Array<{ name: string; at: number }> = [];
    let most = 0;
    const queue = new RefetchQueue<Group>(() => limit, (group) => {
        reads.push({ name: group.name, at: Date.now() });
        return new Promise((resolve) => {
            const entry = {
                group,
                end: (outcome: RefetchOutcome) => {
                    open.splice(open.indexOf(entry), 1);
                    group.failures = outcome === "failed" ? group.failures + 1 : 0;
                    resolve(outcome);
                }
            };
            open.push(entry);
            most = Math.max(most, open.length);
            const outcome = verdict?.(group);
            if (outcome) entry.end(outcome);
        });
    });
    const running = () => open.map((entry) => entry.group.name).sort();
    return { queue, open, reads, running, most: () => most };
}

beforeEach(() => { jest.useFakeTimers(); });
afterEach(() => { jest.useRealTimers(); });

describe("a table whose reads are stuck", () => {
    it("does not keep the others' subscribers waiting, and takes no more than half as many slots again", async () => {
        const { queue, running, open, most } = stand(4);
        for (let i = 0; i < 100; i++) queue.add(group("locked", `locked-${i}`));
        queue.add(group("a"));
        queue.add(group("b"));
        queue.add(group("c"));
        // `a` takes its turn among the first; the rest find every slot taken.
        await jest.advanceTimersByTimeAsync(1_100);
        for (const entry of open.filter(({ group }) => group.table !== "locked")) entry.end("answered");
        await flush();
        for (const entry of open.filter(({ group }) => group.table !== "locked")) entry.end("answered");
        await flush();
        expect(running().every((name) => name.startsWith("locked"))).toBe(true);

        queue.add(group("d"));
        expect(running()).toContain("d");
        expect(most()).toBeLessThanOrEqual(6);
    });

    it("leaves the limit as it is while reads are merely many", async () => {
        const { queue, open, most, reads } = stand(4);
        for (let i = 0; i < 40; i++) queue.add(group(i % 2 ? "a" : "b", `g${i}`));
        while (open.length > 0) {
            await jest.advanceTimersByTimeAsync(100);
            open[0].end("answered");
            await flush();
        }
        expect(reads).toHaveLength(40);
        expect(most()).toBe(4);
    });

    it("gives the tables turns, so a wide fan-out on one does not put the others behind it", async () => {
        const { queue, open, reads } = stand(2);
        for (let i = 0; i < 50; i++) queue.add(group("wide", `wide-${i}`));
        queue.add(group("other"));
        for (let i = 0; i < 2; i++) {
            open[0].end("answered");
            await flush();
        }
        expect(reads.map((read) => read.name)).toContain("other");
    });
});

describe("groups that failed", () => {
    it("are read again one at a time per table, after growing waits with a ceiling", async () => {
        const { queue, reads, most } = stand(5, () => "failed");
        for (let i = 0; i < 300; i++) queue.add(group("t", `g${i}`));
        await jest.advanceTimersByTimeAsync(400);
        expect(reads).toHaveLength(300);
        const firstLap = most();
        expect(firstLap).toBeLessThanOrEqual(5);

        reads.length = 0;
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        const waits = reads.map((read, i) => read.at - (i > 0 ? reads[i - 1].at : read.at)).slice(1);
        // Ten minutes at 15–30 s apart, whatever the number of groups.
        expect(reads.length).toBeGreaterThan(15);
        expect(reads.length).toBeLessThan(60);
        expect(Math.max(...waits)).toBeLessThanOrEqual(30_000);
    });

    it("are all read at once when one of them answers", async () => {
        let down = true;
        const { queue, reads } = stand(5, () => (down ? "failed" : "answered"));
        for (let i = 0; i < 100; i++) queue.add(group("t", `g${i}`));
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        down = false;
        reads.length = 0;
        await jest.advanceTimersByTimeAsync(30_000);
        expect(new Set(reads.map((read) => read.name)).size).toBe(100);
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        expect(reads).toHaveLength(100);
    });

    it("one that can never be read does not hold up one that failed once", async () => {
        const broken = group("t", "broken");
        let failOnce = true;
        const { queue, reads } = stand(5, (g) => {
            if (g === broken) return "failed";
            const outcome = failOnce ? "failed" : "answered";
            failOnce = false;
            return outcome;
        });
        queue.add(broken);
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        reads.length = 0;
        queue.add(group("t", "healthy"));
        await jest.advanceTimersByTimeAsync(1_000);
        expect(reads.filter((read) => read.name === "healthy")).toHaveLength(2);
    });

    it("are read sooner after a change, and dropped ones never", async () => {
        const { queue, reads } = stand(5, () => "failed");
        const kept = group("t", "kept");
        const left = group("t", "left");
        queue.add(kept);
        queue.add(left);
        await jest.advanceTimersByTimeAsync(5 * 60_000);
        queue.delete(left);
        reads.length = 0;
        queue.add(kept);
        expect(reads.map((read) => read.name)).toEqual(["kept"]);
        queue.delete(kept);
        await flush();
        queue.clear();
        reads.length = 0;
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        expect(reads).toEqual([]);
    });
});

/**
 * A hook that throws for some users fails their groups for good, beside groups
 * of the same table that are well. However many there are, one that can be read
 * again is read within the same time.
 */
describe.each([5, 40, 400])("a healthy group beside %i that always fail", (broken) => {
    /** `down`: the healthy one's reads fail as well. `once`: only the next. */
    async function besideBroken() {
        const fault = { down: false, once: false };
        const healthy = group("t", "healthy");
        const { queue, reads } = stand(5, (g) => {
            const fails = g !== healthy || fault.down || fault.once;
            if (g === healthy) fault.once = false;
            return fails ? "failed" : "answered";
        });
        const others = Array.from({ length: broken }, (_, i) => group("t", `broken-${i}`));
        // Their first reads failed; the healthy one's was answered.
        for (const other of others) {
            other.failures = 1;
            queue.retry(other);
        }
        await jest.advanceTimersByTimeAsync(60_000);
        const write = () => { for (const g of [...others, healthy]) if (!queue.has(g)) queue.add(g); };
        /** Seconds until the healthy one is read, with a write every `every` seconds. */
        const secondsToHeal = async (every: number) => {
            fault.down = false;
            reads.length = 0;
            for (let second = 1; second <= 3_600; second++) {
                if (second % every === 0) write();
                await jest.advanceTimersByTimeAsync(1_000);
                if (reads.some((read) => read.name === "healthy")) return second;
            }
            return Infinity;
        };
        return { fault, queue, reads, healthy, write, secondsToHeal };
    }

    it("is current within seconds of one lost connection", async () => {
        const { fault, write, secondsToHeal } = await besideBroken();
        // One read, not a moment: the table's next one can be due within any moment.
        fault.once = true;
        write();
        await jest.advanceTimersByTimeAsync(0);
        expect(fault.once).toBe(false);
        expect(await secondsToHeal(Infinity)).toBeLessThanOrEqual(3);
    });

    it("is read by the next change when it has failed only a few times", async () => {
        const { fault, reads, write } = await besideBroken();
        fault.down = true;
        write();
        await jest.advanceTimersByTimeAsync(100);
        fault.down = false;
        reads.length = 0;
        write();
        await jest.advanceTimersByTimeAsync(100);
        expect(reads.map((read) => read.name)).toContain("healthy");
    });

    it.each([["no writes", Infinity], ["a write every 10 s", 10]])("is current a minute after an outage of ten, with %s", async (_what, every) => {
        const { fault, write, secondsToHeal } = await besideBroken();
        fault.down = true;
        for (let i = 0; i < 60; i++) {
            if (every !== Infinity || i === 0) write();
            await jest.advanceTimersByTimeAsync(10_000);
        }
        expect(await secondsToHeal(every)).toBeLessThanOrEqual(61);
    });

    it("and they are read no more often for it: a few times each, then one at a time", async () => {
        const { reads, write } = await besideBroken();
        reads.length = 0;
        for (let i = 0; i < 360; i++) {
            write();
            await jest.advanceTimersByTimeAsync(10_000);
        }
        const ofBroken = reads.filter((read) => read.name !== "healthy").length;
        // An hour: a probe for each write and each wait, whatever their number.
        expect(ofBroken).toBeLessThan(3 * broken + 2 * 360);
    });
});

describe("the wait before a read is tried again", () => {
    it("doubles from a second to half a minute, its upper half random", () => {
        expect([1, 2, 3, 4, 5, 6, 60].map((n) => refetchRetryDelayMs(n, 5, () => 1))).toEqual([1000, 2000, 4000, 8000, 16_000, 30_000, 30_000]);
        expect(refetchRetryDelayMs(3, 5, () => 0)).toBe(2000);
    });

    it("is no longer than the read itself took, when that is more", () => {
        expect(refetchRetryDelayMs(1, 30_000, () => 1)).toBe(1000);
        // A lock released just after a read timed out on it is noticed in 30 s.
        expect(refetchRetryDelayMs(10, 30_000, () => 1)).toBe(30_000);
        expect(refetchRetryDelayMs(10, 60_000, () => 1)).toBe(60_000);
    });
});

describe("a failure that would only repeat", () => {
    const pg = (code: string) => new Error("Failed query", { cause: Object.assign(new Error("said by Postgres"), { code }) });
    it.each([
        ["a hook's 403", new ApiError(403, "FORBIDDEN", "No."), true],
        ["a hook's 429", new ApiError(429, "RATE_LIMITED", "Later."), false],
        ["a missing table", pg("42P01"), true],
        ["a missing privilege", pg("42501"), true],
        ["a value its column cannot hold", pg("22P02"), true],
        ["a hook that writes during the read", pg("25006"), true],
        ["a statement timeout", pg("57014"), false],
        ["a shutdown", pg("57P01"), false],
        ["no connection left", pg("53300"), false],
        ["a deadlock", pg("40P01"), false],
        ["a lost connection", new Error("Connection terminated unexpectedly"), false],
        ["a full pool", new Error("timeout exceeded when trying to connect"), false]
    ])("%s", (_what, error, final) => {
        expect(isFinalRefetchFailure(error)).toBe(final);
    });
});
