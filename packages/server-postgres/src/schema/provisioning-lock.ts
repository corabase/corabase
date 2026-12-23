/**
 * One process at a time changes what a database *is*: a boot that provisions,
 * `cora db push`, `cora db migrate`.
 *
 * Replicas starting together ran the same `GRANT`, `CREATE SCHEMA` and `CREATE
 * OR REPLACE FUNCTION` at once, and Postgres refuses the loser of a race on one
 * catalogue row ("tuple concurrently updated", a duplicate key on `pg_proc`).
 * Each is idempotent and none is atomic, so the losers crashed.
 *
 * An advisory lock, held by a transaction on a connection of its own:
 *
 *  - of its own, because provisioning runs on several (the pool, Atlas's, the
 *    step that must not sit in a transaction), so none of them could hold it;
 *  - by a transaction, not the session, because a pooler in transaction mode
 *    hands the server connection to somebody else after each statement, and
 *    only an open transaction keeps it. It works through one, therefore;
 *  - released when the process dies, whatever kills it: the server ends the
 *    transaction when the connection closes. The keepalives are for a machine
 *    that goes away without closing it.
 *
 * It is a courtesy, not a gate. Not taken within {@link GIVE_UP_AFTER_MS}, not
 * takeable at all, or holding the only connection a pooler has, which the work
 * itself needs, the work goes ahead as it did before there was a lock, and says
 * so: the statements still retry the race.
 *
 * Loaded by the CLI, so nothing here imports `@corabase/server`.
 */
import type { Client, ClientConfig } from "pg";

/** "cora" in ASCII: an advisory key no other lock of Corabase's has. */
export const PROVISIONING_LOCK_KEY = 1668248161;

const SAY_WAITING_AFTER_MS = 5_000;
const SAY_AGAIN_EVERY_MS = 30_000;
const GIVE_UP_AFTER_MS = 5 * 60_000;
/** For a second connection to be served while the lock is held. */
const ANSWER_WITHIN_MS = 5_000;

/** `version()` names it: `PostgreSQL 17.5 (PGlite 0.3.14) …`. */
const PGLITE_VERSION_RE = /\(PGlite\b/i;

/**
 * Settings that would end the transaction, or keep a dead one alive. Read from
 * `pg_settings` because `transaction_timeout` is unknown before Postgres 17.
 */
const HOLD_SQL = `
    SELECT set_config(name, CASE name WHEN 'tcp_keepalives_idle' THEN '30' WHEN 'tcp_keepalives_interval' THEN '10'
                                      WHEN 'tcp_keepalives_count' THEN '3' ELSE '0' END, true)
    FROM pg_settings
    WHERE name IN ('idle_in_transaction_session_timeout', 'transaction_timeout', 'statement_timeout',
                   'tcp_keepalives_idle', 'tcp_keepalives_interval', 'tcp_keepalives_count')
`;

/** A backend among all those this process has met: a pid is only one server's, and only until its next restart. */
const BACKEND = (pid: string) => `${pid} || '@' || pg_postmaster_start_time()`;

const HOLDER_SQL = `
    SELECT a.pid, ${BACKEND("a.pid")} AS backend, a.application_name AS name, a.client_addr::text AS address, extract(epoch FROM now() - a.xact_start)::int AS seconds
    FROM pg_locks l JOIN pg_stat_activity a ON a.pid = l.pid
    WHERE l.locktype = 'advisory' AND l.classid = 0 AND l.objid = ${PROVISIONING_LOCK_KEY} AND l.objsubid = 1 AND l.granted
      AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
    LIMIT 1
`;

export interface ProvisioningLockOptions {
    /** What is about to run, as the holder's `application_name` shows it: `boot`, `db push`. */
    purpose: string;
    /**
     * Whatever stands for this boot. Two of its data sources can be one
     * database, and it does not wait for a lock it already holds itself.
     */
    boot?: object;
    /** A word for a person: who is being waited for, or why there is no lock. */
    warn(message: string): void;
    /**
     * Whether the connection the work itself runs on is served while the lock
     * is held, asked on that connection. Left out, one is opened to ask.
     */
    servesWork?(withinMs: number): Promise<boolean>;
    /** For the tests. */
    timing?: { sayAfterMs?: number; giveUpAfterMs?: number; answerWithinMs?: number };
}

/** The backends each boot holds a lock with. */
const heldBy = new WeakMap<object, Set<string>>();

/** Lets the next process in. Safe to call twice; never throws. */
export type ReleaseProvisioningLock = () => Promise<void>;

/**
 * Wait for this database's provisioning lock and hold it until the returned
 * function is called. Never rejects: without the lock, the returned function
 * does nothing.
 *
 * `null` where there is nothing to lock: PGlite is one session, and a
 * transaction left open in it would stop the work this is for.
 */
export async function holdProvisioningLock(connection: ClientConfig, options: ProvisioningLockOptions): Promise<ReleaseProvisioningLock | null> {
    const { Client } = await import("pg");
    const client = new Client({
        ...connection,
        // By name: a pool hides its password from being copied with the rest.
        password: connection.password,
        application_name: `corabase ${options.purpose} (pid ${process.pid})`,
        connectionTimeoutMillis: 10_000,
        // A pooler with no connection free lets the client in and leaves its first statement waiting.
        query_timeout: 10_000,
        keepAlive: true
    });
    // Closed under us (a restart, a pooler's own timeout): the lock is gone and
    // the work goes on. Unheard, the event would end the process.
    client.on("error", () => undefined);
    try {
        await client.connect();
        const { rows: [server] } = await client.query<{ version: string }>("SELECT version()");
        if (PGLITE_VERSION_RE.test(server.version)) {
            await end(client);
            return null;
        }
        const outcome = await waitForLock(client, options);
        const servesWork = options.servesWork ?? (withinMs => servesAnother(connection, withinMs));
        if (outcome === "held" && !await servesWork(options.timing?.answerWithinMs ?? ANSWER_WITHIN_MS)) {
            options.warn(
                "The lock that keeps two processes from provisioning this database at once leaves no connection for the work itself. Going on without it: " +
                "start one process at a time, give the pooler more than one server connection, or name the database itself in DATABASE_DIRECT_URL."
            );
        } else if (outcome === "held") {
            const forget = await remember(client, options.boot);
            return async () => {
                forget();
                await end(client);
            };
        }
    } catch (err) {
        options.warn(
            `Could not take the lock that keeps two processes from provisioning this database at once (${err instanceof Error ? err.message : String(err)}). ` +
            "Going on without it."
        );
    }
    await end(client);
    return async () => undefined;
}

/**
 * Whether the database serves one more connection beside the lock's. A pooler
 * with a single server connection has none left, and whatever comes next would
 * wait for the lock to be given back, which happens after it.
 */
async function servesAnother(connection: ClientConfig, withinMs: number): Promise<boolean> {
    const { Client } = await import("pg");
    const client = new Client({
        ...connection, password: connection.password, connectionTimeoutMillis: withinMs, query_timeout: withinMs
    });
    client.on("error", () => undefined);
    try {
        await client.connect();
        await client.query("SELECT 1");
        return true;
    } catch {
        return false;
    } finally {
        await end(client);
    }
}

/** Notes that `boot` holds the lock through `client`, until the returned function is called. */
async function remember(client: Client, boot: object | undefined): Promise<() => void> {
    if (!boot) return () => undefined;
    const { rows: [own] } = await client.query<{ backend: string }>(`SELECT ${BACKEND("pg_backend_pid()")} AS backend`);
    const backends = heldBy.get(boot) ?? new Set<string>();
    heldBy.set(boot, backends.add(own.backend));
    return () => { backends.delete(own.backend); };
}

interface LockHolder {
    pid: number;
    backend: string;
    name: string;
    address: string | null;
    seconds: number | null;
}

/** `shared`: this boot holds it already, through another of its data sources. */
async function waitForLock(client: Client, options: ProvisioningLockOptions): Promise<"held" | "shared" | "given up"> {
    const mine = options.boot && heldBy.get(options.boot);
    const started = Date.now();
    const giveUp = started + (options.timing?.giveUpAfterMs ?? GIVE_UP_AFTER_MS);
    let sayAt = started + (options.timing?.sayAfterMs ?? SAY_WAITING_AFTER_MS);
    for (let wait = 50; ; wait = Math.min(wait * 1.5, 500)) {
        // Not a blocking `pg_advisory_xact_lock`: that would hold a pooler's
        // server connection for the whole wait, and could not say anything.
        await client.query("BEGIN");
        await client.query(HOLD_SQL);
        const { rows: [attempt] } = await client.query<{ held: boolean }>(`SELECT pg_try_advisory_xact_lock(${PROVISIONING_LOCK_KEY}) AS held`);
        if (attempt.held) return "held";
        await client.query("ROLLBACK");

        const say = Date.now() >= sayAt;
        const { rows: [holder] } = say || mine?.size ? await client.query<LockHolder>(HOLDER_SQL) : { rows: [] };
        if (holder && mine?.has(holder.backend)) return "shared";
        if (say) {
            sayAt = Date.now() + SAY_AGAIN_EVERY_MS;
            options.warn(describeWait(holder, Date.now() - started));
        }
        if (Date.now() >= giveUp) {
            options.warn("Still not free. Going on without it: whatever holds it is stuck, or doing something long.");
            return "given up";
        }
        await new Promise(resolve => setTimeout(resolve, wait * (0.5 + Math.random())));
    }
}

/** A role without `pg_read_all_stats` sees another role's name and pid, not its address or since when. */
function describeWait(holder: LockHolder | undefined, waitedMs: number): string {
    const waited = `Waiting for another process to finish provisioning this database (${Math.round(waitedMs / 1000)} s so far)`;
    if (!holder) return `${waited}.`;
    return `${waited}: ${holder.name || "a connection with no name"}${holder.address ? ` from ${holder.address}` : ""}${holder.seconds === null ? "" : `, for ${holder.seconds} s`}, ` +
        `backend ${holder.pid}. If that process is gone, free the lock with: SELECT pg_terminate_backend(${holder.pid});`;
}

async function end(client: Client): Promise<void> {
    await client.end().catch(() => undefined);
}
