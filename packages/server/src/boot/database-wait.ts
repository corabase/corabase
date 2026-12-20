/**
 * Waiting for the database at boot, when the platform asks for it.
 *
 * `CORABASE_DATABASE_WAIT_SECONDS` ({@link RUNTIME_DATABASE_WAIT_ENV}) set to a
 * positive number makes boot wait, before it opens any data source, until each
 * Postgres source accepts connections — or until that many seconds have
 * passed. Unset, nothing waits: the first query meets whatever is there, and a
 * database that is not running ends the boot with the driver's diagnosis.
 * See `deploy/pod-contract.ts` for why a platform sets it.
 *
 * ## How "accepts connections" is asked
 *
 * The way `pg_isready` asks it (libpq's `PQping`): open a socket, send a
 * startup message, read the first answer, hang up. An authentication request,
 * or any error other than "the database system is starting up" (SQLSTATE
 * 57P03), means a server is there and taking connections — a wrong password
 * or a missing database is the driver's to report, at once, in its own words.
 * A refused or timed-out connection, or 57P03, means wait. No credentials are
 * sent and no query is run, so this needs no driver: the database's driver
 * comes from the bundle, and this is the runtime's part of the boot.
 *
 * Behind a connection pooler the answer is the pooler's, which may be up while
 * the database is not; a platform that sets the variable must not put a
 * pooler between the app and a database it is still starting.
 *
 * ## When the wait runs out
 *
 * It returns, with a warning, and boot goes on as if it had not waited: the
 * driver meets the database as it is and reports it. A wait never turns into a
 * failure of its own.
 */
import { Socket } from "node:net";
import { RUNTIME_DATABASE_WAIT_ENV, RUNTIME_MAX_DATABASE_WAIT_SECONDS } from "../deploy/pod-contract";
import { logger } from "../utils/logger";

/** What one look at a database said. */
export type DatabasePing =
    | { state: "accepting" }
    | { state: "starting" }
    | { state: "unreachable"; reason: string };

/** Where to knock, read out of a connection string. Null when it names no single TCP host. */
export interface PingTarget {
    host: string;
    port: number;
    user: string;
    database: string;
}

/** The time between two looks, and the most one look may take. */
const RETRY_EVERY_MS = 250;
const ONE_LOOK_MS = 1_000;

/**
 * The wait asked for, in seconds: 0 when unset or empty.
 * @throws on a value that is not a whole number of seconds within the limit,
 *   so a mistyped setting is refused at boot rather than read as "no wait".
 */
export function databaseWaitSecondsFrom(env: NodeJS.ProcessEnv): number {
    const raw = env[RUNTIME_DATABASE_WAIT_ENV]?.trim();
    if (!raw) return 0;
    const seconds = Number(raw);
    if (!/^\d+$/.test(raw) || !Number.isSafeInteger(seconds) || seconds > RUNTIME_MAX_DATABASE_WAIT_SECONDS) {
        throw new Error(
            `${RUNTIME_DATABASE_WAIT_ENV} is "${raw}": it must be a whole number of seconds from 0 to ${RUNTIME_MAX_DATABASE_WAIT_SECONDS}.`
        );
    }
    return seconds;
}

/**
 * The host, port, user and database of a `postgres://` / `postgresql://`
 * connection string. Null for anything else — a socket directory, several
 * hosts, another scheme, a string that does not parse — which is then not
 * waited for: the driver meets it as it always has.
 */
export function pingTargetOf(connectionString: string): PingTarget | null {
    let url: URL;
    try {
        url = new URL(connectionString);
    } catch {
        return null;
    }
    if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") return null;
    const host = url.hostname.replace(/^\[(.*)\]$/, "$1");
    if (!host || host.includes(",")) return null;
    if (url.searchParams.has("host")) return null;
    const port = url.port ? Number(url.port) : 5432;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    const user = decodeURIComponent(url.username) || "postgres";
    const database = decodeURIComponent(url.pathname.replace(/^\//, "")) || user;
    return { host, port, user, database };
}

/** A protocol-3.0 startup message: length, version, then `user` and `database`, each NUL-terminated, and a final NUL. */
export function startupMessage(target: Pick<PingTarget, "user" | "database">): Buffer {
    const body = Buffer.from(`user\0${target.user}\0database\0${target.database}\0\0`, "utf8");
    const head = Buffer.alloc(8);
    head.writeInt32BE(8 + body.length, 0);
    head.writeInt32BE(196608, 4); // 3 << 16: protocol 3.0
    return Buffer.concat([head, body]);
}

/**
 * What the server's first message means for "is it taking connections", or
 * null while the message is not complete yet. Reads one message: its type
 * byte, its length, and for an error the SQLSTATE in its `C` field.
 */
export function readFirstAnswer(data: Buffer): DatabasePing | null {
    if (data.length < 5) return null;
    const type = String.fromCharCode(data[0]);
    if (type !== "E") return { state: "accepting" };
    const length = data.readInt32BE(1);
    if (data.length < 1 + length) return null;
    let at = 5;
    while (at < 1 + length && data[at] !== 0) {
        const field = String.fromCharCode(data[at]);
        const end = data.indexOf(0, at + 1);
        if (end < 0) break;
        if (field === "C") {
            const code = data.toString("utf8", at + 1, end);
            return code === "57P03" ? { state: "starting" } : { state: "accepting" };
        }
        at = end + 1;
    }
    // An error with no code is still a server answering.
    return { state: "accepting" };
}

/** One look: connect, send the startup message, read the first answer, hang up. */
export function pingDatabase(target: PingTarget, timeoutMs = ONE_LOOK_MS): Promise<DatabasePing> {
    return new Promise((resolve) => {
        const socket = new Socket();
        let received = Buffer.alloc(0);
        let settled = false;
        const settle = (outcome: DatabasePing) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.destroy();
            resolve(outcome);
        };
        const timer = setTimeout(() => settle({ state: "unreachable", reason: `no answer in ${timeoutMs} ms` }), timeoutMs);
        socket.once("error", (error: NodeJS.ErrnoException) => settle({ state: "unreachable", reason: error.code ?? error.message }));
        socket.once("close", () => settle({ state: "unreachable", reason: "closed before answering" }));
        socket.on("data", (chunk: Buffer) => {
            received = Buffer.concat([received, chunk]);
            const answer = readFirstAnswer(received);
            if (answer) settle(answer);
        });
        socket.connect(target.port, target.host, () => socket.write(startupMessage(target)));
    });
}

export interface WaitOptions {
    /** The look itself; replaced in tests. */
    ping?: (target: PingTarget) => Promise<DatabasePing>;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
}

/**
 * Wait until the database at `connectionString` takes connections, at most
 * `budgetMs`. True when it does (at once, or after waiting), false when the
 * wait ran out; true at once for a connection string that names no single
 * TCP host, which is not waited for.
 */
export async function waitForDatabase(connectionString: string, budgetMs: number, options: WaitOptions = {}): Promise<boolean> {
    const target = pingTargetOf(connectionString);
    if (!target || budgetMs <= 0) return true;
    const ping = options.ping ?? ((t: PingTarget) => pingDatabase(t));
    const now = options.now ?? Date.now;
    const sleep = options.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const where = `${target.host}:${target.port}`;
    const started = now();
    let last: DatabasePing | undefined;
    for (let attempt = 0; ; attempt++) {
        last = await ping(target);
        if (last.state === "accepting") {
            if (attempt > 0) logger.info(`✅ The database at ${where} takes connections, after ${((now() - started) / 1000).toFixed(1)} s.`);
            return true;
        }
        if (attempt === 0) {
            logger.info(`⏳ Waiting up to ${Math.round(budgetMs / 1000)} s for the database at ${where} (${RUNTIME_DATABASE_WAIT_ENV}): ${describe(last)}.`);
        }
        if (now() - started + RETRY_EVERY_MS >= budgetMs) break;
        await sleep(RETRY_EVERY_MS);
    }
    logger.warn(
        `⚠️ The database at ${where} still does not take connections after ${Math.round(budgetMs / 1000)} s (${describe(last)}). ` +
        "Starting anyway: the driver reports what it finds."
    );
    return false;
}

function describe(ping: DatabasePing): string {
    return ping.state === "starting" ? "it is starting up" : ping.state === "unreachable" ? `not reachable (${ping.reason})` : "taking connections";
}

/**
 * The boot step: wait, one after another, for every Postgres source's main
 * connection string, sharing one budget. Does nothing when the variable is
 * unset or 0.
 */
export async function waitForPostgresSources(
    sources: ReadonlyArray<{ engine: string; connectionString: string }>,
    env: NodeJS.ProcessEnv = process.env,
    options: WaitOptions = {}
): Promise<void> {
    const seconds = databaseWaitSecondsFrom(env);
    if (seconds === 0) return;
    const now = options.now ?? Date.now;
    const deadline = now() + seconds * 1000;
    const seen = new Set<string>();
    for (const source of sources) {
        if (source.engine !== "postgres" || seen.has(source.connectionString)) continue;
        seen.add(source.connectionString);
        const left = deadline - now();
        if (left <= 0) return;
        await waitForDatabase(source.connectionString, left, options);
    }
}
