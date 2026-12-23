/**
 * Commits the WAL stream announced before other sessions could see them.
 *
 * A commit is in the WAL, and streamed, before the transaction ends. With
 * `synchronous_standby_names` set it then waits for the standby, for as long
 * as the standby takes, and until it ends no other session sees its rows. The
 * refetch the change asked for read the old ones, and nothing asked again.
 *
 * So a read that starts after such an announcement takes the snapshot it reads
 * from along (one more column of a statement it sends anyway) and says here
 * whether the announced transactions are in it. A commit some read missed is
 * watched for, and its tables are announced again once it can be seen. A
 * standby may be away for hours, so there is no deadline, only a slower look;
 * what ends the watch early is a database that never began the transaction. The
 * capture triggers need none of this: NOTIFY is delivered once the commit is
 * visible.
 */
import { unref } from "@corabase/utils";
import { logger } from "@corabase/server";
import type { CdcChangeEvent } from "./CdcListener";

const POLL_BASE_MS = 100;
const POLL_MAX_MS = 2_000;
/** A commit unseen for this long is looked for every {@link POLL_SLOW_MS}, and doubted. */
const OVERDUE_MS = 60_000;
const POLL_SLOW_MS = 10_000;
/** Past this many commits no read has looked for, they are looked up at once. */
const MAX_UNCHECKED = 1_000;

type ChangedTable = Pick<CdcChangeEvent, "schema" | "table">;

interface AnnouncedCommit {
    xid: number;
    notedAt: number;
    tables: Map<string, ChangedTable>;
    /** A read asked for by this commit, or beside it, did not see it. */
    missed: boolean;
}

/**
 * Whether `snapshot` (`pg_current_snapshot()::text`, `xmin:xmax:xip,…`) sees
 * the commit of `xid`.
 *
 * The stream names a transaction by its 32-bit id and a snapshot by its 64-bit
 * one: `xid` is taken as the one of those nearest to the snapshot's end.
 */
export function snapshotSees(snapshot: string, xid: number): boolean {
    const [xmin, xmax, running] = snapshot.split(":");
    const end = BigInt(xmax);
    const full = nearestXid(xid, end);
    if (full < BigInt(xmin)) return true;
    return full < end && !(running ? running.split(",") : []).includes(full.toString());
}

/** The 64-bit transaction id nearest to `to` whose low half is `xid`. */
function nearestXid(xid: number, to: bigint): bigint {
    return to + BigInt.asIntN(32, BigInt(xid) - to);
}

export class CommitVisibility {
    private readonly commits = new Map<number, AnnouncedCommit>();
    private timer?: ReturnType<typeof setTimeout>;
    private delayMs = POLL_BASE_MS;
    private polling = false;

    /**
     * @param readSnapshot `pg_current_snapshot()::text`, read now on the
     *   database the subscriptions read.
     * @param announce The tables of commits that were missed and can be seen.
     * @param readNextXid A transaction id assigned now on that database: every
     *   transaction it has begun has a lower one. Asked only about a commit
     *   that is overdue.
     */
    constructor(
        private readonly readSnapshot: () => Promise<string | undefined>,
        private readonly announce: (tables: ChangedTable[]) => void,
        private readonly readNextXid: () => Promise<string | undefined>
    ) {}

    /** Note the transactions these changes were committed by. */
    note(events: readonly CdcChangeEvent[]): void {
        let last: CdcChangeEvent | undefined;
        for (const event of events) {
            const { xid, schema, table } = event;
            // A statement's rows come one after another: look once per run.
            if (xid === undefined || (last && last.xid === xid && last.table === table && last.schema === schema)) continue;
            last = event;
            let commit = this.commits.get(xid);
            if (!commit) this.commits.set(xid, commit = { xid, notedAt: Date.now(), tables: new Map(), missed: false });
            const name = `${schema}.${table}`;
            if (!commit.tables.has(name)) commit.tables.set(name, { schema, table });
        }
        if (this.commits.size > MAX_UNCHECKED) this.watch();
    }

    /**
     * Before a read: `undefined` when there is nothing to check, else what to
     * call with the snapshot the read is made from.
     */
    beginRead(): ((snapshot: string) => void) | undefined {
        if (this.commits.size === 0) return undefined;
        const announced = [...this.commits.values()];
        return (snapshot) => {
            for (const commit of announced) {
                if (!snapshotSees(snapshot, commit.xid)) {
                    // Back in, if a later read saw it and took it out.
                    const isNew = !commit.missed;
                    commit.missed = true;
                    this.commits.set(commit.xid, commit);
                    // Not made to wait for the slow look an old one is down to.
                    if (isNew && this.delayMs > POLL_MAX_MS) this.stopTimer();
                    this.watch();
                } else if (!commit.missed) {
                    this.commits.delete(commit.xid);
                }
            }
        };
    }

    clear(): void {
        this.stopTimer();
        this.commits.clear();
    }

    private stopTimer(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.delayMs = POLL_BASE_MS;
    }

    private watch(): void {
        if (this.timer || this.polling) return;
        this.timer = setTimeout(() => {
            this.timer = undefined;
            void this.poll();
        }, this.delayMs);
        unref(this.timer);
    }

    private async poll(): Promise<void> {
        this.polling = true;
        let seen: AnnouncedCommit[] = [];
        let foreign: AnnouncedCommit[] = [];
        try {
            const announced = [...this.commits.values()];
            const snapshot = await this.readSnapshot();
            if (snapshot !== undefined) {
                seen = announced.filter((commit) => snapshotSees(snapshot, commit.xid));
                const visible = new Set(seen);
                foreign = await this.neverBegun(announced.filter((commit) => isOverdue(commit) && !visible.has(commit)));
            }
        } catch (error) {
            logger.debug("[CDC] Could not look for commits that were not visible yet; trying again", { error });
        } finally {
            this.polling = false;
        }
        // Stopped, or announced under the same id, meanwhile.
        const done = [...seen, ...foreign].filter((commit) => this.commits.get(commit.xid) === commit);
        for (const commit of done) this.commits.delete(commit.xid);
        if (foreign.length > 0) {
            logger.warn(
                `⚠️ [CDC] The database has not begun ${foreign.length} transaction(s) the WAL stream announced: it is not the server, ` +
                "or not the history, they came from (a restore, a failover). Reading their tables once more and no longer waiting for them."
            );
        }

        const waiting = [...this.commits.values()].filter((commit) => commit.missed);
        if (waiting.length > 0 || this.commits.size > MAX_UNCHECKED) {
            const fresh = waiting.some((commit) => !isOverdue(commit));
            if (done.length > 0) this.delayMs = POLL_BASE_MS;
            else this.delayMs = waiting.length > 0 && !fresh ? POLL_SLOW_MS : Math.min(this.delayMs * 2, POLL_MAX_MS);
            this.watch();
        } else {
            this.delayMs = POLL_BASE_MS;
        }

        const tables = new Map<string, ChangedTable>();
        for (const commit of done) if (commit.missed) for (const [name, table] of commit.tables) tables.set(name, table);
        if (tables.size > 0) this.announce([...tables.values()]);
    }

    /**
     * Those of `commits` the database never began. One that waits for its
     * standby has begun, however long it waits, so this is no matter of time;
     * a server in recovery cannot say, and then none is given up.
     */
    private async neverBegun(commits: AnnouncedCommit[]): Promise<AnnouncedCommit[]> {
        if (commits.length === 0) return [];
        const next = await this.readNextXid().catch(() => undefined);
        if (next === undefined) return [];
        return commits.filter(({ xid }) => nearestXid(xid, BigInt(next)) >= BigInt(next));
    }
}

function isOverdue(commit: AnnouncedCommit): boolean {
    return Date.now() - commit.notedAt >= OVERDUE_MS;
}
