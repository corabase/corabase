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
 * watched for, and its tables are announced again once it can be seen. The
 * capture triggers need none of this: NOTIFY is delivered once the commit is
 * visible.
 */
import { unref } from "@corabase/utils";
import { logger } from "@corabase/server";
import type { CdcChangeEvent } from "./CdcListener";

const POLL_BASE_MS = 100;
const POLL_MAX_MS = 2_000;
/** Past this many commits no read has looked for, they are looked up at once. */
const MAX_UNCHECKED = 1_000;

type ChangedTable = Pick<CdcChangeEvent, "schema" | "table">;

interface AnnouncedCommit {
    xid: number;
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
    const full = end + BigInt.asIntN(32, BigInt(xid) - end);
    if (full < BigInt(xmin)) return true;
    return full < end && !(running ? running.split(",") : []).includes(full.toString());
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
     */
    constructor(
        private readonly readSnapshot: () => Promise<string | undefined>,
        private readonly announce: (tables: ChangedTable[]) => void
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
            if (!commit) this.commits.set(xid, commit = { xid, tables: new Map(), missed: false });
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
                    commit.missed = true;
                    this.commits.set(commit.xid, commit);
                    this.watch();
                } else if (!commit.missed) {
                    this.commits.delete(commit.xid);
                }
            }
        };
    }

    clear(): void {
        if (this.timer) clearTimeout(this.timer);
        this.timer = undefined;
        this.commits.clear();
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
        try {
            const announced = [...this.commits.values()];
            const snapshot = await this.readSnapshot();
            if (snapshot !== undefined) seen = announced.filter((commit) => this.commits.get(commit.xid) === commit && snapshotSees(snapshot, commit.xid));
        } catch (error) {
            logger.debug("[CDC] Could not look for commits that were not visible yet; trying again", { error });
        } finally {
            this.polling = false;
        }
        for (const commit of seen) this.commits.delete(commit.xid);
        this.delayMs = seen.length > 0 ? POLL_BASE_MS : Math.min(this.delayMs * 2, POLL_MAX_MS);

        const tables = new Map<string, ChangedTable>();
        for (const commit of seen) if (commit.missed) for (const [name, table] of commit.tables) tables.set(name, table);
        if ([...this.commits.values()].some((commit) => commit.missed) || this.commits.size > MAX_UNCHECKED) this.watch();
        else this.delayMs = POLL_BASE_MS;
        if (tables.size > 0) this.announce([...tables.values()]);
    }
}
