import { DataDriver, isSQLAdmin, type OutcomeStatement } from "@corabase/types";
import { revokeInternalTableSql } from "@corabase/common";
import { ApiError, extractDbError, isDatabaseUnreachable, isPassingDatabaseState } from "../errors";
import { logger } from "../../utils/logger";
import { DDL_ATTEMPTS, isAlreadyThere, isConcurrentDdlRace } from "../../boot/ddl-bootstrap";
import { leavesUnanswered } from "../../cron/database-away";
import { sha256Hex } from "../../utils/portable-crypto";

/**
 * Remembering what a write already answered, so replaying it does not do it twice.
 *
 * The offline queue replays a mutation whenever it did not see the response —
 * which includes every case where the write *committed* and the ACK was lost to
 * a dropped connection. For a collection whose id the client chooses, the replay
 * collides on that id and the client can recognise its own earlier attempt. For
 * a collection with a serial id it cannot: the server ignored the id the client
 * invented and assigned its own, so the replay is indistinguishable from a new
 * row and inserts a second one. The scaffold's own collections use
 * `isId: "increment"`, so that is the default case, not an exotic one.
 *
 * A key is honoured only for the principal that created it. Mutation ids are
 * generated on the client, so keying on the id alone would let anyone who
 * learned (or guessed) another user's id replay their key and be handed that
 * user's row back — a read of someone else's data through a write endpoint.
 * That is also why an unauthenticated caller gets no idempotency at all: every
 * anonymous request shares one principal, so honouring a key there would hand
 * one visitor's stored response to the next one who sent the same string.
 */
const TABLE = "\"cora\".\"idempotency_keys\"";

/**
 * How long a replay is recognised. Long enough to cover an offline stretch and
 * a retry schedule; short enough that the table stays small and a key cannot be
 * replayed indefinitely. Rows past this are pruned opportunistically rather than
 * by a scheduled job — there is no cron guaranteed to be running.
 */
const TTL_HOURS = 24;

/**
 * How long a claim that has not answered yet is presumed to still be running.
 *
 * A claim is taken before the write and given back after it, so every exit the
 * process does not survive — a rolled pod, an OOM kill, a node drain, a
 * `complete` that itself fails — leaves the row pending with nobody coming back
 * for it. What that says about the write depends on who records the answer. A
 * driver that records it in the write's own transaction
 * (`DataDriver.recordingOutcome`) never leaves a committed write pending, so an
 * expired claim is a write that did not commit, or one still running that will
 * find its claim taken and be rolled back.
 *
 * The lease is not the 24-hour replay window: with that, a crashed claim is
 * indistinguishable from a request still in flight, and every retry of its key
 * is refused for a day.
 *
 * The number trades the two ways it can be wrong, and both are bounded. Too
 * short and a genuinely slow write has its key taken over by its own retry,
 * and is thrown away. Too long and a crashed claim refuses its retries for
 * that long. A minute outlasts any write the row cap allows
 * and stays well inside the window the offline queue keeps retrying for.
 */
const PENDING_LEASE_SECONDS = 60;

/**
 * How long to wait before attempting the table creation again after it failed.
 *
 * `ensure`'s answer used to be memoised unconditionally, so one transient DDL
 * failure — a database still starting, a lock on the `cora` schema, a sibling
 * pod running the same `CREATE TABLE IF NOT EXISTS` — disabled idempotency on
 * that pod for the life of the process after a single log line. A failure is
 * retried instead, and the cooldown is what stops every keyed request re-running
 * DDL against a database that is genuinely unhappy.
 */
const ENSURE_RETRY_COOLDOWN_MS = 30_000;

/** `program_limit_exceeded`: the key is more than one entry of the table's index holds, about 2,700 bytes. */
const KEY_DOES_NOT_FIT = "54000";
/** A key this long always fits, whoever sends it. */
const KEY_ALWAYS_FITS = 255;

/** The refusal of a key the database cannot keep: a write made without it would be made again by its retry. */
function keyTooLong(key: string): ApiError {
    return ApiError.badRequest(
        `The Idempotency-Key is ${key.length} characters long, more than the database can keep, so nothing was written. ` +
        `Use a key of ${KEY_ALWAYS_FITS} characters or fewer, such as a UUID.`,
        "IDEMPOTENCY_KEY_TOO_LONG"
    );
}

const KEY_NOT_KNOWN =
    "The database did not say whether this Idempotency-Key was already used, so nothing was written. " +
    "Send the request again shortly, with the same key.";

/**
 * What to refuse a write with when `error` leaves open whether its key is
 * free: no connection to ask over, or a state of the database that passes.
 * `undefined` when the error is an answer: no key can be kept here, and no
 * retry changes that.
 *
 * Writing anyway would drop the key in silence, on a write that may be the
 * second sending of one already stored.
 */
function unknownKeyRefusal(error: unknown): unknown {
    if (isDatabaseUnreachable(error)) return ApiError.databaseUnavailable();
    // The error handler answers these 503 by their own name, with their own wait.
    if (isPassingDatabaseState(error)) return error;
    return leavesUnanswered(error) ? ApiError.databaseUnavailable(KEY_NOT_KNOWN) : undefined;
}

/**
 * The principal a key belongs to, or `undefined` when there is nobody to scope
 * it to and the key must therefore be ignored.
 *
 * Anonymous callers are a supported configuration — `auth.requireAuth: false`
 * delegates access control to RLS — and they used to share one sentinel
 * principal, which is exactly the cross-principal replay the note above says
 * must not happen: two visitors of a public form who send the same key string
 * are handed each other's stored response. Refusing the key degrades them to no
 * idempotency, which is what they had before this table existed.
 */
function principal(uid: string | undefined): string | undefined {
    return uid && uid.length > 0 ? uid : undefined;
}

/**
 * A stable rendering of a JSON value: one body always produces one string,
 * whatever order its keys arrived in.
 *
 * `JSON.stringify` preserves insertion order, so two encodings of the same
 * object would fingerprint differently and a legitimate retry would be refused
 * as a reused key. Only JSON types reach here — the value came from `JSON.parse`.
 */
function stableStringify(value: unknown): string {
    if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
    if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
    const entries = Object.entries(value as Record<string, unknown>)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

/**
 * A query string with its parameters in a fixed order, so one request written
 * two ways is one request. Sorted by name only: the sort is stable, so a
 * repeated parameter keeps the order its values were sent in.
 */
function canonicalQuery(query: URLSearchParams): string {
    return [...query.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`)
        .join("&");
}

/**
 * What a key was claimed *for*, so presenting it on a different request is
 * caught instead of silently replaying the first one's answer.
 *
 * Nothing about the request used to enter the key, so `createMany(rows, { key })`
 * followed by `deleteMany(ids, { key })` — the reusable business id the docs
 * recommended — answered the delete with the create's `200` body and deleted
 * nothing. Method and path separate the routes; the body separates a re-run
 * carrying corrected rows from the retry of an unanswered one, which is the
 * difference between "here is your earlier answer" and silently discarding a
 * correction.
 *
 * The query string separates instructions sent to one path: `?hard=true` purges
 * where the same `DELETE` without it soft-deletes, and `?on_conflict=` makes a
 * create an upsert. Left out, a purge sent under the soft delete's key was
 * answered with that delete's `204` and never ran. A request with no query
 * string fingerprints exactly as it did before one could enter.
 */
export function requestFingerprint(
    method: string,
    path: string,
    body: unknown,
    query?: URLSearchParams
): Promise<string> {
    const search = query ? canonicalQuery(query) : "";
    return sha256Hex(`${method.toUpperCase()} ${path}${search ? `?${search}` : ""}\n${stableStringify(body)}`);
}

/**
 * What a caller may do with a key.
 *
 * `claimed` is the only outcome that permits the write. Recalling and then
 * writing was not atomic: two requests carrying one key both missed the recall,
 * both wrote, and `ON CONFLICT DO NOTHING` protected only the second row in
 * *this* table — the duplicate row in the caller's collection, which is the
 * thing the mechanism exists to prevent, was inserted anyway. The offline queue
 * is shared across tabs, so two tabs reconnecting together is the ordinary case
 * rather than an exotic one.
 */
export type IdempotencyClaim =
    /** This key has already been answered; serve that answer again. */
    | { status: "replay"; response: unknown }
    /** Another request holds this key and has not answered yet. */
    | { status: "in-flight" }
    /** This key is live, but it was claimed for a different request. */
    | { status: "mismatch" }
    /**
     * The key is ours; do the write, then `complete` or `release` it. `lease`
     * names this claim among the ones the key has had; absent when no key was
     * taken, because there is nobody or nowhere to keep it for.
     */
    | { status: "claimed"; lease?: string };

/** The value a lost claim is refused with, readable in Postgres's error whatever language it speaks. */
const CLAIM_LOST = "corabase:idempotency-claim-lost";

/**
 * Was the write rolled back because its claim had been taken over? It ran past
 * the lease, a retry of the same key is doing the work, and only one may.
 */
export function lostItsClaim(error: unknown): boolean {
    return extractDbError(error)?.message?.includes(CLAIM_LOST) === true;
}

/** Marks a stored answer that is not the one first given. See {@link storedAnswer}. */
const REDUCED = "$corabaseReducedAnswer";

/**
 * A stored answer as it is replayed: `reduced` when the first one could not be
 * stored and what is left of it is which rows were written.
 */
export function storedAnswer(response: unknown): { answer: unknown; reduced: boolean } {
    return typeof response === "object" && response !== null && REDUCED in response
        ? { answer: Reflect.get(response, REDUCED), reduced: true }
        : { answer: response, reduced: false };
}

export interface IdempotencyStore {
    /**
     * Take the key if it is free, atomically. Where there is no table to keep
     * it in, reports `claimed` with no lease, which degrades to no idempotency
     * rather than to a refused write. Throws a retryable 503 when the database
     * did not say, because the key may be one already answered: it could not be
     * reached, had no connection free, or was in a state that passes.
     *
     * `fingerprint` says what the key is being claimed for (see
     * {@link requestFingerprint}); a live key presented with a different one is
     * a reused key, not a replay, and is reported as `mismatch`.
     */
    claim(key: string, uid: string | undefined, fingerprint: string): Promise<IdempotencyClaim>;
    /**
     * What records this claim's answer inside the write's transaction, for
     * `DataDriver.recordingOutcome`: the answer, then `reduced` for a database
     * that cannot store it. Either fails the write when the claim was taken
     * over ({@link lostItsClaim}).
     */
    outcome(key: string, uid: string | undefined, lease: string, response: unknown, reduced: unknown): OutcomeStatement[];
    /** Record what this key answered, after the write. Never throws. */
    complete(key: string, uid: string | undefined, response: unknown, lease?: string): Promise<void>;
    /**
     * Give the key back after the write it was claimed for failed.
     *
     * Without this a transient failure strands the key until its lease runs
     * out, turning one failed write into a minute of refused retries. The lease
     * is the floor, not the mechanism: it only covers the exits no code runs on.
     *
     * Only an unanswered claim goes, and with `lease` only that one. Safe for a
     * write whose outcome is unknown when its answer is recorded by its own
     * transaction: committed, the key is answered and stays; not yet, the
     * write finds its claim gone and is rolled back.
     */
    release(key: string, uid: string | undefined, lease?: string): Promise<void>;
    /** Now and then, drop the answers past their window. Never throws. */
    prune(): Promise<void>;
    /**
     * Make the table ready now rather than on the first keyed request — what a
     * provisioning run calls, so the table exists before a backend that may
     * not create it ever needs it. Resolves to whether it is usable.
     */
    ensureTable(): Promise<boolean>;
}

export interface IdempotencyStoreOptions {
    /**
     * Default `true`. `false` is a backend that changes nothing in its
     * database: the table is used if it is there and never created, and its
     * absence turns the mechanism off, said once.
     */
    provision?: boolean;
}

/**
 * Returns `undefined` when the driver cannot run SQL, which disables the whole
 * mechanism rather than failing writes: a document backend has no table to put
 * this in, and refusing to serve is far worse than the duplicate this prevents.
 *
 * After the write every method swallows its own errors for the same reason: a
 * thrown one would reject a write the database has already accepted. Before it,
 * `claim` refuses when nobody can say whether the key was used.
 */
export function createIdempotencyStore(
    driver: DataDriver,
    options: IdempotencyStoreOptions = {}
): IdempotencyStore | undefined {
    const admin = driver.admin;
    if (!isSQLAdmin(admin)) return undefined;
    const exec = (sql: string, params?: unknown[]) => admin.executeSql(sql, params ? { params } : undefined);

    let ready: Promise<boolean> | undefined;
    let retryEnsureAt = 0;
    let warnedAnonymous = false;
    let warnedUnavailable = false;
    /** Said once per process: until somebody changes the database, every keyed write would say it. */
    const warnUnavailable = (error: unknown): void => {
        if (warnedUnavailable) return;
        warnedUnavailable = true;
        const dbError = extractDbError(error);
        logger.warn(
            `Idempotency keys unavailable — ${options.provision === false
                ? `${TABLE} is missing or out of date, and this backend changes nothing in its database: a provisioning run creates it`
                : `the database refused what keeping one in ${TABLE} takes`}. ` +
            "Until that is put right, Idempotency-Key is ignored, so a write sent again after a lost answer is made twice.",
            { detail: dbError ? `${dbError.message} (SQLSTATE ${dbError.code})` : String(error) }
        );
    };
    /** No table to be had, unless the database did not say: then this throws the refusal of the write. */
    const unavailable = (error: unknown): false => {
        const refusal = unknownKeyRefusal(error);
        if (refusal !== undefined) throw refusal;
        retryEnsureAt = Date.now() + ENSURE_RETRY_COOLDOWN_MS;
        warnUnavailable(error);
        return false;
    };

    /** Read the table, with every column the statements below name: one an older release made lacks `fingerprint`. */
    const probe = () => exec(`SELECT key, uid, fingerprint, response, created_at FROM ${TABLE} WHERE false`);
    /** Said once per process: it is a deployment fact, not a per-request event. */
    const warnAnonymous = (): void => {
        if (warnedAnonymous) return;
        warnedAnonymous = true;
        logger.warn(
            "Idempotency-Key ignored for an unauthenticated request — keys are scoped to a signed-in " +
            "principal, and honouring one here would replay a stored response to whoever sends the " +
            "same key next. A replayed write from an anonymous client may insert a duplicate row."
        );
    };
    /** One statement of the preparation, run again when another instance is running it too. */
    const prepare = async (sql: string): Promise<void> => {
        for (let attempt = 1; ; attempt++) {
            try {
                await exec(sql);
                return;
            } catch (error) {
                if (!isConcurrentDdlRace(error) || attempt >= DDL_ATTEMPTS) throw error;
            }
        }
    };
    const makeTable = async (): Promise<void> => {
        for (const statement of [
            "CREATE SCHEMA IF NOT EXISTS cora",
            `CREATE TABLE IF NOT EXISTS ${TABLE} (
                key TEXT NOT NULL,
                uid TEXT NOT NULL,
                response JSONB,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
                PRIMARY KEY (uid, key)
            )`,
            // Added separately: a deployment that already has the table from an
            // earlier version keeps it, and `CREATE TABLE IF NOT EXISTS` would
            // not add the column to it. A row written before this has no
            // fingerprint and is never treated as a mismatch.
            `ALTER TABLE ${TABLE} ADD COLUMN IF NOT EXISTS fingerprint TEXT`
        ]) if (!await isAlreadyThere(text => exec(text), statement)) await prepare(statement);
    };
    /** What a table that works is still owed: the index that prunes it, and no reader but this server. */
    const finishTable = async (): Promise<void> => {
        // Not run when it has nothing to do: it would wait for the table's
        // lock while other instances write to it.
        const index = `CREATE INDEX IF NOT EXISTS idx_idempotency_created ON ${TABLE}(created_at)`;
        if (!await isAlreadyThere(text => exec(text), index)) await prepare(index);
        // Rows here are keyed by uid and hold a previous response body, so a
        // readable table is one user's writes replayed to another. No RLS (not
        // a collection), and the driver's schema-wide grant reaches it:
        // created lazily, long after that grant ran.
        await prepare(revokeInternalTableSql("cora", "idempotency_keys"));
    };
    /**
     * Created on first use: most deployments never send a key at all. `false`
     * when there is no table to be had; rejects when the database did not say,
     * and then the next request asks again.
     */
    const ensure = (): Promise<boolean> => {
        if (ready) return ready;
        // A failure is retried, but not by every request that arrives in the
        // meantime: the database is the thing that is unwell.
        if (Date.now() < retryEnsureAt) return Promise.resolve(false);
        const attempt = (async () => {
            try {
                // Used as it is when it is there. This role may be one that
                // creates nothing, for all that it was asked to provision.
                const there = await probe().then(() => true, (error: unknown) => {
                    if (options.provision === false || leavesUnanswered(error)) throw error;
                    return false;
                });
                if (options.provision === false) return true;
                if (!there) await makeTable();
                await finishTable().catch((error: unknown) => {
                    // Whoever made it has done this, or the next boot's sweep does.
                    if (!there || leavesUnanswered(error)) throw error;
                    logger.debug(`[idempotency] ${TABLE} is used as it is`, { detail: error instanceof Error ? error.message : String(error) });
                });
                return true;
            } catch (error) {
                return unavailable(error);
            }
        })();
        // Cleared in a `then` rather than in the attempt above, which can end
        // before the assignment below and would leave the failure memoised —
        // the bug this replaces.
        ready = attempt.then((ok) => {
            if (!ok) ready = undefined;
            return ok;
        }, (error: unknown) => {
            ready = undefined;
            throw error;
        });
        return ready;
    };

    return {
        async claim(key, uid, fingerprint) {
            const owner = principal(uid);
            if (key && !owner) warnAnonymous();
            if (!key || !owner || !(await ensure())) return { status: "claimed" };
            try {
                // One statement decides it. A free key inserts; an expired one
                // is taken over by the DO UPDATE, whose WHERE fails for a live
                // row so the claim is refused. `RETURNING` therefore yields a
                // row exactly when this request owns the key.
                //
                // Two expiries, not one. A row that has answered holds its
                // reply for the whole replay window; a row that has not is only
                // held for as long as a request could still be running, because
                // the process that claimed it may no longer exist and nothing
                // else will ever hand the key back.
                const claimed = await exec(
                    `INSERT INTO ${TABLE} (key, uid, fingerprint, response, created_at)
                     VALUES ($1, $2, $3, NULL, NOW())
                     ON CONFLICT (uid, key) DO UPDATE
                       SET response = NULL, created_at = NOW(), fingerprint = EXCLUDED.fingerprint
                       WHERE (${TABLE}.response IS NULL
                              AND ${TABLE}.created_at < NOW() - INTERVAL '${PENDING_LEASE_SECONDS} seconds')
                          OR (${TABLE}.response IS NOT NULL
                              AND ${TABLE}.created_at < NOW() - INTERVAL '${TTL_HOURS} hours')
                     RETURNING created_at::text AS lease`,
                    [key, owner, fingerprint]
                );
                if (claimed.length > 0) return { status: "claimed", lease: String(claimed[0].lease) };

                // Refused, so a live row holds the key. A SQL NULL response
                // means it is still being written; a JSONB `null` is a
                // legitimate stored body, and the two are indistinguishable
                // once node-pg has turned both into JS `null` — hence the
                // explicit `IS NULL` column.
                const rows = await exec(
                    `SELECT response, response IS NULL AS pending, fingerprint FROM ${TABLE}
                     WHERE uid = $1 AND key = $2`,
                    [owner, key]
                );
                const row = rows[0];
                // Given back in between by a write that failed: free now, and
                // not ours. The retry claims it.
                if (!row) return { status: "in-flight" };
                // A key claimed for one request and presented on another is a
                // caller mistake, not a replay: answering it with the first
                // request's body would tell a delete it succeeded. Rows written
                // before the column existed carry no fingerprint and keep the
                // old, permissive behaviour rather than failing every retry
                // that spans the upgrade.
                if (row.fingerprint != null && row.fingerprint !== fingerprint) return { status: "mismatch" };
                if (row.pending) return { status: "in-flight" };
                return { status: "replay", response: row.response };
            } catch (error) {
                // Waited too long for the row: the write holding it is committing.
                const code = extractDbError(error)?.code;
                if (code === "55P03" || code === "57014") return { status: "in-flight" };
                if (code === KEY_DOES_NOT_FIT) throw keyTooLong(key);
                const refusal = unknownKeyRefusal(error);
                if (refusal !== undefined) throw refusal;
                // No keeping it after all: no idempotency, as without a table.
                warnUnavailable(error);
                return { status: "claimed" };
            }
        },

        outcome(key, uid, lease, response, reduced) {
            // `created_at` tells this claim from a later one of the same key.
            // The cast raises when it is no longer the one held.
            const statement = (answer: unknown): OutcomeStatement => ({
                sql: `WITH answered AS (
                          UPDATE ${TABLE} SET response = $3::jsonb
                           WHERE uid = $1 AND key = $2 AND response IS NULL AND created_at = $4::timestamptz
                          RETURNING 1
                      )
                      SELECT (CASE WHEN count(*) = 1 THEN '1' ELSE '${CLAIM_LOST}' END)::int AS answered FROM answered`,
                params: [principal(uid), key, JSON.stringify(answer ?? null), lease]
            });
            const least = statement({ [REDUCED]: reduced });
            try {
                return [statement(response), least];
            } catch {
                // Longer than a string can be.
                return [least];
            }
        },

        async complete(key, uid, response, lease) {
            const owner = principal(uid);
            if (!key || !owner) return;
            try {
                if (!(await ensure())) return;
                await exec(
                    `UPDATE ${TABLE} SET response = $3::jsonb WHERE uid = $1 AND key = $2${lease ? " AND created_at = $4::timestamptz" : ""}`,
                    [owner, key, JSON.stringify(response ?? null), ...(lease ? [lease] : [])]
                );
            } catch {
                /* Bookkeeping only — never fail the write it describes. */
            }
        },

        async release(key, uid, lease) {
            const owner = principal(uid);
            if (!key || !owner) return;
            try {
                if (!(await ensure())) return;
                // Only an unanswered claim. A completed key must survive, or a
                // later failure would erase a reply that is still owed.
                await exec(
                    `DELETE FROM ${TABLE} WHERE uid = $1 AND key = $2 AND response IS NULL${lease ? " AND created_at = $3::timestamptz" : ""}`,
                    [owner, key, ...(lease ? [lease] : [])]
                );
            } catch {
                /* The row ages out on its own. */
            }
        },

        async prune() {
            // Cheap and unsynchronised on purpose: an occasional extra pass
            // costs less than a scheduler this package cannot assume exists.
            if (Math.random() >= 0.01) return;
            await exec(`DELETE FROM ${TABLE} WHERE created_at < NOW() - INTERVAL '${TTL_HOURS} hours'`).catch(() => undefined);
        },

        ensureTable: () => ensure().catch((error: unknown) => {
            logger.warn("The idempotency-key table could not be prepared: the database did not answer.", {
                detail: error instanceof Error ? error.message : String(error)
            });
            return false;
        })
    };
}

/** The header the client sends. Matches the widely used Stripe/IETF spelling. */
export const IDEMPOTENCY_HEADER = "Idempotency-Key";
