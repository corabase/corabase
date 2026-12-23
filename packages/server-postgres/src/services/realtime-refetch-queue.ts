/**
 * Which subscription group is read next, and when a failed one is read again.
 *
 * A write fans out to one read per principal and question, all due in the same
 * tick; they wait here rather than in the pool every REST request shares. Three
 * things the waiting has to survive:
 *
 * - **A read that fails for a passing reason** (a lost connection, a lock, a
 *   full pool) leaves its subscribers on old rows, and nothing else asks for
 *   them again until the next write. So it is read again until it answers. One
 *   group per table at a time, after growing waits: an outage fails every group
 *   of a table together, and the first to answer says it is over for all.
 * - **A group that always fails** (a hook that throws for its user) shares the
 *   table with groups that are well. Taken in turn, one that failed once waited
 *   behind all of them. So a change reads every group that has failed only a
 *   few times, and those that have been read before are tried ahead.
 * - **A table nobody can read** (locked, say) holds each read of it until the
 *   statement timeout. Its groups alone could fill every slot, and no other
 *   table's subscribers heard of any write meanwhile.
 */
import { clientFacingStatus, extractPgError } from "../utils/pg-error-utils";
import { unref } from "@corabase/utils";

const RETRY_BASE_MS = 1_000;
/** The longest wait between two reads of a failing table, unless the read itself takes longer to fail. */
const RETRY_MAX_MS = 30_000;

/** A group that has failed fewer times than this is still read by every change. */
const FEW_FAILURES = 3;

/** How often a read of a table that is not there may fail before that is taken as final. */
const MISSING_TABLE_TRIES = 6;

/** A read running longer than this is waiting on something, and lets other tables pass. */
const STUCK_AFTER_MS = 1_000;

/**
 * How long to wait before the `attempt`-th read after a failure (from 1).
 *
 * The upper half is random, so instances that failed together do not come back
 * together. A read that takes a minute to time out waits up to a minute, so it
 * does not hold a connection most of the time while a query stays too slow.
 */
export function refetchRetryDelayMs(attempt: number, tookMs = 0, random: () => number = Math.random): number {
    const ceiling = Math.max(RETRY_MAX_MS, tookMs);
    const wait = Math.min(ceiling, RETRY_BASE_MS * 2 ** Math.min(attempt - 1, 20));
    return Math.round(wait * (0.5 + random() / 2));
}

/**
 * Whether reading again would only fail again: a refusal somebody wrote (a 4xx
 * from a hook), a table or column that is not there, a privilege the role
 * lacks, a value its column cannot hold, a hook that writes during a read.
 * Anything else may pass, and is read again.
 *
 * A table that is not there may be one a migration is putting back: with
 * `failures`, how often the read has failed before this, the first few are not
 * final.
 */
export function isFinalRefetchFailure(error: unknown, failures = Infinity): boolean {
    const declared = clientFacingStatus(error);
    if (declared !== undefined) return declared !== 408 && declared !== 425 && declared !== 429;
    const code = extractPgError(error)?.code;
    if (code === "42P01") return failures + 1 >= MISSING_TABLE_TRIES;
    return code !== undefined && (code.startsWith("42") || code.startsWith("22") || code === "25006");
}

/**
 * How a read ended: it answered; it failed and has to be read again; or it
 * says nothing about the table (nobody was left to read for, a final refusal).
 */
export type RefetchOutcome = "answered" | "failed" | "none";

/** What the queue reads of a group. */
export interface QueuedRefetch {
    /** The table its rows are of: groups of one table wait on the same locks. */
    readonly table: string;
    /** How many of its reads have failed since the last that answered. */
    failures: number;
}

interface TableQueue<T> {
    readonly name: string;
    ready: Set<T>;
    /** Groups whose last read failed. */
    failing: Set<T>;
    running: number;
    /** A failing group is being read. */
    probing: boolean;
    /** The wait before the next failing group is over. */
    probeDue: boolean;
    probeTimer?: ReturnType<typeof setTimeout>;
    probeAt: number;
    /** Failing groups read in a row without an answer. */
    misses: number;
    /** The next probe is of a group that has been read before, if one is failing. */
    favourKnown: boolean;
    lastTookMs: number;
}

export class RefetchQueue<T extends QueuedRefetch> {
    private readonly tables = new Map<string, TableQueue<T>>();
    private running = 0;
    private stuck = 0;
    /** Groups that have been read, so that what fails them now is likely to pass. */
    private readonly known = new WeakSet<T>();

    /**
     * @param limit How many reads may run at once.
     * @param read Reads a group and delivers it. One that `"failed"` is queued
     *   again here.
     */
    constructor(private readonly limit: () => number, private readonly read: (group: T) => Promise<RefetchOutcome>) {}

    /**
     * A group's read is due. One that keeps failing is read ahead of its wait,
     * for a change says the table can be written, but still one per table at a
     * time.
     */
    add(group: T): void {
        const table = this.tableOf(group);
        // One whose first read failed comes by `retry` before it comes here.
        if (group.failures === 0) this.known.add(group);
        if (group.failures < FEW_FAILURES) {
            table.failing.delete(group);
            table.ready.add(group);
        } else if (!table.ready.has(group)) {
            this.fail(table, group);
            this.probeIn(table, 0);
        }
        this.drain();
    }

    /** Read `group` again once its table has rested. */
    retry(group: T): void {
        const table = this.tableOf(group);
        if (table.ready.has(group)) return;
        this.fail(table, group);
        // A first failure is not made to wait out what others have run up.
        this.probeIn(table, refetchRetryDelayMs(group.failures <= 1 ? 1 : table.misses + 1, table.lastTookMs));
    }

    /** Whether a read of `group` that has not started is coming without a further change. */
    has(group: T): boolean {
        const table = this.tables.get(group.table);
        return table !== undefined && (table.ready.has(group) || (group.failures >= FEW_FAILURES && table.failing.has(group) && table.probeDue));
    }

    delete(group: T): void {
        const table = this.tables.get(group.table);
        if (!table) return;
        table.ready.delete(group);
        table.failing.delete(group);
        this.forgetIfIdle(table);
    }

    clear(): void {
        for (const table of this.tables.values()) {
            if (table.probeTimer) clearTimeout(table.probeTimer);
            table.probeTimer = undefined;
            table.probeDue = false;
            table.ready.clear();
            table.failing.clear();
        }
        this.tables.clear();
    }

    /** Put `group` last among the failing: of those that failed as often, the last is read first. */
    private fail(table: TableQueue<T>, group: T): void {
        table.failing.delete(group);
        table.failing.add(group);
    }

    private tableOf(group: T): TableQueue<T> {
        let table = this.tables.get(group.table);
        if (!table) {
            table = {
                name: group.table, ready: new Set(), failing: new Set(), running: 0,
                probing: false, probeDue: false, probeAt: 0, misses: 0, favourKnown: true, lastTookMs: 0
            };
            this.tables.set(group.table, table);
        }
        return table;
    }

    private forgetIfIdle(table: TableQueue<T>): void {
        if (table.failing.size === 0) {
            if (table.probeTimer) clearTimeout(table.probeTimer);
            table.probeTimer = undefined;
            table.probeDue = false;
        }
        if (table.running === 0 && table.ready.size === 0 && table.failing.size === 0 && this.tables.get(table.name) === table) {
            this.tables.delete(table.name);
        }
    }

    /** Let one failing group of `table` be read in `delayMs`, or sooner if that is already arranged. */
    private probeIn(table: TableQueue<T>, delayMs: number): void {
        if (table.probeDue) return;
        const at = Date.now() + delayMs;
        if (table.probeTimer) {
            if (table.probeAt <= at) return;
            clearTimeout(table.probeTimer);
            table.probeTimer = undefined;
        }
        if (delayMs <= 0) {
            table.probeDue = true;
            return;
        }
        table.probeAt = at;
        table.probeTimer = setTimeout(() => {
            table.probeTimer = undefined;
            table.probeDue = true;
            this.drain();
        }, delayMs);
        unref(table.probeTimer);
    }

    private drain(): void {
        for (let next = this.next(); next; next = this.next()) this.start(next.table, next.group);
    }

    /** The next group with a slot, the tables taking turns. */
    private next(): { table: TableQueue<T>; group: T } | undefined {
        const limit = this.limit();
        const full = this.running >= limit;
        // With a read stuck, a table that has none running may have one beyond
        // the limit: half as many again in all, and no more of the pool.
        if (full && (this.stuck === 0 || this.running >= limit + Math.max(1, Math.floor(limit / 2)))) return undefined;
        for (const table of this.tables.values()) {
            if (full && table.running > 0) continue;
            const group = table.ready.values().next().value
                ?? (table.probeDue && !table.probing ? this.nextProbe(table) : undefined);
            if (group === undefined) continue;
            this.tables.delete(table.name);
            this.tables.set(table.name, table);
            return { table, group };
        }
        return undefined;
    }

    /**
     * The failing group to try next: the one with the fewest failures, of those
     * the last to fail. Every other time only groups that have been read before
     * count, so one that an outage failed as often as the rest is not lost
     * among groups that never answer; the times between are for new ones.
     */
    private nextProbe(table: TableQueue<T>): T | undefined {
        let next: T | undefined;
        let nextKnown: T | undefined;
        for (const group of table.failing) {
            if (!next || group.failures <= next.failures) next = group;
            if (this.known.has(group) && (!nextKnown || group.failures <= nextKnown.failures)) nextKnown = group;
        }
        return table.favourKnown ? nextKnown ?? next : next;
    }

    private start(table: TableQueue<T>, group: T): void {
        const probe = !table.ready.delete(group);
        if (probe) {
            table.failing.delete(group);
            table.probing = true;
            table.probeDue = false;
            table.favourKnown = !table.favourKnown;
        }
        table.running++;
        this.running++;
        const startedAt = Date.now();
        let stuck = false;
        const stuckTimer = setTimeout(() => {
            stuck = true;
            this.stuck++;
            this.drain();
        }, STUCK_AFTER_MS);
        unref(stuckTimer);
        const settle = (outcome: RefetchOutcome) => {
            clearTimeout(stuckTimer);
            if (stuck) this.stuck--;
            table.running--;
            this.running--;
            if (outcome === "answered") this.known.add(group);
            if (outcome === "failed") table.lastTookMs = Date.now() - startedAt;
            if (probe) {
                table.probing = false;
                if (outcome === "answered") {
                    // Whatever failed these has passed.
                    table.misses = 0;
                    for (const waiting of table.failing) table.ready.add(waiting);
                    table.failing.clear();
                } else if (outcome === "failed") {
                    table.misses++;
                }
            }
            if (outcome === "failed") this.retry(group);
            else if (table.failing.size > 0 && !table.probeDue) this.probeIn(table, refetchRetryDelayMs(table.misses + 1, table.lastTookMs));
            this.forgetIfIdle(table);
            this.drain();
        };
        void this.read(group).then(settle, () => settle("none"));
    }
}
