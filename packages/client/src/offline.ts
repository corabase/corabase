import { buildQueryString, FindParams, CorabaseApiError, accountChangedError, isForeignAnswer, isTokenRefusedError } from "./transport";
import { FindAllParams, FindResult, IterateParams, LogicalCondition, SDKTableClient, WhereFilterOp, WhereValueFor, WriteOptions, hasFieldOperation, isUnsupported, type ByIdReadOptions, type FilteredWriteParams, type PaginationMeta, type UpdateValues, type UpsertOptions } from "@corabase/types";
import { collectAllPages, normalizeOrderBy, paginateFind, withETag } from "@corabase/common";
import { forApp, type QueuedMutation } from "./queued-mutation";
import { TableClient, LiveResult, ObserveOptions, RowSnapshotMeta, byIdRead, etagOf, invalidBulkBody, onePerRefusal, type ObserveByIdOptions, type RestoreOptions, type TrashClient } from "./table";
import { SDKQueryBuilder } from "./sdk_query_builder";
import { dehydrateMutation, dehydrateRow, hydrateMutation, hydrateRow, setOwn } from "./offline-codec";
import { CorabaseClientError, isTableNotServed } from "./errors";
import {
    ConnectivityMonitor,
    isDuplicateKeyError,
    isIdempotencyInProgressError,
    isIdempotencyKeyReusedError,
    isNetworkError,
    isRetryableError
} from "./offline-connectivity";
import {
    IndexedDBOfflineStore,
    keepQueue,
    MemoryOfflineStore,
    OfflineCacheRecord,
    OfflineStore,
    PendingMutation,
    QUEUE_SCHEMA_VERSION,
    QueueChange,
    compareMutationIds,
    createMutationId,
    createMutationIdAfter,
    isPieceMutationId,
    pieceMutationId
} from "./offline-store";
import {
    isExactlyEvaluable,
    isInOrder,
    isLocallySortable,
    looseEquals,
    matchesParams,
    resolvePagination,
    runLocalQuery,
    sortRows
} from "./offline-query";
import { unref } from "@corabase/utils";
import { browserLeaseStorage, withStorageLease } from "./offline-lease";

/**
 * The SDK's local-first sync engine.
 *
 * The design goal is that the network is never in the way of the interface.
 * That comes from three properties, and everything in this file exists to
 * serve one of them:
 *
 * 1. **A local database, not a response cache.** Rows are stored normalized,
 *    by id, and queries are answered by evaluating them
 *    ({@link ./offline-query}) against those rows. A row written offline
 *    therefore appears in *every* list it belongs to, a row edited in one view
 *    updates in all of them, and `findById` answers for a row only ever seen
 *    inside a `find`. Server responses are merged into this database rather
 *    than replacing it, and a row with unsynced local writes keeps them: the
 *    user's own change never flickers away underneath them.
 *
 * 2. **Writes are decided locally.** A write made while offline is applied to
 *    the local database and queued — with the state it replaced, so a server
 *    rejection can be undone — and the call returns immediately. When
 *    connectivity is known to be gone the request is not even attempted, so
 *    an offline write costs nothing instead of a timeout.
 *
 * 3. **Reads are reactive.** {@link OfflineManager.observe} emits from the
 *    local database synchronously-ish, revalidates in the background, and
 *    re-emits whenever anything touches the rows it covers — a local write,
 *    a replay landing, a rollback, a realtime event, or another browser tab.
 *
 * What it deliberately is not: a full replica. Only rows the app has actually
 * read or written are local, so a query the cache cannot fully answer is
 * flagged `partial` rather than silently reported as complete.
 */

export interface OfflineConfig {
    /**
     * Persistence backend. Defaults to IndexedDB in the browser and an
     * in-memory store elsewhere; pass a custom implementation (e.g. backed by
     * AsyncStorage in React Native) to persist in other environments.
     */
    store?: OfflineStore;
    /**
     * Cached query snapshots kept per table; the least recently written
     * are evicted beyond this, those on screen excepted. Defaults to 50.
     */
    maxCachedQueriesPerTable?: number;
    /**
     * Cached rows kept per table. Rows with unsynced local writes, and rows
     * on screen, are never evicted. Defaults to 5 000.
     */
    maxCachedRowsPerTable?: number;
    /**
     * Ceiling for the exponential retry backoff, in milliseconds. Replay
     * retries start at one second and double up to this. `0` disables
     * automatic retries entirely — `client.offline.sync()`, a sign-in, and the
     * browser's `online` event still trigger one. Defaults to 60 000.
     */
    syncIntervalMs?: number;
    /**
     * Keep several tabs of the same app in step over a `BroadcastChannel`: a
     * write in one appears in the others, and only one of them replays the
     * shared queue. Defaults to on for the IndexedDB store (a real shared
     * database) and off for the in-memory one, which no other tab can see.
     */
    crossTab?: boolean;
    /**
     * How many times a mutation the server *fails* over (a 500) is replayed
     * before it is given up on, rolled back and reported. A failure counts only
     * when the server answered something else properly right after it: while it
     * fails over everything, it is unavailable. Only an answer about
     * the mutation counts: no answer, a server that is busy or unavailable
     * (429, 502, 503, 504), a page from something other than the API, and a
     * 401 do not, however often they come. Defaults to 5.
     */
    maxRetries?: number;
    /**
     * Called when the server *rejects* a queued mutation (a 4xx/5xx that will
     * not resolve on its own — validation, RLS, a since-deleted row). The
     * local rows it wrote are rolled back to the state they had before it, and
     * any later queued writes to the same rows are discarded with it — they
     * were built on a change that never happened. Each discarded mutation is
     * reported here.
     *
     * Network failures are not errors, nor is a server that is unavailable, nor
     * a 401: those mutations stay queued. One that is answered 401 waits for its
     * author to sign in again, or, made signed out, for an attempt that is
     * accepted; until then `lastError` on it says so. One to a table the server
     * does not serve (`TABLE_NOT_FOUND`) waits a week for it to be back, and is
     * then rejected.
     */
    onSyncError?: (error: Error, mutation: QueuedMutation) => void;
    /**
     * Detect conflicts when a queued edit replays: an `update` made offline
     * is sent with `If-Match`, the version of the row it was made against,
     * and if someone changed the row on the server since, this decides what
     * happens to the edit:
     *
     * - `"overwrite"`: send it again without the precondition. Last writer
     *   wins, as without this option.
     * - `"discard"`: drop it. The row goes back to what it was before the
     *   edit, as for a rejection, but it is not reported to `onSyncError`
     *   (writes queued on top of it are, as `DEPENDENCY_REJECTED`), and the
     *   row is read again from the server.
     *
     * The edit's version is the one the row's last read reported: a
     * `findById`, a `listenById` frame, or the answer to an earlier `update`.
     * A row last seen in a `find()` or `listen()` list has no version, and an
     * edit made on top of another queued write to the same row has none
     * either; those replay without a precondition. A caller's own `ifMatch` is
     * kept on a queued edit or delete too — without this option as well, when
     * a 412 over it is a refusal like any other.
     *
     * The queue waits while this runs, so a prompt can ask the user. Without
     * it — the default — replay sends no precondition and the last writer
     * wins, per field.
     */
    onConflict?: (error: CorabaseApiError, mutation: QueuedMutation) => ConflictResolution | Promise<ConflictResolution>;
    /**
     * Remember, on this device, the last user who signed in, and open their
     * local database when a reload cannot reach the server to restore the
     * session. Off by default.
     *
     * This matters in cookie mode, where nothing about the session is stored
     * on the device: without it, an offline reload has no user, so it shows
     * the signed-out local database and queues the user's writes as the
     * signed-out user's. With it, the reload shows the last user's rows, and
     * writes made meanwhile go into their queue. That queue is not replayed
     * until the session is confirmed — by a refresh once the connection is
     * back, or a sign-in. If the server then refuses the session, or someone
     * else signs in, the device switches users and the queue waits, kept, for
     * its author.
     *
     * The trade-off is the reason it is opt-in: on a shared device, the
     * previous user's cached rows can be read offline without a session.
     * Turn it on for installs that belong to one person. The id is forgotten
     * at sign-out, and when the server refuses the session; it is never used
     * when the server answered that there is no session.
     *
     * {@link OfflineStatus.unverifiedUser} is `true` while the device shows a
     * user whose session it has not confirmed.
     */
    keepLastUser?: boolean;
    /**
     * How many queued creates replay as one request. Defaults to `1`: every
     * queued write is its own request, in order. Raise it (up to 1 000) and a
     * run of consecutive offline creates in one table drains as one
     * `createMany` — 500 rows typed offline go back in a handful of requests
     * instead of 500 round trips.
     *
     * Only creates whose ids the SDK minted as strings are folded, and never
     * one that references another row of the same run: those are the writes a
     * lost answer cannot duplicate (the server refuses the id the second time,
     * and the create is recognised as its own) and whose values need nothing
     * from the server first. Anything else — and any run the server refuses or
     * is too busy for — replays one write at a time exactly as with the
     * default, so each write still stands or falls on its own. A run whose
     * answer was lost, or does not say what became of it, is sent again whole.
     */
    replayBatchSize?: number;
}

/** What {@link OfflineConfig.onConflict} does with an edit the row has moved past. */
export type ConflictResolution = "overwrite" | "discard";

/** A snapshot of the engine's state, for a status indicator. */
export interface OfflineStatus {
    /** False once a request has failed to reach the server, until one does. */
    online: boolean;
    /** True while the queue is being replayed. */
    syncing: boolean;
    /** Local writes not yet accepted by the server. */
    pending: number;
    /** When the queue was last fully drained. */
    lastSyncedAt?: number;
    /** The last replay rejection, if any. */
    lastError?: string;
    /**
     * Whether the browser agreed to keep the offline database through storage
     * pressure (`navigator.storage.persist()`), asked when the first write is
     * queued. `false` means it may be evicted — on Safari, after seven days
     * without a visit — and unsent writes with it; a UI can warn. Unset until
     * asked, and where there is nothing to ask.
     */
    persisted?: boolean;
    /**
     * `true` while the local data shown is the last signed-in user's, opened
     * without a confirmed session ({@link OfflineConfig.keepLastUser}): their
     * writes queue, and none replays until the session is confirmed. Unset
     * otherwise.
     */
    unverifiedUser?: boolean;
}

export type { LiveResult, ObserveByIdOptions, ObserveOptions, RowSnapshotMeta } from "./table";

/** Which queue {@link OfflineApi.pending} and {@link OfflineApi.clear} act on. */
export interface OfflineQueueOptions {
    /**
     * The writes queued while nobody was signed in, instead of the current
     * user's.
     *
     * While someone is signed in these are held back: they were not made by
     * that user, so they are never replayed under their credentials, and never
     * moved into their queue. `pending({ orphaned: true })` lists them so the
     * app can decide — re-issue them as the signed-in user, or discard them
     * with `clear({ orphaned: true })`. Left alone, they replay the next time
     * nobody is signed in.
     *
     * With nobody signed in they are the current queue, and are not orphaned:
     * `pending({ orphaned: true })` lists nothing.
     */
    orphaned?: boolean;
}

/** What `client.offline` exposes to the app. */
export interface OfflineApi {
    /** Replay the queue now. Resolves with what was flushed and what remains. */
    sync(): Promise<{ flushed: number; remaining: number }>;
    /**
     * The queued mutations for the current user, oldest first — or, with
     * `{ orphaned: true }`, the ones queued while nobody was signed in (see
     * {@link OfflineQueueOptions.orphaned}).
     */
    pending(options?: OfflineQueueOptions): Promise<QueuedMutation[]>;
    /** The current engine state — connectivity, queue depth, last sync. */
    status(): OfflineStatus;
    /** Subscribe to {@link OfflineStatus} changes (for a sync indicator). */
    onStatusChange(listener: (status: OfflineStatus) => void): () => void;
    /**
     * Drop the current user's queued mutations AND their local rows.
     * Destructive: queued writes are lost, not replayed. For "discard my
     * offline changes" flows, and before `signOut()` on a shared computer:
     * the next user is never served these rows, but they stay on the device.
     *
     * With `{ orphaned: true }`, drop the writes queued while nobody was
     * signed in, and the local rows they were applied to, instead — the
     * current user's are left alone.
     */
    clear(options?: OfflineQueueOptions): Promise<void>;
    /** Subscribe to queue-size changes (for a "pending changes" badge). */
    onQueueChange(listener: (count: number) => void): () => void;
}

// In a module of its own so the client's barrel can export it without
// bringing the engine along — see offline-lazy.ts.
export { isOfflineError } from "./offline-errors";

/** A write that cannot be queued, and was sent with no answer coming back. */
function outcomeUnknown(what: string, sent: { idempotencyKey: string; cause: unknown }): Error {
    return new CorabaseApiError(
        `The connection failed after ${what} was sent, so it may ` +
        "or may not have been applied. Retry it with the idempotencyKey in `details` " +
        "to apply it at most once.",
        { status: 0, code: "NETWORK_ERROR", details: { idempotencyKey: sent.idempotencyKey }, cause: sent.cause }
    );
}

/**
 * A field operation this device will not queue. `sent` when it went out and no
 * answer came back: "it cannot be applied, retry" would apply it twice, so the
 * caller hears that the outcome is unknown, and gets the key under which a
 * retry is applied at most once.
 */
function fieldOperationNotQueued(slug: string, sent?: { idempotencyKey: string; cause: unknown }): Error {
    if (sent) return outcomeUnknown(`a field operation on "${slug}"`, sent);
    return new CorabaseClientError(
        `Cannot apply a field operation to "${slug}" while offline: it is evaluated ` +
        "against the stored value, which this device does not have a current copy of. " +
        "Send the value itself, or retry when the connection is back.",
        { code: "OFFLINE_FIELD_OP_UNSUPPORTED" }
    );
}

function offlineError(message: string): CorabaseApiError {
    return new CorabaseApiError(message, { status: 0, code: "OFFLINE" });
}

/**
 * What a write discarded because an earlier write it depends on was refused is
 * reported with. It was never sent; the refusal that doomed it is its `cause`.
 */
function dependencyRejected(refused: PendingMutation, error: Error): CorabaseApiError {
    return new CorabaseApiError(
        `Not sent: an earlier queued write to the same row was refused (${error.message}).`,
        {
            status: error instanceof CorabaseApiError ? error.status : undefined,
            code: "DEPENDENCY_REJECTED",
            details: { rejectedMutationId: refused.mutationId },
            cause: error
        }
    );
}

/** A server's refusal, as it is stored until the app has been told of it. */
interface StoredRefusal {
    message: string;
    status?: number;
    code?: string;
    details?: unknown;
    requestId?: string;
    /** For a write discarded with a refused one: that one's refusal. */
    cause?: StoredRefusal;
}

/**
 * A refused write between leaving the queue and being reported to
 * `onSyncError`. It takes the queue entry's place in the same step, so a tab
 * closed in between leaves it for the next one to report.
 */
interface RefusedMutation extends PendingMutation {
    refusal: StoredRefusal;
}

/**
 * Where a scope's refused writes wait, in the store's queue area but outside
 * the scope's own prefix: no version of the SDK takes one for a queued write.
 */
const refusedPrefix = (scope: string): string => `~refused|${scope}|`;

const isRefused = (op: PendingMutation): op is RefusedMutation => "refusal" in op;

/** The server's `details` are JSON; anything a store may not take is left out. */
function storableDetails(details: unknown): unknown {
    if (details === undefined) return undefined;
    try {
        const copy: unknown = JSON.parse(JSON.stringify(details));
        return copy;
    } catch {
        return undefined;
    }
}

function storedRefusal(error: Error): StoredRefusal {
    if (!(error instanceof CorabaseApiError)) return { message: error.message };
    const { message, status, code, details, requestId, cause } = error;
    return {
        message,
        status,
        code,
        details: storableDetails(details),
        requestId,
        ...(cause instanceof CorabaseApiError ? { cause: storedRefusal(cause) } : {})
    };
}

function refusalError({ message, cause, ...init }: StoredRefusal): CorabaseApiError {
    return new CorabaseApiError(message, { ...init, cause: cause && refusalError(cause) });
}

/**
 * A refusal about what a write contains — a field the table no longer
 * has, one the caller may not write, a value a constraint refuses — rather
 * than about the row or the caller as a whole.
 */
function isFieldRefusal(error: unknown): boolean {
    if (!(error instanceof CorabaseApiError)) return false;
    return error.status === 400 || error.status === 403 || error.status === 422;
}

/** A success without what the method reads, so nothing says what became of the write. */
const isUnexpectedAnswer = (error: unknown): boolean =>
    error instanceof CorabaseApiError && error.status !== undefined && error.status < 400 && error.code === "UNEXPECTED_RESPONSE";

const isTimeout = (error: unknown): boolean =>
    error instanceof CorabaseApiError && (error.status === 408 || error.status === 504);

const messageOf = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * An answer that leaves open whether the request was carried out: a proxy that
 * stopped waiting for it or lost the server half way, or the server still at
 * work on an earlier sending of it.
 */
const isOutcomeUnknown = (error: unknown): boolean => {
    if (isIdempotencyInProgressError(error) || isUnexpectedAnswer(error)) return true;
    if (!(error instanceof CorabaseApiError) || error.status === undefined) return false;
    return error.status === 408 || error.status === 502 || error.status === 504 || (error.status >= 500 && isForeignAnswer(error));
};

/**
 * What an answer to a queued write says about it.
 *
 * - `"unavailable"`: nothing. The server was not there to judge it, or was too
 *   busy to, and would have answered any other write the same.
 * - `"stopped"`: nothing, but others may fare better: something between here
 *   and the API objected to it (a company's filter, say), or the server is not
 *   set up for its table, or takes no write from here.
 * - `"noTurn"`: nothing, but the database had no time, or no lock, for it.
 * - `"unserved"`: nothing, but its table is not there. It may be back.
 * - `"signIn"`: that it takes somebody signed in.
 * - `"failing"`: the server failed over it. Maybe this once.
 * - `"refused"`: no.
 */
type Verdict = "unavailable" | "stopped" | "noTurn" | "unserved" | "signIn" | "failing" | "refused";

/** Statuses a proxy answers over the size of the very request it was sent. */
const TOO_LARGE = new Set([413, 414, 431]);

/**
 * A 500 over how the server is deployed: a database behind its code, a missing
 * grant, a relation that does not resolve. Whoever runs it puts that right, and
 * the write is then as good as the others. A policy's refusal is a 403, not one of these.
 */
const SERVER_NOT_SET_UP = new Set(["DATABASE_SCHEMA_STALE", "SCHEMA_DRIFT", "DB_PERMISSION_DENIED", "RELATION_MISCONFIGURED"]);

/**
 * A 503 over this write's own statement: it ran too long, waited for a row
 * somebody holds, or lost to another. The next write may well get its turn.
 */
const NO_TURN = new Set(["DATABASE_STATEMENT_TIMEOUT", "DATABASE_LOCK_TIMEOUT", "DATABASE_DEADLOCK", "DATABASE_SERIALIZATION_FAILURE"]);

/** How many of those in a row end a drain: by then it is the database that is slow, and each may have taken it half a minute. */
const NO_TURNS_IN_A_ROW = 3;

/** A 403 over the page a write was sent from, or the mode the app is in: not over the write. */
const NOT_FROM_HERE = new Set(["CSRF_REFUSED", "SIMULATION_READ_ONLY"]);

/**
 * How long a write waits for a table the server does not serve. A rolling
 * deploy is over in minutes, and a rollback made before a weekend is followed
 * by the next deploy within days. A table still gone after a week is gone, and
 * whoever made the write has to hear that it was never saved.
 */
const UNSERVED_KEPT_MS = 7 * 24 * 60 * 60 * 1_000;

function verdictOn(error: unknown, signedOut: boolean): Verdict {
    // Not sent at all, or its token can be renewed later.
    if (isTokenRefusedError(error) && !(signedOut && error instanceof CorabaseApiError)) return "unavailable";
    if (isUnexpectedAnswer(error)) return "unavailable";
    if (!(error instanceof CorabaseApiError) || error.status === undefined) return "refused";
    if (isForeignAnswer(error)) {
        if (TOO_LARGE.has(error.status)) return "failing";
        if (isRetryableError(error)) return "unavailable";
        return error.status >= 400 && error.status < 500 && error.status !== 404 ? "stopped" : "unavailable";
    }
    if (error.status === 401) return "signIn";
    // A database that takes no write from anyone, for as long as a failover
    // lasts. A 409 like a duplicate's, and nothing to do with this write.
    if (error.code === "READ_ONLY_TRANSACTION") return "unavailable";
    if (error.code !== undefined && NO_TURN.has(error.code)) return "noTurn";
    if (isRetryableError(error)) return "unavailable";
    if (isTableNotServed(error)) return "unserved";
    if (error.status === 403 && error.code !== undefined && NOT_FROM_HERE.has(error.code)) return "stopped";
    if (error.status < 500) return "refused";
    return error.code !== undefined && SERVER_NOT_SET_UP.has(error.code) ? "stopped" : "failing";
}

/**
 * May a refusal be over what a write still waiting would have changed: a row
 * it references or stands in for, a permission, a value to be freed?
 */
const mayBeOutOfOrder = (error: unknown): boolean =>
    error instanceof CorabaseApiError
    && (error.status === 403 || error.status === 404 || error.status === 409 || error.code?.startsWith("23") === true);

/** How long the server asked to be left alone, when it said. */
const retryAfterMs = (error: unknown): number | undefined =>
    error instanceof CorabaseApiError && error.retryAfterSeconds !== undefined ? error.retryAfterSeconds * 1_000 : undefined;

/**
 * `value` with every occurrence of `from` replaced by `to`, walking plain
 * objects and arrays — and whether anything was replaced.
 *
 * Only ever called with an id the SDK minted for an offline create (a UUID, or
 * a negative number from the clock), which nothing but a reference to that row
 * can equal. That is what makes replacing by value sound without knowing which
 * columns are references.
 */
function replaceMintedId(value: unknown, from: string | number, to: string | number): { value: unknown; changed: boolean } {
    // As text too, which is what a form or a URL makes of a number.
    if (value === from || (typeof from === "number" && value === String(from))) return { value: to, changed: true };
    if (Array.isArray(value)) {
        let changed = false;
        const out = value.map((item) => {
            const replaced = replaceMintedId(item, from, to);
            changed ||= replaced.changed;
            return replaced.value;
        });
        return changed ? { value: out, changed } : { value, changed };
    }
    if (isPlainObject(value)) {
        let changed = false;
        const out: AnyRow = {};
        for (const [key, item] of Object.entries(value as AnyRow)) {
            const replaced = replaceMintedId(item, from, to);
            changed ||= replaced.changed;
            setOwn(out, key, replaced.value);
        }
        return changed ? { value: out, changed } : { value, changed };
    }
    return { value, changed: false };
}

/**
 * A plain object from any realm — a queued payload read back from the store is
 * a structured clone, whose `Object.prototype` need not be this one. A class
 * instance (a `Date`) is not walked.
 */
function isPlainObject(value: unknown): value is AnyRow {
    if (value === null || typeof value !== "object") return false;
    const proto = Object.getPrototypeOf(value);
    return proto === null || Object.getPrototypeOf(proto) === null;
}

/**
 * The key a folded run is sent under: its first and last member and its
 * length, which fixes its composition.
 */
function runKey(run: readonly PendingMutation[]): string {
    return `${run[0].mutationId}..${run[run.length - 1].mutationId}:${run.length}`;
}

/** That a queued write was sent, and with what. */
interface SentMark {
    mutationId: string;
    sent: NonNullable<PendingMutation["sent"]>;
}

/** A row created here that the server filed under an id of its own. */
interface RenumberedRow {
    collection: string;
    from: string | number;
    to: string | number;
    /** Whether `from` was minted here, and so names nothing but this row. */
    minted: boolean;
}

/**
 * A queued write with a row's new id wherever it had the old one, or nothing
 * when it had it nowhere. The write itself is left as it is.
 */
function renumbered(op: PendingMutation, { collection, from, to, minted }: RenumberedRow): PendingMutation | undefined {
    let next = op;
    if (minted) {
        const data = replaceMintedId(op.data, from, to);
        if (data.changed) next = { ...next, data: data.value as PendingMutation["data"] };
        const updates = replaceMintedId(op.updates?.map((u) => u.data), from, to);
        if (updates.changed) {
            const values = updates.value as AnyRow[];
            next = { ...next, updates: op.updates?.map((u, i) => ({ id: u.id, data: values[i] })) };
        }
    }
    if (op.collection !== collection) return next === op ? undefined : next;
    const names = (id: unknown) => id !== undefined && String(id) === String(from);
    if (names(op.id)) {
        next = { ...next, id: to };
        if (next.data && !Array.isArray(next.data)) next.data = { ...next.data, id: to };
    }
    // A bulk write names its rows in a list of its own. Left on the temporary
    // id, a queued `updateMany` was refused as naming a row that does not exist
    // and rolled back, and a queued `deleteMany` found nothing to delete,
    // counted the row as already gone, and left the server's copy in place.
    if (next.updates?.some((u) => names(u.id))) {
        next = { ...next, updates: next.updates.map((u) => names(u.id) ? { id: to, data: u.data } : u) };
    }
    if (next.ids?.some(names)) next = { ...next, ids: next.ids.map((id) => names(id) ? to : id) };
    // The rollback map is keyed by row id too, and restoring it under a name
    // the server never had would resurrect a ghost.
    const before = next.rollback?.rows;
    if (before && String(from) in before) {
        const { [String(from)]: row, ...rest } = before;
        next = { ...next, rollback: { rows: { ...rest, [String(to)]: row === null ? null : { ...row, id: to } } } };
    }
    return next === op ? undefined : next;
}

/** A write being made — see `OfflineManager.inLine`. */
interface WriteInLine {
    slug: string;
    /** The rows it is for; none given, it may be any of the table's. */
    ids: ReadonlySet<string> | undefined;
    done: Promise<void>;
    release: () => void;
    /** Waiting for the queue to be sent. */
    syncing: boolean;
}

const namedIds = (ids: readonly unknown[]): (string | number)[] =>
    ids.filter((id): id is string | number => typeof id === "string" || typeof id === "number");

/** The ids in a list of rows, or of `{ id, data }` entries, given by the app and not checked yet. */
const rowIds = (rows: readonly unknown[]): (string | number)[] =>
    Array.isArray(rows) ? namedIds(rows.map((row) => isPlainObject(row) ? row.id : undefined)) : [];

/** The rows an upsert is for: the one its key names, or whichever the server finds. */
const upsertRows = (data: AnyRow, options?: { onConflict?: readonly string[] }): (string | number)[] | "any" =>
    options?.onConflict?.length || data.id === undefined ? "any" : rowIds([data]);

/** What one step does to the queue: writes to store, ids to remove — see `OfflineManager.changeQueue`. */
interface QueueStep<T> {
    put?: PendingMutation[];
    remove?: string[];
    /** Writes removed that the app is still to be told about. */
    refused?: RefusedMutation[];
    result: T;
}

/** A row as it is once a refused write has been undone. */
interface UndoneRow {
    slug: string;
    idKey: string;
    row: AnyRow | undefined;
    /** The server has no such row. */
    gone: boolean;
}

/** The order queued writes were made in, and replay in. */
const byMutationId = (a: PendingMutation, b: PendingMutation): number => compareMutationIds(a.mutationId, b.mutationId);

/**
 * The ids of rows this write creates that were minted here, and so name nothing
 * else. A batch queued by 0.43 does not say which of its ids are: they are told
 * by their form, and an upsert's, which may name rows that exist, not at all.
 */
function mintedIdsOf(op: PendingMutation): readonly (string | number)[] {
    if (op.type === "create") return op.generatedId === true && op.id !== undefined ? [op.id] : [];
    if (op.type !== "createMany") return [];
    if (op.mintedIds) return op.mintedIds;
    return op.upsert ? [] : rowIds(op.data as AnyRow[] | undefined ?? []).filter((id) => looksMinted(id, op.queuedAt));
}

/**
 * Whether an id has the form {@link generateOfflineStringId} or
 * {@link generateOfflineNumericId} gives one. A number holds the time it was
 * made, which is when its row was queued: an app's own negative number is not
 * taken for one.
 */
const looksMinted = (id: string | number, queuedAt: number): boolean => typeof id === "number"
    ? Math.abs(-id / 1_000 - queuedAt) < MINTED_AROUND_MS
    : /^(off-|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$)/.test(id);

const MINTED_AROUND_MS = 60 * 60 * 1_000;

/** What a create sends, without the ids `left` holds: the server gives those rows their own. */
function withoutIds<D extends PendingMutation["data"]>(data: D, left: readonly (string | number)[]): D;
function withoutIds(data: PendingMutation["data"], left: readonly (string | number)[]): PendingMutation["data"] {
    if (left.length === 0 || data === undefined) return data;
    const ids = new Set<unknown>(left);
    const bare = (row: AnyRow): AnyRow => {
        if (!ids.has(row.id)) return row;
        const { id: _, ...rest } = row;
        return rest;
    };
    return Array.isArray(data) ? data.map(bare) : bare(data);
}

const isNumber = (id: string | number): id is number => typeof id === "number";

/**
 * Whether the server refused a create over an id minted here, which it tried
 * to store: a UUID where rows turn out to be numbered, or a number in a request
 * sent by 0.43. In production it does not say which value it means. When that
 * was another column's, the create is refused over it without the id as well.
 */
function isOverMintedId(error: unknown, minted: readonly (string | number)[]): boolean {
    if (minted.length === 0 || !(error instanceof CorabaseApiError)) return false;
    const details: unknown = error.details;
    const { dbCode, violations } = isPlainObject(details) ? details : {};
    // `GENERATED ALWAYS`, in a table made elsewhere.
    if (dbCode === "428C9") return true;
    if (error.code !== "PG_22P02" && error.code !== "PG_22003") return false;
    // It names a field only for an enum, which an id is not.
    if (Array.isArray(violations) && violations.length > 0) return false;
    const quoted = /: "([^"]*)"\.|value "([^"]*)" is out of range/.exec(error.message);
    return !quoted || minted.map(String).includes(quoted[1] ?? quoted[2]);
}

/** Whether a queued write's payload mentions `id` anywhere — see {@link replaceMintedId}. */
function mentionsMintedId(op: PendingMutation, id: string | number): boolean {
    const payloads: unknown[] = [op.data, ...(op.updates ?? []).map((u) => u.data)];
    return payloads.some((payload) => replaceMintedId(payload, id, "").changed);
}

/**
 * A page that local rows were added to, cut back to the `limit` it was asked
 * with — as a refetch would return it.
 *
 * Sorted, the page is cut where the order puts it. Unsorted, the rows created
 * here (the last `added`) stand where they were placed, and the server's rows
 * make room from the end of the page.
 */
function fitToLimit<R>(rows: R[], limit: number, added: number, sorted: boolean): R[] {
    if (!(limit > 0) || rows.length <= limit) return rows;
    if (sorted || added === 0) return rows.slice(0, limit);
    const local = rows.slice(rows.length - added);
    const server = rows.slice(0, rows.length - added);
    return [...server.slice(0, Math.max(0, limit - local.length)), ...local].slice(0, limit);
}

/**
 * Call the app back without letting it break the engine.
 *
 * A status badge that throws while rendering used to abort a replay half way
 * (and skip every listener registered after it); the replay's own failure
 * handling then had an error that was never about the replay. The app's error
 * is still reported, on the console, where an uncaught one would have gone.
 */
function callSafely(callback: () => void): void {
    try {
        callback();
    } catch (error) {
        console.error("[corabase offline] A listener threw:", error);
    }
}

/** The server has no such row — deleted by someone else, or never visible to this user. */
/** A `412`: the row is no longer the version an `If-Match` named. */
function isPreconditionFailed(error: unknown): error is CorabaseApiError {
    return error instanceof CorabaseApiError && error.status === 412;
}

function isNotFoundError(error: unknown): boolean {
    return error instanceof CorabaseApiError && error.status === 404 && !isTableNotServed(error);
}

/**
 * What a delete of a row that is not there is answered. An id the column cannot
 * hold is refused as a value: a temporary one, of a row the server never took.
 */
function namesNoRow(error: unknown): boolean {
    return isNotFoundError(error) || (error instanceof CorabaseApiError && error.code === "INVALID_FILTER_VALUE");
}

function generateOfflineStringId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    // Non-cryptographic fallback for exotic runtimes; collision odds are
    // irrelevant at offline-queue scale.
    return `off-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * The last temporary numeric id minted, so the next one is smaller.
 *
 * Module-scoped and strictly decreasing: two temporary ids in the same session
 * must not collide, and neither must one minted a millisecond after another.
 * Another tab has a module of its own, which the random part of
 * {@link nextOfflineNumericId} covers.
 */
let lastOfflineNumericId = 0;

/**
 * A temporary id for a table whose ids are numbers.
 *
 * **Negative**, which is the convention every local-first engine settles on for
 * the same reason: a real key is a positive integer or an identity sequence, so
 * the sign alone says "this one is not the server's yet" — and it stays a
 * number, which is what matters. A UUID string was minted for every table,
 * so a `create` while offline handed back `{ id: "526e2faf-…" }` on a row the
 * generated types declare `id: number`. Anything that put that in a URL, a
 * foreign key or an `id.toFixed()` was wrong or threw until the replay
 * reconciled it — and the SDK's own types said it could not happen.
 */
function generateOfflineNumericId(): number {
    lastOfflineNumericId = nextOfflineNumericId(lastOfflineNumericId, Date.now(), Math.random());
    return lastOfflineNumericId;
}

/**
 * The temporary numeric id after `last` (0 for none yet), at `now` with the
 * random draw `random` in [0, 1).
 *
 * The millisecond, scaled by 1000, with three random digits under it. Tabs of
 * one origin share the offline database but not the module that remembers
 * `last`, so two that create in the same millisecond minted the same id from
 * the millisecond alone, and one row took the other's place in the store.
 * Scaled, the value stays a safe integer for another two centuries.
 */
export function nextOfflineNumericId(last: number, now: number, random: number): number {
    const candidate = -(now * 1000 + Math.floor(random * 1000));
    return last === 0 ? candidate : Math.min(candidate, last - 1);
}

type AnyRow = Record<string, unknown>;
type InnerFactory = (slug: string) => SDKTableClient<AnyRow>;

/**
 * The row an optimistic write puts in the cache before the server has seen it.
 *
 * It is NOT an `M`, and saying so is the point of collecting this in one place.
 * `M` is the row as the database has it — every server default, every generated
 * column, every `afterRead` transform. What an optimistic write has is the
 * fields the caller supplied (plus, on an update, whatever was already cached)
 * and an id, which may itself be a locally-minted placeholder.
 *
 * The two are reconciled when the queued write drains and the server's row
 * replaces this one. Until then the SDK hands the caller this, under `M`,
 * because that is what the offline API's return type promises — and there is
 * nothing in this file that can make that promise true.
 *
 * So: one deliberate assertion, named, rather than five spread across the
 * create / createMany / update / upsert paths, each free to assemble the fields
 * differently. Fixing it properly means the offline surface saying what it
 * actually returns, which is a change to its public types.
 */
function optimisticRow<M>(fields: AnyRow, id: string | number): M {
    return { ...fields, id } as M;
}

/**
 * Whether a query answers with something narrower than whole rows: `fields`
 * returns only the columns it names (and the key), and `distinct` collapses
 * rows into their distinct projections. Either way what comes back is not a
 * row of the table, and must not be stored as one.
 */
function isProjection(params?: FindParams): boolean {
    return (params?.fields?.length ?? 0) > 0 || params?.distinct === true;
}

/** Can the row store hold this row? It files every row under its `id`. */
function hasId(row: AnyRow): boolean {
    return row.id !== undefined && row.id !== null;
}

/** The row a queued write was made on, where that is known. */
function rowBefore(op: PendingMutation, id: string | number): AnyRow | undefined {
    return op.rollback?.rows?.[String(id)] ?? undefined;
}

/**
 * Do rows created here belong on this page? Only on a listing's first, which a
 * page continued from a cursor is not, whatever its offset says.
 */
function isFirstPage(params: FindParams | undefined, snapshot: QuerySnapshot): boolean {
    return (snapshot.offset ?? 0) === 0 && params?.after === undefined;
}

/**
 * The server's `meta` for a page, with what the local rows change about it.
 * `shown` is how many rows it has where some on other pages are gone: they may
 * have been all that came after it.
 */
function answerMeta(snapshot: QuerySnapshot, total: number, more: boolean, shown?: number): PaginationMeta {
    const { limit } = snapshot;
    const offset = snapshot.offset ?? 0;
    const hasMore = snapshot.hasMore && (shown === undefined || offset + shown < total);
    const meta: PaginationMeta = { ...(snapshot.meta ?? { total }), total, limit, offset, hasMore: hasMore || more };
    if (!snapshot.meta || snapshot.meta.total !== undefined) return meta;
    // Not counted, so no total is claimed here either.
    return { ...snapshot.meta, limit, offset: meta.offset, hasMore: meta.hasMore };
}

/** `row` narrowed to `keys`: a local row in the shape a projection has. */
function pick(row: AnyRow, keys: readonly string[]): AnyRow {
    const out: AnyRow = {};
    for (const key of keys) if (Object.hasOwn(row, key)) setOwn(out, key, row[key]);
    return out;
}

/**
 * Read the store, and again when it fails. A browser that has stopped its
 * database process under an app in the background, or whose last one crashed
 * and still holds the files, has the database again moments later; taken for
 * empty, it showed nothing and sent nothing until the page was reloaded.
 */
async function stubbornly<T>(read: () => Promise<T>): Promise<T> {
    for (const wait of STORE_RETRY_WAITS_MS) {
        try {
            return await read();
        } catch {
            await new Promise((resolve) => setTimeout(resolve, wait));
        }
    }
    return read();
}

/** Stored entries in the order they were written; the store lists them by key. */
const oldestFirst = (entries: OfflineCacheRecord[]): OfflineCacheRecord[] => [...entries].sort((a, b) => a.cachedAt - b.cachedAt);

/** How long after a read of the store that failed it is read again. */
const STORE_RETRY_WAITS_MS = [50, 250];

/** How long after a sent write could not be taken out of the store that is tried again, and the longest that doubles to. */
const SENT_RETRY_MS = 250;
const MAX_SENT_RETRY_MS = 60_000;

/** A snapshot as read back from the store, its projected rows revived. */
function readSnapshot(value: unknown): QuerySnapshot {
    const snapshot = value as QuerySnapshot;
    return snapshot.rows ? { ...snapshot, rows: snapshot.rows.map((row) => hydrateRow<AnyRow>(row)) } : snapshot;
}

/**
 * A change the server confirmed, kept for the answers from before it. They do
 * not have it, and are what is shown until they are read again.
 */
interface ConfirmedWrite {
    asOf: number;
    /** The row before it: `null` when there was none, absent when this device does not know. */
    before?: AnyRow | null;
}

/** What the server said about one query, as ids into the local row database. */
interface QuerySnapshot {
    /**
     * When it was read ({@link OfflineManager.clock}): what was written since
     * is laid over it. Absent from an answer stored before this was kept.
     */
    asOf?: number;
    /** Set where realtime sent it: its `asOf` is then a guess, on the early side. */
    frame?: true;
    ids: (string | number)[];
    total: number;
    limit: number;
    offset: number;
    hasMore: boolean;
    /**
     * The server's own `meta`: what it did not count has no `total` there, and
     * its `nextCursor` continues the listing. Absent from an answer stored
     * before this was kept.
     */
    meta?: PaginationMeta;
    /**
     * For a projected query (`fields`, `distinct`), and for a table whose rows
     * carry no `id`: the rows the server answered with, as it sent them. A
     * projected row carries only the columns asked for, so it is kept with the
     * answer rather than in the row store, where it would replace the full row
     * every other query reads; a row without an `id` has no place there.
     */
    rows?: AnyRow[];
}

/**
 * Which user an operation runs for: the scope, and the epoch of that scope.
 *
 * Captured before an operation's first await and handed to every write it
 * makes to the local database or the queue — see `OfflineManager.scopeEpoch`.
 */
interface ScopeTicket {
    scope: string;
    epoch: number;
    /**
     * Taken while the scope is the last user's, unconfirmed
     * ({@link OfflineConfig.keepLastUser}). A request made then carries no
     * credentials, so its answer is what an anonymous caller may see — never
     * kept as the user's rows, and never a reason to drop one.
     */
    unverified?: true;
}

/** The queue's row ids for one table — see `OfflineManager.pendingIndex`. */
interface PendingIds {
    /** Rows any queued write writes to. */
    writes: Set<string>;
    /** Rows a queued write creates. */
    creates: Set<string>;
    /** The first queued write to each row. */
    first: Map<string, PendingMutation>;
}

/** What a subscription last said of the read it is for. */
interface LiveFrame {
    rows: Map<string, AnyRow>;
    page: PageOutline;
    /** For one row's subscription, the row: `rows` lacks it when there is none. */
    about?: string;
    /** When it came, as {@link CollectionState.answersAsOf} has it. */
    asOf?: number;
    /** It may be from before a write made here, and the read is made again. */
    doubted?: boolean;
    /** The differences a read has shown, and the read was made again for. */
    asked: Set<string>;
    timer?: ReturnType<typeof setTimeout>;
    /** It is being made again now. */
    confirming: boolean;
}

/** Which rows a read has, in order, and how many there are in all. */
interface PageOutline {
    ids: string;
    total?: number;
}

interface RowEntry {
    row: AnyRow;
    cachedAt: number;
    /** Bumped on every local change, so observers can diff cheaply. */
    rev: number;
    /** Created here, and still queued when it was put here: the server may never have it. */
    created?: boolean;
}

/**
 * Where rows come from: a read, sent when; a write made here, sent when, and
 * whether it `created` those not known before; or a realtime subscription's frame.
 */
type RowSource = { read: number } | { write: number; created: boolean } | { frame: string };

interface RowNews {
    /** On {@link OfflineManager.clock}. */
    asOf: number;
    /** When it arrived, in epoch milliseconds. */
    time: number;
    /** The subscription whose frame it was. */
    frame?: string;
    /** When a write made here last came back for the row. */
    written?: number;
}

interface CollectionState {
    rows: Map<string, RowEntry>;
    snapshots: Map<string, QuerySnapshot>;
    /**
     * Query keys whose snapshot came from a request that completed in this
     * session. Deliberately not persisted: a snapshot read back off disk is
     * exactly what "from the cache" means, however recent it looks.
     */
    fresh: Set<string>;
    /** The same, per row id, for `observeById`. */
    freshRows: Set<string>;
    /** Ids the server has confirmed do not exist — a negative cache. */
    absent: Set<string>;
    /**
     * Per row id, the version the server last reported for it — the
     * `If-Match` of an edit queued against it ({@link OfflineConfig.onConflict}).
     * In memory only: a version is a fact about a read, and a row read back off
     * disk has not been read from the server.
     */
    etags?: Map<string, string>;
    /**
     * Per row id, the changes the server confirmed that some answer may be
     * from before, oldest first. Kept in the store, for a reload and for the
     * other tabs. See {@link OfflineManager.changeSince}.
     */
    confirmed: Map<string, ConfirmedWrite[]>;
    /** Per row id, held or gone, how recent what is known of it is. */
    news: Map<string, RowNews>;
    /** Per query key, how recent its snapshot is ({@link OfflineManager.clock}). */
    answersAsOf: Map<string, number>;
    /** What {@link OfflineManager.askAgain} still has to ask for, by {@link OfflineManager.readKey}. */
    overtaken: Set<string>;
    /** How often it has asked of late, when it last did, and whether it is about to or doing so. */
    repeats: number;
    repeatedAt: number;
    repeating: boolean;
    /**
     * The reads on screen that last failed for a reason that passes and are to
     * be made again, and when that one was sent: an answer to an earlier one
     * does not stand in for it.
     */
    owed: Map<string, number>;
    /** What realtime last said of the reads on screen, by {@link OfflineManager.readKey}. */
    frames: Map<string, LiveFrame>;
    loaded?: Promise<void>;
    /**
     * True once the persisted rows are in memory. Observers must not emit
     * before this: an empty map during the load is not an empty table,
     * and emitting it would flash an empty list over real data.
     */
    ready: boolean;
}

function emptyCollection(ready: boolean): CollectionState {
    return {
        rows: new Map(),
        snapshots: new Map(),
        fresh: new Set(),
        freshRows: new Set(),
        absent: new Set(),
        confirmed: new Map(),
        news: new Map(),
        answersAsOf: new Map(),
        overtaken: new Set(),
        repeats: 0,
        repeatedAt: 0,
        repeating: false,
        owed: new Map(),
        frames: new Map(),
        ready
    };
}

/** Whether two versions of a row differ in a column both carry. */
function contradicts(held: AnyRow, answered: AnyRow): boolean {
    return Object.keys(answered).some((column) => column in held
        && JSON.stringify(held[column]) !== JSON.stringify(answered[column]));
}

function outlineOf(rows: readonly AnyRow[], total?: number): PageOutline {
    return { ids: JSON.stringify(rows.map((row) => hasId(row) ? String(row.id) : row)), total };
}

function rowsById(rows: readonly AnyRow[]): Map<string, AnyRow> {
    return new Map(rows.filter(hasId).map((row) => [String(row.id), row]));
}

interface Observer {
    slug: string;
    params?: FindParams;
    /** Set for observeById; then `params` is unused. */
    id?: string | number;
    emit: () => void;
    /** Re-run this observer's query against the server. */
    refresh: () => Promise<unknown>;
    signature?: string;
    error?: Error;
    settled: boolean;
}

// `\u0000` as an escape, not a raw NUL byte in the source. The value is
// identical — an id can never contain it, which is the point — but written raw it
// made this whole file test as binary, so every `grep` over the repo skipped
// all 1,700 lines of it in silence.
const MISSING = "\u0000missing";

/** Every value in lists and plain objects, as text. */
function scalarsIn(value: unknown, found = new Set<string>()): Set<string> {
    if (Array.isArray(value)) value.forEach((item) => scalarsIn(item, found));
    else if (isPlainObject(value)) Object.values(value).forEach((item) => scalarsIn(item, found));
    else found.add(String(value));
    return found;
}

/** Every string and number in what a write sends, as text. Kept: a queue is gone through again and again. */
const scalarsOf = (() => {
    const known = new WeakMap<PendingMutation, ReadonlySet<string>>();
    return (op: PendingMutation): ReadonlySet<string> => {
        const before = known.get(op);
        if (before) return before;
        const found = new Set<string>();
        const note = (value: unknown): void => {
            if (typeof value === "string" || typeof value === "number") found.add(String(value));
            else if (Array.isArray(value)) value.forEach(note);
            else if (isPlainObject(value)) Object.values(value).forEach(note);
        };
        note(op.data);
        note(op.updates?.map((update) => update.data));
        known.set(op, found);
        return found;
    };
})();

/**
 * The queued writes that wait, and which of the ones behind them have to wait
 * as well: those to the same row, those that name a row one of them is for, and
 * a delete of a row that one of them names. An upsert that was sent on a
 * natural key may be for any row of its table, and a create that was sent may
 * have made any row that goes by a number.
 */
class WaitingWrites {
    readonly ids: string[] = [];
    private readonly rows = new Set<string>();
    private readonly rowIds = new Set<string>();
    private readonly named = new Set<string>();
    private readonly tables = new Set<string>();
    private readonly wholeTables = new Set<string>();
    private readonly maybeNumbered = new Set<string>();

    add(op: PendingMutation, targets: readonly string[]): void {
        this.ids.push(op.mutationId);
        this.tables.add(op.collection);
        if (op.sent?.onConflict) this.wholeTables.add(op.collection);
        else if ((op.sent || op.lastError !== undefined) && mintedIdsOf(op).length > 0) this.maybeNumbered.add(op.collection);
        for (const id of targets) {
            this.rows.add(`${op.collection}|${id}`);
            this.rowIds.add(id);
        }
        for (const value of scalarsOf(op)) this.named.add(value);
    }

    hold(op: PendingMutation, targets: readonly string[]): boolean {
        if (this.ids.length === 0) return false;
        if (this.wholeTables.has(op.collection) || (op.sent?.onConflict && this.tables.has(op.collection))) return true;
        if (this.maybeNumbered.has(op.collection) && targets.some((id) => /^\d+$/.test(id))) return true;
        const deletes = op.type === "delete" || op.type === "deleteMany";
        if (targets.some((id) => this.rows.has(`${op.collection}|${id}`) || (deletes && this.named.has(id)))) return true;
        for (const value of scalarsOf(op)) if (this.rowIds.has(value)) return true;
        return false;
    }
}

/** Where site data is blocked, a browser can throw at the mere mention of it. */
function hasIndexedDB(): boolean {
    try {
        // Not there at all is Node, where memory is what anyone expects.
        if (typeof indexedDB === "undefined") return false;
        // `null` in some embedded browsers.
        if (indexedDB !== null) return true;
    } catch {
        // Refused as soon as it is read.
    }
    console.warn(
        "[corabase offline] The browser blocks site data for this page, so it keeps its offline data in memory " +
        "only: what is queued is lost when the page is closed."
    );
    return false;
}

/** In place of a table's name, which is never empty. */
const EVERY_TABLE = "";

/** The scope of whatever is cached and queued while nobody is signed in. */
const SIGNED_OUT_SCOPE = "anon";

/** The most rows one folded replay sends: the server's default bulk limit. */
const MAX_REPLAY_BATCH = 1_000;

/**
 * Named as the database is, which keeps its name from before the rename: a tab
 * on an older build listens on this one.
 */
const CHANNEL_NAME = "rebase-offline";

/** A row before and after a write: `null` is none, `undefined` one that is not known. */
type RowChange = [before: AnyRow | null | undefined, after: AnyRow | null | undefined];

/** How many confirmed changes to one row are told apart. */
const MAX_CONFIRMED_PER_ROW = 10;

/** The longest wait before asking again for an answer that keeps being overtaken. */
const MAX_REPEAT_WAIT_MS = 30_000;

/** How long after a write a realtime frame may still show its row as it was before. */
const FRAME_DELAY_MS = 10_000;

/** How far apart the frames of two subscriptions about one change arrive. */
const FRAMES_APART_MS = 1_000;

/** How long realtime is left to say what a read has said, before the read is made again. */
const CONFIRM_AFTER_MS = 2_000;

/** How long a tab leaves another to send what it queued. */
const OTHERS_QUEUE_WAIT_MS = 60_000;

/**
 * How long a replaced temporary id is remembered. It only has to outlast a tab
 * left open showing the row under it.
 */
const RENUMBERED_KEPT_MS = 7 * 24 * 60 * 60 * 1_000;

/**
 * Where {@link OfflineConfig.keepLastUser} keeps the last signed-in user's id.
 * In the cache area but under no user's scope, so clearing one user's data
 * leaves it alone.
 */
/** Kept in the offline database, whose names stay as they were before the rename (`offline-store.ts`). */
const LAST_USER_KEY = "rebase-offline:last-user";

export class OfflineManager {
    private readonly store: OfflineStore;
    private readonly maxCachedQueries: number;
    private readonly maxCachedRows: number;
    private readonly maxRetries: number;
    private readonly onSyncError?: OfflineConfig["onSyncError"];
    private readonly onConflict?: OfflineConfig["onConflict"];
    private readonly createInner: InnerFactory;
    private readonly inners = new Map<string, SDKTableClient<AnyRow>>();
    private readonly connectivity: ConnectivityMonitor;
    private readonly keepLastUser: boolean;
    private readonly replayBatchSize: number;
    /** False with `syncIntervalMs: 0`: nothing replays unless it is told to. */
    private readonly autoSync: boolean;

    private scope = SIGNED_OUT_SCOPE;
    /**
     * The scope is the last signed-in user's, taken without a confirmed
     * session ({@link resumeLastUser}). Nothing replays while it is set: the
     * queue is sent under the credentials of whoever is signed in, and nobody
     * is yet.
     */
    private unverified = false;
    /**
     * Set while the manager does not know whose data it holds: from
     * {@link holdScope} until the next {@link setScope}. `scope` is not
     * consulted meanwhile — no operation gets a {@link ScopeTicket}, and
     * nothing reads or writes the store.
     */
    private scopeHold?: { known: Promise<void>; release: () => void };
    /**
     * Bumped by every change of user, and by `clear()`.
     *
     * The load paths always re-checked the scope after their awaits; the write
     * paths did not. A `find` sent for user A that answered after B had signed
     * in wrote A's RLS-filtered rows into B's local database, under B's keys,
     * and showed them to B's observers; a replay acknowledged after the switch
     * dequeued a key under B's scope that did not exist, so A's write stayed
     * queued and was sent again when A came back. Every write now carries the
     * {@link ScopeTicket} its operation started under, and one that is stale
     * touches nothing that belongs to the new user.
     */
    private scopeEpoch = 0;
    /** The local database: normalized rows and query snapshots per table. */
    private collections = new Map<string, CollectionState>();
    /** In-memory mirror of the current scope's queue, in replay order. */
    private queueEntries: PendingMutation[] = [];
    private get queue(): PendingMutation[] {
        return this.queueEntries;
    }
    private set queue(next: PendingMutation[]) {
        this.queueEntries = next;
        this.pendingIndex = undefined;
    }
    /**
     * Per table, the row ids the queue writes to and the ones it creates
     * — {@link hasPending} and {@link isLocallyCreated}, which answering a
     * page asks once or twice per row. Each used to scan the whole queue: a
     * 500-row page against 200 queued writes read 80,000 queue entries, on
     * every emit. Built on first use after the queue changes.
     */
    private pendingIndex?: Map<string, PendingIds>;
    /**
     * The mutations currently on the wire: one, or the members of a folded
     * run (`replayBatchSize`).
     *
     * `flush` awaits `replay(op)` with `op` still at the head of `queue`, so for
     * the whole duration of that request the in-flight op is also the queue's
     * *tail* whenever it is the only entry. Both shortcuts in `enqueue` reach
     * for the tail, and neither may touch an op the server is already reading:
     *
     * - Coalescing an update into it mutates a payload that has already been
     *   serialized and sent, and `drop` then removes the whole entry on ACK —
     *   so the second edit is neither sent nor kept. A silently lost write.
     * - Cancelling it out against a delete assumes the server never saw the
     *   create. It is seeing it right now, so the row would be created and the
     *   delete never queued — an orphan row nothing will ever remove.
     *
     * Guarding on ids rather than on a boolean is what keeps this correct
     * when a folded run sends several at once, its last member the tail.
     */
    private readonly inFlight = new Set<string>();
    /**
     * The temporary ids the server has replaced, by the id — for a write that
     * is queued under one just after. Its tab had not heard yet, and the queue
     * it joined had already been moved to the new id. Kept in the store too,
     * under the user's scope, since the tab that sends that write may be
     * another; read back when a replay starts.
     */
    private renumberedRows = new Map<string, RenumberedRow[]>();
    /** What is subscribed to under an id that may be replaced — see {@link follow}. */
    private readonly followers = new Set<() => void>();
    private queueLoad?: Promise<void>;
    /**
     * Writes the database had no turn for, until each has been tried again.
     * They go last, or a few it never has one for would be all that is tried.
     */
    private readonly hadNoTurn = new Set<string>();
    /** Whether {@link queueLoad} is done. */
    private queueReady = false;
    /**
     * Every reading and changing of the stored queue, one after the other — see
     * {@link inTurn}.
     */
    private queueTurn: Promise<unknown> = Promise.resolve();
    /**
     * Writes that were sent, or refused, and may still be in the store, by
     * mutation id, as they were sent: {@link dropSent}. Until they are gone
     * from it, reading the queue again does not put them back in this tab's.
     */
    private readonly sent = new Map<string, { op: PendingMutation; ticket: ScopeTicket }>();
    /**
     * What was sent of writes the store had no room to mark `sent`, by mutation
     * id: this tab's and, as they tell it ({@link claim}), the others'.
     */
    private readonly unmarked = new Map<string, NonNullable<PendingMutation["sent"]>>();
    /**
     * The numbers given to rows of a create the store had no room to note, by
     * cache key, by its mutation id. Until it has, the create stays in it: sent
     * again by a later visit it is answered with the same numbers, and without
     * them what is queued for those rows was refused.
     */
    private readonly unstoredNumbers = new Map<string, Map<string, RenumberedRow>>();
    /** Refusals reported here whose record the store fails to remove. */
    private readonly told = new Set<string>();
    private sentTimer?: ReturnType<typeof setTimeout>;
    private sentWait = SENT_RETRY_MS;
    private queueTimer?: ReturnType<typeof setTimeout>;
    private queueWait = SENT_RETRY_MS;
    /** Tables another tab wrote to that could not be read, and when it did: {@link reloadLater}. */
    private readonly unread = new Map<string, number | undefined>();
    private reloadTimer?: ReturnType<typeof setTimeout>;
    private reloadWait = SENT_RETRY_MS;
    /** The writes being made now — see {@link inLine}. */
    private readonly writing = new Set<WriteInLine>();
    /** How many `onConflict` callbacks are running. */
    private resolving = 0;
    private othersQueueTimer?: ReturnType<typeof setTimeout>;
    /** Whether another tab may be writing to the same store. */
    private readonly shared: boolean;
    private flushPromise?: Promise<{ flushed: number; remaining: number }>;
    /** The {@link scopeEpoch} that {@link flushPromise} replays for, once its user is known. */
    private flushEpoch?: number;
    private queueListeners = new Set<(count: number) => void>();
    private statusListeners = new Set<(status: OfflineStatus) => void>();
    private observers = new Map<string, Set<Observer>>();
    private refreshPending = new Set<string>();
    private revCounter = 0;
    /**
     * Puts in order what the server says. The answer to a read may be as old as
     * its request, so it counts from when that was sent; a realtime frame and
     * the outcome of a write count from when they arrived. An answer older than
     * what is held is not taken over it, and is asked for again.
     *
     * In epoch milliseconds, so that another tab's word can be placed in it,
     * and always moving, so that no two moments are the same. The outcome of a
     * write counts from the end of its millisecond: which came first within
     * one, two tabs cannot tell, and a read must not claim a write it lacks.
     */
    private clock = 0;
    private tick(ofWrite = false): number {
        this.clock = Math.max(this.clock + 0.001, this.now() + (ofWrite ? 0.999 : 0));
        return this.clock;
    }
    /** How far the device's clock has been set back since. */
    private lag = 0;
    /**
     * The time, going on from where it was when the device's clock is set
     * back. Taken as it is, it stood still until the clock had caught up: for
     * as long, each frame counted as from before the last write, and what was
     * just stored was the first to be evicted.
     */
    private now(): number {
        const now = Date.now() + this.lag;
        // A write counts from the end of its millisecond, and ticks add up.
        if (now >= this.clock - 1_000) return now;
        this.lag += this.clock - now;
        return this.clock;
    }
    private readonly repeatTimers = new Set<ReturnType<typeof setTimeout>>();
    private disposed = false;
    /** Whether {@link requestPersistence} has asked. */
    private persistenceRequested = false;
    private currentStatus: OfflineStatus = { online: true, syncing: false, pending: 0 };
    private readonly channel?: BroadcastChannel;
    private readonly tabId = createMutationId();

    readonly api: OfflineApi;

    constructor(config: OfflineConfig, createInner: InnerFactory) {
        this.store = config.store
            ?? (hasIndexedDB() ? new IndexedDBOfflineStore() : new MemoryOfflineStore());
        this.maxCachedQueries = config.maxCachedQueriesPerTable ?? 50;
        this.maxCachedRows = config.maxCachedRowsPerTable ?? 5_000;
        this.maxRetries = config.maxRetries ?? 5;
        this.onSyncError = config.onSyncError;
        this.onConflict = config.onConflict;
        this.keepLastUser = config.keepLastUser === true;
        const batch = Math.floor(config.replayBatchSize ?? 1);
        this.replayBatchSize = Number.isFinite(batch) ? Math.min(Math.max(batch, 1), MAX_REPLAY_BATCH) : 1;
        this.createInner = createInner;

        const maxBackoffMs = config.syncIntervalMs ?? 60_000;
        this.autoSync = maxBackoffMs > 0;
        this.connectivity = new ConnectivityMonitor({
            maxBackoffMs: Math.max(1_000, maxBackoffMs),
            // With no retry timer nothing would ever reopen the window, so a
            // single failure would strand the client offline forever.
            respectBackoff: maxBackoffMs > 0
        });
        if (maxBackoffMs > 0) {
            this.connectivity.onRetryDue = () => { void this.retryDue(); };
        }
        // Whatever the retry policy: `0` turns off the timer, not the
        // browser's word that the connection is back (see `syncIntervalMs`).
        this.connectivity.onOnline = () => { void this.sync().catch(() => undefined); };
        this.connectivity.onChange((online) => {
            this.patchStatus({ online });
            if (!online) return;
            this.revalidateAll();
            // Whatever found the connection back also cancelled the retry that
            // was waiting for it.
            this.ensureReplay();
        });
        this.currentStatus.online = this.connectivity.isOnline();

        keepQueue(this.store, () => this.disposed ? [] : this.queue.map((op) => ({
            key: `${this.scope}|${op.mutationId}`, mutation: dehydrateMutation(op)
        })));
        // Other tabs share the same IndexedDB. Without this they would each
        // hold a stale copy of the row database and quietly diverge — one tab
        // showing an edit the other never learns about. A memory store is not
        // shared with anyone, so there is nothing to reconcile and the channel
        // would only relay writes between unrelated clients.
        const crossTab = config.crossTab ?? this.store instanceof IndexedDBOfflineStore;
        this.shared = crossTab || this.store instanceof IndexedDBOfflineStore;
        if (crossTab && typeof BroadcastChannel !== "undefined") {
            try {
                this.channel = new BroadcastChannel(CHANNEL_NAME);
                this.channel.onmessage = (event: MessageEvent) => this.onBroadcast(event.data);
                // Node's BroadcastChannel is ref'd, and a script that opened a
                // client should still be able to exit.
                unref(this.channel);
            } catch {
                // Not fatal: a browser that refuses the channel just loses
                // cross-tab propagation.
            }
        }

        this.api = {
            sync: () => {
                // Asked for by name: whatever waits gets its attempt.
                this.nothingWaits();
                return this.sync();
            },
            pending: async (options) => {
                if (options?.orphaned) {
                    await this.scopeKnown();
                    if (this.scope === SIGNED_OUT_SCOPE) return [];
                    // Read off the store, never loaded into `queue`: nothing
                    // here may replay under the signed-in user's credentials.
                    return (await this.readQueue(`${SIGNED_OUT_SCOPE}|`)).map(forApp);
                }
                await this.ensureQueueLoaded();
                // Deep-copied: these are live queue entries, and a caller must
                // not be able to edit what will be replayed. Through the codec, which a bare
                // structured clone would flatten every class instance past.
                return this.queue.map((m) => forApp(hydrateMutation(structuredClone(dehydrateMutation(m)))));
            },
            status: () => ({ ...this.currentStatus }),
            onStatusChange: (listener) => {
                this.statusListeners.add(listener);
                return () => this.statusListeners.delete(listener);
            },
            clear: async (options) => {
                await this.scopeKnown();
                if (options?.orphaned) {
                    if (this.scope === SIGNED_OUT_SCOPE) return;
                    await this.store.clear(`${SIGNED_OUT_SCOPE}|`);
                    await this.store.clear(refusedPrefix(SIGNED_OUT_SCOPE));
                    // A tab still signed out holds that queue in memory.
                    this.broadcast({ type: "queue" }, SIGNED_OUT_SCOPE);
                    return;
                }
                // Anything in flight was read for the rows being thrown away.
                this.scopeEpoch++;
                this.renumberedRows.clear();
                this.nothingWaits();
                const { scope } = this;
                await this.store.clear(`${scope}|`);
                await this.store.clear(refusedPrefix(scope));
                this.queue = [];
                this.resetCollections();
                this.patchStatus({ pending: 0, lastError: undefined });
                this.notifyQueue();
                for (const slug of this.observers.keys()) this.notifyCollection(slug, false);
            },
            onQueueChange: (listener) => {
                this.queueListeners.add(listener);
                return () => this.queueListeners.delete(listener);
            }
        };
    }

    /**
     * Cache and queue are partitioned per signed-in user: cached rows are
     * RLS-filtered for the user who fetched them, and queued writes must
     * replay under the credentials that made them — so neither may ever leak
     * across a sign-out/sign-in on a shared browser.
     */
    setScope(uid: string | undefined, options?: { unverified?: boolean }): void {
        const next = uid || SIGNED_OUT_SCOPE;
        const unverified = next !== SIGNED_OUT_SCOPE && options?.unverified === true;
        if (!unverified) this.rememberUser(uid);
        const hold = this.scopeHold;
        if (!hold && next === this.scope) {
            if (this.unverified && !unverified) {
                // The user this device was showing is the one signed in: their
                // rows stay where they are, and their queue can go now. What was
                // read meanwhile was a visitor's.
                this.unverified = false;
                this.confirming?.settle();
                this.patchStatus({ unverifiedUser: undefined });
                this.revalidateAll();
                void this.sync().catch(() => undefined);
            }
            return;
        }
        this.scope = next;
        this.unverified = unverified;
        this.scopeHold = undefined;
        this.confirming?.settle();
        this.leaveScope();
        this.patchStatus({ unverifiedUser: unverified || undefined });
        // What was waiting for a user runs for this one.
        hold?.release();
        this.revalidateAll();
        // The returning user's queue may hold writes from a previous session.
        void this.sync().catch(() => undefined);
    }

    /** Whether the manager was created with {@link OfflineConfig.keepLastUser}. */
    get keepsLastUser(): boolean {
        return this.keepLastUser;
    }

    /**
     * Take the scope of the last user who signed in on this device, without a
     * session — for a load whose session restore could not reach the server.
     * See {@link OfflineConfig.keepLastUser}. With no user remembered (or the
     * option off) this is the signed-out scope, as it would have been anyway.
     *
     * Only while the scope is still held: an auth event that settled it while
     * the id was being read is newer news.
     */
    async resumeLastUser(): Promise<void> {
        let uid: string | undefined;
        if (this.keepLastUser) {
            try {
                const entry = await this.store.getCache(LAST_USER_KEY);
                if (typeof entry?.value === "string" && entry.value) uid = entry.value;
            } catch {
                // A store that cannot be read has no user to offer.
            }
        }
        if (!this.scopeHold) return;
        this.setScope(uid, { unverified: uid !== undefined });
    }

    /**
     * Keep the signed-in user's id for {@link resumeLastUser}, or forget it at
     * sign-out. Forgetting does not depend on the option, so turning it off
     * does not leave the last id behind for good.
     */
    private rememberUser(uid: string | undefined): void {
        const write = uid
            ? (this.keepLastUser ? this.store.setCache(LAST_USER_KEY, { value: uid, cachedAt: Date.now() }) : undefined)
            : this.store.deleteCache([LAST_USER_KEY]);
        void write?.catch(() => undefined);
    }

    /**
     * Forget whose data this is until the next {@link setScope}.
     *
     * For the time before the client knows who is signed in — a session being
     * restored on load. Taking that time for "signed out" would put the user's
     * own writes in the signed-out queue, which no sign-in replays, and show
     * them the signed-out local database instead of theirs.
     *
     * Meanwhile the manager has no scope at all. Every operation — a read, a
     * write, a replay, `pending()`, `clear()` — waits for one and then runs
     * for whoever it turns out to be, and nothing reads or writes the store.
     * A realtime frame arriving in between is handed on as the server sent it
     * and kept nowhere.
     */
    holdScope(): void {
        if (this.scopeHold) return;
        let release!: () => void;
        const known = new Promise<void>((resolve) => { release = resolve; });
        this.scopeHold = { known, release };
        this.leaveScope();
    }

    /** Let go of the current user's rows and queue: in memory, and on screen. */
    private leaveScope(): void {
        this.scopeEpoch++;
        this.nothingWaits();
        this.renumberedRows.clear();
        this.queueLoad = undefined;
        this.queueReady = false;
        this.hadNoTurn.clear();
        this.queue = [];
        this.resetCollections();
        this.patchStatus({ pending: 0, lastError: undefined });
        this.notifyQueue();
        // Everything on screen belongs to the previous user.
        for (const slug of this.observers.keys()) this.notifyCollection(slug, false);
    }

    /** Settles once it is known whose data this is, and the server was asked whether they are signed in. */
    private async userKnown(): Promise<void> {
        await this.scopeKnown();
        if (this.unverified) await this.confirmUser();
    }

    /** Settles once the manager knows whose data it holds — see {@link holdScope}. */
    private async scopeKnown(): Promise<void> {
        while (this.scopeHold) await this.scopeHold.known;
    }

    /**
     * The user an operation is running for — see {@link scopeEpoch} — or
     * nothing while that is not known ({@link holdScope}). An operation takes
     * it as `this.ticket() ?? await this.nextTicket()`, before its first await.
     */
    private ticket(): ScopeTicket | undefined {
        if (this.scopeHold) return undefined;
        return this.currentTicket();
    }

    /** The ticket of whoever the held scope turns out to be. */
    private async nextTicket(): Promise<ScopeTicket> {
        await this.scopeKnown();
        return this.currentTicket();
    }

    private currentTicket(): ScopeTicket {
        return this.unverified
            ? { scope: this.scope, epoch: this.scopeEpoch, unverified: true }
            : { scope: this.scope, epoch: this.scopeEpoch };
    }

    /**
     * A filtered write runs on the server or not at all: refused while writes
     * are being queued, and while this table has queued writes the
     * server has not seen — the filter would be judged against rows they are
     * about to change. Nor when it names a row still waiting to be created.
     */
    private assertOnlineForFilteredWrite(slug: string, method: string, values: unknown): void {
        if (this.sendsWrites() && !this.isBehindQueue(slug, "any", values)) return;
        throw new CorabaseClientError(
            `${method}() on "${slug}" needs the server: which rows a filter matches is the server's answer, ` +
            "so a filtered write is not queued offline, nor sent ahead of writes this table still has queued.",
            { code: "OFFLINE_FILTERED_WRITE_UNSUPPORTED" }
        );
    }

    /**
     * Make a write once the earlier ones to its rows have been: answered by the
     * server, or put in the queue.
     *
     * Whether one on the wire will have to be queued is not known until its
     * request fails. Another write to the row sent meanwhile got there first,
     * and the queued one then replayed over it.
     *
     * Called before the write's first await, which is also when its ticket has
     * to be taken. `rows` is `"any"` for a write whose rows only the server can
     * tell.
     */
    private async inLine<T>(
        slug: string,
        rows: readonly (string | number)[] | "any",
        write: (ticket: ScopeTicket, line: WriteInLine) => Promise<T>
    ): Promise<T> {
        const held = this.ticket();
        const ids = rows === "any" ? undefined : new Set(rows.flatMap((id) => [String(id), String(this.currentId(slug, id))]));
        const ahead = [...this.writing].filter((other) =>
            other.slug === slug && (!ids || !other.ids || [...ids].some((id) => other.ids?.has(id))));
        let release = () => {};
        const done = new Promise<void>((resolve) => { release = resolve; });
        const line: WriteInLine = { slug, ids, done, release, syncing: false };
        this.writing.add(line);
        try {
            const ticket = held ?? await this.nextTicket();
            for (const other of ahead) await other.done;
            await this.ensureCollection(slug);
            return await write(ticket, line);
        } finally {
            this.writing.delete(line);
            release();
        }
    }

    /** Before a write is sent: have the queue as it is now, other tabs' writes included. */
    private async readQueueAhead(ticket: ScopeTicket): Promise<void> {
        if (!this.sendsWrites(ticket)) return;
        await this.ensureQueueLoaded();
        await (this.shared ? this.reloadQueue() : this.queueTurn);
        // Another tab may have had rows numbered that the queue, or the app
        // itself, still names by their temporary ids.
        if (this.shared) await this.loadRenumberedRows(ticket);
    }

    /**
     * Whether an earlier write is still queued that this one must not overtake:
     * one to any of its rows, or the create of a row its `values` name. Sent
     * now, it would be overwritten when that one replays, or refused over a
     * row the server has not heard of.
     *
     * Which rows an earlier write is for is not always known. An upsert by a
     * natural key, queued because its answer was lost, may be for any of the
     * table's; and a create that has been sent may have made the row this one
     * is for, seen in a read under the server's id while what is queued for it
     * still goes by the temporary one.
     */
    private isBehindQueue(slug: string, rows: readonly (string | number)[] | "any", values?: unknown): boolean {
        if (this.queue.length === 0) return false;
        if (rows === "any" ? this.hasPendingIn(slug) : rows.some((id) => this.hasPending(slug, id))) return true;
        // Queued under the id its row had before the server numbered it, and
        // sent under the number.
        if (rows !== "any" && this.renumberedRows.size > 0
            && this.queue.some((op) => rows.some((id) => this.touches(this.withServerIds(op), slug, String(id))))) return true;
        // A UUID is kept by a server that takes one, so it is in doubt only
        // where rows turn out to be numbered: the table was empty here when it
        // was minted.
        const numbered = rows !== "any" && rows.some((id) => typeof id === "number");
        if (rows.length > 0 && this.queue.some((op, i) => op.collection === slug && op.sent !== undefined
            && (op.sent.onConflict !== undefined
                || mintedIdsOf(op).some((id) => (typeof id === "number" || numbered)
                    && this.queue.slice(i + 1).some((later) => this.touches(later, slug, String(id))))))) return true;
        return this.namesQueuedRow(values);
    }

    /**
     * Send what is queued ahead of a write that cannot itself be queued, since
     * only the server can tell which row it is for or whether it applies.
     *
     * Not from within `onConflict`: the replay is waiting for that to return.
     */
    private async settleQueueAhead(
        slug: string,
        rows: readonly (string | number)[] | "any",
        values: unknown,
        ticket: ScopeTicket,
        line: WriteInLine
    ): Promise<void> {
        await this.readQueueAhead(ticket);
        if (this.resolving > 0 || !this.sendsWrites(ticket) || !this.isBehindQueue(slug, rows, values)) return;
        line.syncing = true;
        await this.sync().catch(() => undefined);
        line.syncing = false;
    }

    /**
     * Whether a write may go to the server now. Not while the scope is the last
     * user's, unconfirmed: it would go out with no credentials, as nobody. Nor
     * when `ticket`'s user is no longer the one signed in: it would go out as
     * whoever is. It queues for its author instead, as it does offline.
     */
    private sendsWrites(ticket?: ScopeTicket): boolean {
        if (ticket && this.authorLeft(ticket)) return false;
        return this.connectivity.shouldAttempt() && !this.unverified;
    }

    /** Whether the user an operation was asked for is no longer the one signed in. */
    private authorLeft(ticket: ScopeTicket): boolean {
        return ticket.scope !== SIGNED_OUT_SCOPE && ticket.scope !== this.scope;
    }

    /**
     * Refuse to replay `ticket`'s queued write once its user is no longer the
     * one signed in. Asked right before each request: marking a write as sent
     * waits on the store, and a sign-in can land in that wait.
     */
    private assertStillTheirs(ticket: ScopeTicket): void {
        if (ticket.scope !== this.scope) throw accountChangedError();
    }

    /** Asks the server who is signed in; see {@link confirmUserWith}. */
    private askWhoIsSignedIn?: () => Promise<void>;
    private confirming?: { done: Promise<void>; settle: () => void };

    /**
     * `ask` finds out whose session it is while the scope is unconfirmed, and
     * says so with {@link setScope}. It rejects when the server did not say,
     * and is then called again as a queued write is sent again: with the retry
     * timer, an `online` event, `sync()`, or a read that got through.
     */
    confirmUserWith(ask: () => Promise<void>): void {
        this.askWhoIsSignedIn = ask;
        this.ensureReplay();
    }

    private confirmUser(): Promise<void> {
        if (this.confirming) return this.confirming.done;
        const ask = this.askWhoIsSignedIn;
        if (!ask) return Promise.resolve();
        let settle = () => {};
        const done = new Promise<void>((resolve) => { settle = resolve; }).finally(() => { this.confirming = undefined; });
        this.confirming = { done, settle };
        ask().then(() => {
            if (this.unverified) this.connectivity.deferRetry();
        }, (error: unknown) => {
            // Not "offline": reads may be getting through all the same.
            if (this.unverified) this.connectivity.deferRetry(retryAfterMs(error));
        }).finally(settle);
        return done;
    }

    /**
     * A request made while the scope is unconfirmed got through, so the session
     * can be asked about — unless that was just tried, and waits its turn.
     */
    private reachedUnconfirmed(): void {
        if (!this.connectivity.retryScheduled()) void this.sync().catch(() => undefined);
    }

    /**
     * Whether `error` answers a read that carried no credentials, since its user
     * is not confirmed yet: a 401, mostly. It says nothing about what they may
     * read, so the local rows answer, but the server is there.
     */
    private refusedForNobody(error: unknown, ticket: ScopeTicket): boolean {
        if (!ticket.unverified || !this.isCurrent(ticket)) return false;
        if (isNetworkError(error) || isRetryableError(error) || isForeignAnswer(error)) return false;
        this.connectivity.markSuccess();
        this.reachedUnconfirmed();
        return true;
    }

    /** Whether an operation's user is still the signed-in one. */
    private isCurrent(ticket: ScopeTicket): boolean {
        return ticket.epoch === this.scopeEpoch;
    }

    /**
     * Throw away every local row, for a scope change or an explicit clear.
     *
     * The state objects are replaced rather than emptied, so a load still in
     * flight for the previous user fails its identity check and discards what
     * it read instead of grafting it onto the new one. The replacements are
     * marked ready: nothing needs loading until something asks, and observers
     * have to be told *now* that the rows they are showing are gone.
     */
    private resetCollections(): void {
        const slugs = [...this.collections.keys()];
        this.collections = new Map();
        for (const slug of slugs) {
            this.collections.set(slug, emptyCollection(true));
        }
    }

    /** Release listeners, timers and the cross-tab channel (client.close()). */
    dispose(): void {
        this.disposed = true;
        this.connectivity.dispose();
        clearTimeout(this.othersQueueTimer);
        clearTimeout(this.sentTimer);
        clearTimeout(this.queueTimer);
        clearTimeout(this.reloadTimer);
        for (const timer of this.repeatTimers) clearTimeout(timer);
        try {
            this.channel?.close();
        } catch {
            // A channel that is already closed is not a problem.
        }
        this.observers.clear();
        this.followers.clear();
        this.queueListeners.clear();
        this.statusListeners.clear();
    }

    // ─── Table wrapping ──────────────────────────────────────────────────────

    wrap<M extends AnyRow>(slug: string, inner: TableClient<M>): TableClient<M> {
        this.inners.set(slug, inner as SDKTableClient<AnyRow>);

        /**
         * `find`, and the page reader of `iterate()` / `findAll()` when `walk`
         * is set.
         *
         * A walk reads `meta.hasMore` as the server's word on whether to go
         * on. A page the server never answered here is evaluated over whatever
         * rows happen to be cached, and its `hasMore` is about those rows — so
         * offline, `findAll()` stopped at the first such page and returned a
         * fraction of the table as the whole of it, with nothing to tell
         * the two apart. A walk refuses that page instead.
         */
        const findPage = async (params: FindParams<M> | undefined, walk: boolean): Promise<FindResult<M>> => {
            const ticket = this.ticket() ?? await this.nextTicket();
            const state = await this.ensureCollection(slug);
            params = this.withCurrentIds(params);
            const key = buildQueryString(params);
            const asOf = this.tick();
            if (!this.connectivity.shouldAttempt()) this.oweRead(slug, key, asOf);
            else {
                state.owed.delete(key);
                try {
                    const res = await inner.find(params);
                    this.connectivity.markSuccess();
                    // Answered for a user who has since signed out: theirs
                    // to read, not the next user's to keep.
                    if (!this.isCurrent(ticket)) return res;
                    // Read with no credentials: the local rows answer.
                    if (ticket.unverified) this.reachedUnconfirmed();
                    else {
                        const snapshot = await this.takePage(slug, params, res, ticket, asOf);
                        if (!this.isCurrent(ticket)) return res;
                        const answer = this.answer<M>(slug, params, snapshot);
                        this.evictRows(slug);
                        this.notifyCollection(slug, false);
                        return { data: answer.data, meta: answer.meta };
                    }
                } catch (error) {
                    if (isNetworkError(error)) this.connectivity.markFailure();
                    if (this.isCurrent(ticket) && this.isPassing(error)) this.oweRead(slug, key, asOf, error);
                    if (!isNetworkError(error) && !this.refusedForNobody(error, ticket)) {
                        // A 5xx or a rate limit still deserves the cached
                        // answer rather than an exception the app has to
                        // special-case, but only when we have one.
                        if ((isRetryableError(error) || this.isOverQueuedRow(error, params)) && this.hasLocalAnswer(state, slug, params)
                            && !(walk && !this.snapshotFor(slug, params))) {
                            const answer = this.answer<M>(slug, params, this.snapshotFor(slug, params));
                            return { data: answer.data, meta: answer.meta };
                        }
                        // Refused, and it will be again.
                        if (!isRetryableError(error)) state.overtaken.delete(key);
                        throw error;
                    }
                }
            }
            if (walk && !this.snapshotFor(slug, params)) throw unwalkable();
            const answer = this.localFind<M>(slug, params, asOf);
            // Falling back is a state change even when the rows are the
            // same — it is how a "showing cached data" badge lights up.
            this.notifyCollection(slug, false);
            return { data: answer.data, meta: answer.meta };
        };
        const unwalkable = () => offlineError(
            `Offline: a page of "${slug}" the server has not answered on this device is needed to ` +
            "read the table to the end, and the local database cannot say what is on it."
        );

        const wrapped: TableClient<M> = {
            find: (params?: FindParams<M>) => findPage(params, false),

            // Paginates through the local database page by page as the server
            // answered those pages here, and rejoins the network mid-walk if
            // it returns. A page it never answered fails the walk — see
            // `findPage`.
            iterate: (params?: IterateParams<M>) => paginateFind<M>((p) => findPage(p, true), params, slug),

            findAll: (params?: FindAllParams<M>) => collectAllPages<M>((p) => findPage(p, true), params, slug),

            findById: async (id: string | number, options?: ByIdReadOptions) => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                id = this.currentId(slug, id);
                // Read once more when something newer overtook the answer: what
                // is handed over is the row, and its version with it.
                const key = this.readKey(slug, { id });
                if (!this.connectivity.shouldAttempt()) this.oweRead(slug, key, this.tick());
                for (let read = 0; read < 2 && this.connectivity.shouldAttempt(); read++) {
                    this.collections.get(slug)?.owed.delete(key);
                    const asOf = this.tick();
                    try {
                        const row = await inner.findById(id, options);
                        this.connectivity.markSuccess();
                        if (!this.isCurrent(ticket)) return row;
                        // Read with no credentials: a 404 here is not the
                        // server saying the user's row is gone.
                        if (ticket.unverified) {
                            this.reachedUnconfirmed();
                            break;
                        }
                        // No `id` to keep it under: the server's answer is all there is.
                        if (row !== undefined && !hasId(row)) return row;
                        const overtaken = await this.takeRow(slug, id, row, ticket, asOf);
                        this.notifyCollection(slug, false);
                        if (overtaken) {
                            if (read > 0) this.askAgain(slug, this.readKey(slug, { id }));
                            continue;
                        }
                        this.collections.get(slug)?.overtaken.delete(this.readKey(slug, { id }));
                        const local = this.localRow<M>(slug, id);
                        // The row's version, as the server reported it, so
                        // `etagOf(row)` works as it does without offline. Not
                        // on a row a queued write has changed here: that is
                        // not the version the server holds.
                        const etag = etagOf(row);
                        return etag && local !== undefined && !this.hasPending(slug, id)
                            ? withETag({ ...local }, etag)
                            : local;
                    } catch (error) {
                        if (this.isCurrent(ticket) && this.isPassing(error)) this.oweRead(slug, key, asOf, error);
                        if (isNetworkError(error)) this.connectivity.markFailure();
                        else if (this.refusedForNobody(error, ticket)) break;
                        else if (read === 0 && !this.isOverQueuedRow(error, id)) {
                            if (!isRetryableError(error)) this.collections.get(slug)?.overtaken.delete(this.readKey(slug, { id }));
                            throw error;
                        }
                        // The row held is newer than the one answered first.
                        if (read > 0) this.askAgain(slug, this.readKey(slug, { id }));
                        break;
                    }
                }
                const local = this.localRow<M>(slug, id);
                if (local !== undefined || this.hasPending(slug, id)) return local;
                // "Not there" is an answer, and one we may already have.
                if (this.collections.get(slug)?.absent.has(String(id))) return undefined;
                throw offlineError(
                    `Offline: "${slug}" row ${String(id)} is not in the local database.`
                );
            },

            get: async (id: string | number) => {
                // Defined in terms of the wrapper's own `findById`, so the whole
                // offline path — local row, pending write, the "not in the local
                // database" error — applies unchanged, and only the absent case
                // differs.
                const row = await wrapped.findById(id);
                if (row === undefined) {
                    throw new CorabaseApiError(
                        `No record with id ${JSON.stringify(String(id))} in "${slug}".`,
                        { status: 404, code: "NOT_FOUND" }
                    );
                }
                return row;
            },

            create: (data: Partial<M>, id?: string | number, options?: WriteOptions) => this.inLine(slug, namedIds([id ?? (data as AnyRow).id]), async (ticket) => {
                // Named before it is sent: if the answer is lost, the queued
                // replay presents the same key on the same request, and the
                // server can tell it from a second create. A key of the app's
                // may be from an attempt of its own, so the write is queued as
                // one already sent, here and in every write below.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                await this.readQueueAhead(ticket);
                data = this.withCurrentIds(data);
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, namedIds([id ?? (data as AnyRow).id]), data)) {
                    try {
                        const sentAt = this.tick();
                        const row = await inner.create(data, id, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        await this.ingestOwn(slug, [row], ticket, sentAt, true);
                        this.notifyCollection(slug);
                        this.scheduleRefresh(slug);
                        return row;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                    }
                }
                const providedId = id ?? (data as AnyRow).id as string | number | undefined;
                const rowId = providedId ?? this.mintOfflineId(slug);
                const row = optimisticRow<M>(data as AnyRow, rowId);
                await this.enqueue({
                    collection: slug,
                    type: "create",
                    id: rowId,
                    data: row,
                    generatedId: providedId === undefined,
                    ...(sent || options?.idempotencyKey ? { sent: { idempotencyKey, data: { ...(data as AnyRow) }, id } } : {})
                }, ticket, sent);
                this.notifyCollection(slug);
                return row;
            }),

            createMany: (
                data: Partial<M>[],
                options?: { upsert?: boolean; onConflict?: readonly string[] } & WriteOptions
            ) => this.inLine(slug, options?.onConflict?.length ? "any" : rowIds(data), async (ticket, line) => {
                if (!Array.isArray(data)) {
                    throw invalidBulkBody("createMany expects an array of records.");
                }
                if (data.length === 0) return [];
                let targets = options?.onConflict?.length ? "any" as const : rowIds(data);
                if (targets === "any") await this.settleQueueAhead(slug, targets, data, ticket, line);
                // As in `create`: the key the batch is sent under is the key
                // its replay is sent under.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                await this.readQueueAhead(ticket);
                data = this.withCurrentIds(data);
                if (targets !== "any") targets = rowIds(data);
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, targets, data)) {
                    try {
                        const sentAt = this.tick();
                        const rows = await inner.createMany(data, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        await this.ingestOwn(slug, rows, ticket, sentAt, !options?.upsert);
                        this.notifyCollection(slug);
                        this.scheduleRefresh(slug);
                        return rows;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                    }
                }
                // Refused for the reason `upsert` refuses it: which row a
                // natural key names is the server's to find, and the rows below
                // are about to be given ids that name none of them. A batch
                // already sent is different — its replay is that same request.
                if (!sent && options?.onConflict?.length) {
                    throw new CorabaseClientError(
                        `Cannot upsert into "${slug}" while offline: the rows it would replace can only be ` +
                        "found by the server. Upserting on the primary key, with the key in each row, is " +
                        "queued; upserting on a natural key is not.",
                        { code: "OFFLINE_UPSERT_UNSUPPORTED" }
                    );
                }
                const rows = data.map((r) =>
                    optimisticRow<M>(r as AnyRow, ((r as AnyRow).id as string | number) ?? this.mintOfflineId(slug)));
                await this.enqueue({
                    collection: slug,
                    type: "createMany",
                    data: rows,
                    mintedIds: rows.filter((_, i) => (data[i] as AnyRow).id === undefined || (data[i] as AnyRow).id === null)
                        .map((row) => row.id as string | number),
                    upsert: options?.upsert,
                    ...(sent || options?.idempotencyKey
                        ? {
                            sent: {
                                idempotencyKey,
                                data: data.map((r) => ({ ...(r as AnyRow) })),
                                ...(options?.onConflict?.length ? { onConflict: [...options.onConflict] } : {})
                            }
                        }
                        : {})
                }, ticket, sent);
                this.notifyCollection(slug);
                return rows;
            }),

            /**
             * Upsert, with the one case that cannot be resolved without the
             * server refused rather than guessed.
             *
             * On the primary key an upsert is create-or-replace, which the
             * local store can do and the queue already carries (`createMany`
             * with `upsert`). On a natural key it is not: deciding whether a
             * row with that email exists means an index this store does not
             * keep, and inventing an id would insert a duplicate the moment the
             * queue drains — the exact outcome upsert exists to prevent.
             */
            upsert: (data: Partial<M>, options?: UpsertOptions<M>) => this.inLine(slug, upsertRows(data as AnyRow, options), async (ticket, line) => {
                let target = upsertRows(data as AnyRow, options);
                if (target === "any" || options?.where || options?.ignoreDuplicates) {
                    await this.settleQueueAhead(slug, target, data, ticket, line);
                }
                // As in `create`: the key it is sent under is its replay's.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                let sendFailure: unknown;
                await this.readQueueAhead(ticket);
                data = this.withCurrentIds(data);
                target = upsertRows(data as AnyRow, options);
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, target, data)) {
                    try {
                        const sentAt = this.tick();
                        const row = await inner.upsert(data, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        // A stored row a conflict rule kept comes back as nothing.
                        if (row) await this.ingestOwn(slug, [row], ticket, sentAt);
                        this.notifyCollection(slug);
                        this.scheduleRefresh(slug);
                        return row;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                        sendFailure = error;
                    }
                }
                // Whether a conflict rule keeps the stored row is the server's to
                // decide, on the row it holds: not something to guess and queue.
                if (options?.where || options?.ignoreDuplicates) {
                    if (sent) throw outcomeUnknown(`an upsert into "${slug}"`, { idempotencyKey, cause: sendFailure });
                    throw new CorabaseClientError(
                        `Cannot upsert into "${slug}" with \`where\` or \`ignoreDuplicates\` while offline: ` +
                        "whether the stored row is kept is decided by the server, on the row it holds.",
                        { code: "OFFLINE_UPSERT_UNSUPPORTED" }
                    );
                }
                // As in `createMany`, one already sent is queued all the same: it
                // may have been applied, and its replay is that same request.
                if (!sent && target === "any") {
                    throw new CorabaseClientError(
                        `Cannot upsert into "${slug}" while offline: the row it would replace can only be ` +
                        "found by the server. Upserting on the primary key, with the key in the row, is " +
                        "queued; upserting on a natural key is not.",
                        { code: "OFFLINE_UPSERT_UNSUPPORTED" }
                    );
                }
                const providedId = (data as AnyRow).id as string | number | undefined;
                const rowId = providedId ?? this.mintOfflineId(slug);
                const row = optimisticRow<M>(data as AnyRow, rowId);
                await this.enqueue({
                    collection: slug,
                    type: "createMany",
                    data: [row],
                    upsert: true,
                    mintedIds: providedId === undefined ? [rowId] : [],
                    ...(sent || options?.idempotencyKey
                        ? {
                            sent: {
                                idempotencyKey,
                                data: [{ ...(data as AnyRow) }],
                                ...(options?.onConflict?.length ? { onConflict: [...options.onConflict] } : {})
                            }
                        }
                        : {})
                }, ticket, sent);
                this.notifyCollection(slug);
                return row;
            }),

            updateMany: (
                updates: { id: string | number; data: Partial<M> | UpdateValues<Partial<M>> }[],
                options?: WriteOptions
            ) => this.inLine(slug, rowIds(updates), async (ticket) => {
                if (!Array.isArray(updates)) {
                    throw invalidBulkBody("updateMany expects an array of { id, data } entries.");
                }
                if (updates.length === 0) return [];
                // Any row in the batch with a write already queued sends the
                // whole batch to the queue. Splitting it — some rows now, some
                // later — would break the one guarantee a batch makes, that its
                // rows land together, and would reorder writes against a row
                // whose own create has not landed yet.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                let sendFailure: unknown;
                await this.readQueueAhead(ticket);
                updates = updates.map((u) => ({ id: this.currentId(slug, u.id), data: this.withCurrentIds(u.data) }));
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, rowIds(updates), updates.map((u) => u.data))) {
                    try {
                        const sentAt = this.tick();
                        const rows = await inner.updateMany(updates, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        await this.ingestOwn(slug, rows, ticket, sentAt);
                        this.notifyCollection(slug);
                        return rows;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                        sendFailure = error;
                    }
                }
                if (updates.some((u) => hasFieldOperation(u.data as Record<string, unknown>))) {
                    throw fieldOperationNotQueued(slug, sent ? { idempotencyKey, cause: sendFailure } : undefined);
                }
                const rows = await this.enqueue({
                    collection: slug,
                    type: "updateMany",
                    updates: updates.map((u) => ({ id: u.id,
data: u.data as AnyRow })),
                    ...(sent || options?.idempotencyKey ? { sent: { idempotencyKey } } : {})
                }, ticket, sent);
                this.notifyCollection(slug);
                return updates.map(({ id }, i) => optimisticRow<M>(rows[i] ?? {}, id));
            }),

            /**
             * Online only. Which rows a filter matches is the server's answer —
             * the local store holds a subset of them — so a filtered write is
             * never applied locally or queued. The rows it updated are folded
             * into the store; a filtered delete refreshes the table.
             */
            updateWhere: (query: FilteredWriteParams<M>, data: Partial<M> | UpdateValues<Partial<M>>, options?: WriteOptions) => this.inLine(slug, "any", async (ticket) => {
                await this.readQueueAhead(ticket);
                if (this.authorLeft(ticket)) throw accountChangedError();
                this.assertOnlineForFilteredWrite(slug, "updateWhere", [query, data]);
                const sentAt = this.tick();
                const rows = await inner.updateWhere(this.withCurrentIds(query), this.withCurrentIds(data), options);
                this.connectivity.markSuccess();
                await this.ingestOwn(slug, rows, ticket, sentAt);
                this.notifyCollection(slug);
                this.scheduleRefresh(slug);
                return rows;
            }),

            deleteWhere: (query: FilteredWriteParams<M>, options?: WriteOptions) => this.inLine(slug, "any", async (ticket) => {
                await this.readQueueAhead(ticket);
                if (this.authorLeft(ticket)) throw accountChangedError();
                this.assertOnlineForFilteredWrite(slug, "deleteWhere", query);
                const deleted = await inner.deleteWhere(this.withCurrentIds(query), options);
                this.connectivity.markSuccess();
                this.scheduleRefresh(slug);
                return deleted;
            }),

            deleteMany: (ids: (string | number)[], options?: WriteOptions) => this.inLine(slug, Array.isArray(ids) ? ids : [], async (ticket) => {
                if (!Array.isArray(ids)) {
                    throw invalidBulkBody("deleteMany expects an array of ids.");
                }
                if (ids.length === 0) return;
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                await this.readQueueAhead(ticket);
                ids = ids.map((id) => this.currentId(slug, id));
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, ids)) {
                    try {
                        await inner.deleteMany(ids, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        for (const id of ids) this.removeLocalRow(slug, id, ticket, true);
                        this.notifyCollection(slug);
                        this.scheduleRefresh(slug);
                        return;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                    }
                }
                await this.enqueue({
                    collection: slug,
                    type: "deleteMany",
                    ids,
                    ...(sent || options?.idempotencyKey ? { sent: { idempotencyKey } } : {})
                }, ticket, sent);
                this.notifyCollection(slug);
            }),

            update: (
                id: string | number,
                data: Partial<M> | UpdateValues<Partial<M>>,
                options?: WriteOptions
            ) => this.inLine(slug, [id], async (ticket) => {
                // As in `create`: the key the edit is sent under is the key
                // its replay is sent under, so a replay of an edit that already
                // committed is answered from the server's record of it rather
                // than applied again over whatever was written since.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                let sendFailure: unknown;
                // Never overtake a write already queued for this row. The
                // reads already respect the queue; the writes did not, so an
                // edit made while the row's own create was still pending went
                // straight to a server that had never heard of the row and came
                // back 404 — the caller's edit failing on a row they could see.
                // Queuing keeps the order the app issued the writes in.
                await this.readQueueAhead(ticket);
                id = this.currentId(slug, id);
                data = this.withCurrentIds(data);
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, [id], data)) {
                    try {
                        const sentAt = this.tick();
                        const row = await inner.update(id, data, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        await this.ingestOwn(slug, [row], ticket, sentAt);
                        this.notifyCollection(slug);
                        return row;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                        sendFailure = error;
                    }
                }
                // A field operation is an expression over the *stored* value,
                // and the point of it is that the server evaluates it under the
                // row lock. Queuing it would be correct on arrival and wrong on
                // screen in the meantime: the optimistic row below can only
                // spread the marker object into the column, so a UI showing
                // `views` would render `{ $inc: 1 }` until the queue drained.
                if (hasFieldOperation(data as Record<string, unknown>)) {
                    throw fieldOperationNotQueued(slug, sent ? { idempotencyKey, cause: sendFailure } : undefined);
                }
                const [row] = await this.enqueue({
                    collection: slug,
                    type: "update",
                    id,
                    data: data as AnyRow,
                    ...(sent || options?.idempotencyKey ? { sent: { idempotencyKey } } : {}),
                    // Kept with `onConflict` or without: the caller asked for it.
                    ...(options?.ifMatch ? { ifMatch: options.ifMatch } : {})
                }, ticket, sent);
                this.notifyCollection(slug);
                return optimisticRow<M>(row ?? {}, id);
            }),

            delete: (id: string | number, options?: WriteOptions) => this.inLine(slug, [id], async (ticket) => {
                // Keyed from the first attempt, because a delete is the write
                // a lost answer hurts most: its replay finds the row gone and
                // answers 404, which the queue takes for a refusal — rolling
                // back, and reporting as failed, a delete that succeeded.
                const idempotencyKey = options?.idempotencyKey ?? createMutationId();
                let sent = false;
                // As in `update`: a delete must not overtake this row's own
                // queued create, or it 404s and the create then lands behind
                // it, leaving the row the caller just deleted.
                await this.readQueueAhead(ticket);
                id = this.currentId(slug, id);
                if (this.sendsWrites(ticket) && !this.isBehindQueue(slug, [id])) {
                    try {
                        await inner.delete(id, { ...options, idempotencyKey });
                        this.connectivity.markSuccess();
                        this.removeLocalRow(slug, id, ticket, true);
                        this.notifyCollection(slug);
                        this.scheduleRefresh(slug);
                        return;
                    } catch (error) {
                        if (!isNetworkError(error)) throw error;
                        this.connectivity.markFailure();
                        sent = true;
                    }
                }
                await this.enqueue({
                    collection: slug,
                    type: "delete",
                    id,
                    ...(sent || options?.idempotencyKey ? { sent: { idempotencyKey } } : {}),
                    ...(options?.ifMatch ? { ifMatch: options.ifMatch } : {})
                }, ticket, sent);
                this.notifyCollection(slug);
            }),

            count: async (params?: FindParams<M>): Promise<number> => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                params = this.withCurrentIds(params);
                if (this.connectivity.shouldAttempt()) {
                    try {
                        const n = await inner.count(params);
                        this.connectivity.markSuccess();
                        if (!this.isCurrent(ticket)) return n;
                        if (!ticket.unverified) {
                            void this.writeCache(this.countKey(slug, params), n, this.tick());
                            return Math.max(0, n + this.pendingDelta(slug, params));
                        }
                        // Counted for a visitor.
                        this.reachedUnconfirmed();
                    } catch (error) {
                        if (isNetworkError(error)) this.connectivity.markFailure();
                        else if (!this.refusedForNobody(error, ticket)) throw error;
                    }
                }
                const cached = await this.store.getCache(this.countKey(slug, params)).catch(() => undefined);
                if (typeof cached?.value === "number") {
                    return Math.max(0, cached.value + this.confirmedDelta(slug, params, cached.cachedAt) + this.pendingDelta(slug, params));
                }
                // Counting the cached rows would answer "how many rows does
                // this device hold" under the name of "how many rows are
                // there": 20 of 214 after a cold start, said with confidence.
                throw offlineError(`Offline: no cached count for "${slug}".`);
            },

            observe: (
                params: FindParams<M> | undefined,
                onResult: (result: LiveResult<M>) => void,
                onError?: (error: Error) => void,
                options?: ObserveOptions
            ) => this.observe<M>(slug, wrapped, inner, params, onResult, onError, options),

            observeById: (
                id: string | number,
                onResult: (row: M | undefined, meta: RowSnapshotMeta) => void,
                onError?: (error: Error) => void,
                options?: ObserveByIdOptions
            ) => this.observeById<M>(slug, wrapped, inner, id, onResult, onError, options),

            // The builder calls back into `wrapped.find(...)`, so fluent
            // queries go through the local database like direct calls.
            where(columnOrCondition: string | LogicalCondition, operator?: WhereFilterOp, value?: unknown) {
                const builder = new SDKQueryBuilder<M>(wrapped);
                if (typeof columnOrCondition === "object") return builder.where(columnOrCondition);
                return builder.where(
                    columnOrCondition as keyof M & string,
                    operator!,
                    value as WhereValueFor<WhereFilterOp, M[keyof M & string]>
                );
            },
            orderBy: (column, direction, nulls) => new SDKQueryBuilder<M>(wrapped).orderBy(column, direction, nulls),
            limit: (count) => new SDKQueryBuilder<M>(wrapped).limit(count),
            offset: (count) => new SDKQueryBuilder<M>(wrapped).offset(count),
            search: (searchString, options) => new SDKQueryBuilder<M>(wrapped).search(searchString, options),
            vectorSearch: (property, vector, options) => new SDKQueryBuilder<M>(wrapped).vectorSearch(property, vector, options),
            include: (...relations) => new SDKQueryBuilder<M>(wrapped).include(...relations),
            fields: (...columns) => new SDKQueryBuilder<M>(wrapped).fields(...columns),
            distinct: (enabled) => new SDKQueryBuilder<M>(wrapped).distinct(enabled),
            after: (cursor) => new SDKQueryBuilder<M>(wrapped).after(cursor),

            trash: this.wrapTrash<M>(slug, inner),

            // Straight through to the server. An aggregate is a reduction over
            // rows the cache does not necessarily hold, and answering one from
            // a subset is a number that looks exactly like the right number —
            // the same reason a vector search is not answered locally.
            aggregate: inner.aggregate,
            refresh: inner.refresh,

            // Carried over as-is when the inner client cannot listen, so the
            // wrapper does not turn "realtime is off on this client" into
            // "this method does not exist" — the two used to be the same thing.
            listen: inner.listen,
            listenById: inner.listenById,
            // The server's count, live. Not offline-aware: it is a number the
            // server keeps, and the queue's writes are not in it until they replay.
            listenCount: inner.listenCount
        };

        // Realtime stays a live server stream — everything it delivers feeds
        // the local database on its way past — but what the app is handed is
        // the local database's answer, as `observe` hands it. The raw frame
        // knows nothing of the queue: a frame landing before an offline edit
        // replayed showed the server's value over the user's own edit, while
        // `findById` beside it still returned the edit.
        //
        // The socket re-authenticates as whoever is signed in, so a frame is
        // the current user's — once it is known who that is. Before then a
        // frame is handed on as the server sent it, and kept nowhere.
        if (!isUnsupported(inner.listen)) {
            wrapped.listen = (asked, onUpdate, onError) => this.follow(asked, (params) => this.withCurrentIds(params), (params) => inner.listen(
                params,
                (response) => {
                    const ticket = this.ticket();
                    if (!ticket) {
                        onUpdate(response);
                        return;
                    }
                    if (ticket.unverified) {
                        // A frame for a socket with no credentials.
                        const answer = this.localFind<M>(slug, params);
                        onUpdate({ ...response, data: answer.data, meta: answer.meta });
                        return;
                    }
                    void this.takePage(slug, params, response, ticket).then((snapshot) => {
                        if (!this.isCurrent(ticket)) return;
                        const answer = this.answer<M>(slug, params, snapshot);
                        this.evictRows(slug);
                        this.notifyCollection(slug, false);
                        onUpdate({ ...response, data: answer.data, meta: answer.meta });
                    });
                },
                onError
            ));
        }
        if (!isUnsupported(inner.listenById)) {
            wrapped.listenById = (asked, onUpdate, onError, options) => this.follow(asked, (id) => this.currentId(slug, id), (id) => inner.listenById(
                id,
                (row) => {
                    const ticket = this.ticket();
                    if (!ticket) {
                        onUpdate(row);
                        return;
                    }
                    if (ticket.unverified) {
                        onUpdate(this.localRow<M>(slug, id));
                        return;
                    }
                    if (!row) {
                        // Deleted elsewhere. `observeById` always handled this;
                        // here the row stayed in the local database and was
                        // served offline. One with a queued write is kept: the
                        // write decides, when it replays.
                        if (!this.hasPending(slug, id)) this.removeLocalRow(slug, id, ticket, true);
                        this.notifyCollection(slug, false);
                        onUpdate(row);
                        return;
                    }
                    void this.ingest(slug, [row], ticket, { frame: this.readKey(slug, { id }) }).then((inDoubt) => {
                        if (!this.isCurrent(ticket)) return;
                        if (inDoubt) this.askAgain(slug);
                        this.notifyCollection(slug, false);
                        onUpdate(this.localRow<M>(slug, id) ?? row);
                    });
                },
                onError,
                options
            ));
        }

        return wrapped;
    }

    /**
     * `client.data.<slug>.trash` on an offline client: every call goes to the
     * server, and none is cached or queued.
     *
     * The local database holds live rows only — a trashed row read into it
     * would show up in every live query that matches it — so it cannot answer
     * a trash read, and a restore or a purge queued offline would act on a row
     * this device has never seen. Each of them rejects with `OFFLINE` instead.
     *
     * What the server answers does reach the local database: a restored row
     * is live again and joins it, and a purged row leaves it. A row with a
     * write still queued is synced first, so a purge never overtakes the
     * queued delete it follows; if the queue cannot drain, the call is refused.
     */
    private wrapTrash<M extends AnyRow>(slug: string, inner: TableClient<M>): TrashClient<M> {
        const online = async <T>(what: string, call: () => Promise<T>, ticket?: ScopeTicket): Promise<T> => {
            // Syncing the queue first can be what finds another account signed in.
            if (ticket && this.authorLeft(ticket)) throw accountChangedError();
            const message = `Offline: ${what} on the trash of "${slug}" needs the server; the trash is never cached on this device.`;
            if (!this.sendsWrites()) throw offlineError(message);
            try {
                const result = await call();
                this.connectivity.markSuccess();
                return result;
            } catch (error) {
                if (!isNetworkError(error)) throw error;
                this.connectivity.markFailure();
                throw new CorabaseApiError(message, { status: 0, code: "OFFLINE", cause: error });
            }
        };
        const settleQueued = async (what: string, ids: readonly (string | number)[]): Promise<void> => {
            if (!ids.some((id) => this.hasPending(slug, id))) return;
            await this.sync().catch(() => undefined);
            const stuck = ids.find((id) => this.hasPending(slug, id));
            if (stuck === undefined) return;
            throw new CorabaseClientError(
                `Cannot ${what} "${slug}" row ${String(stuck)} yet: a write to it is still queued, and the ` +
                "trash acts on the server's copy. Retry once `client.offline.sync()` has sent it.",
                { code: "TRASH_PENDING_WRITE", details: { id: stuck } }
            );
        };
        const restored = async (rows: M[], ticket: ScopeTicket): Promise<void> => {
            await this.ingest(slug, rows.filter((row) => row && typeof row === "object"), ticket, { write: this.tick(), created: true });
            this.notifyCollection(slug);
            this.scheduleRefresh(slug);
        };
        const purged = (ids: readonly (string | number)[], ticket: ScopeTicket): void => {
            for (const id of ids) this.removeLocalRow(slug, id, ticket, true);
            this.notifyCollection(slug);
            this.scheduleRefresh(slug);
        };
        return {
            find: (params?: FindParams<M>) => online("find()", () => inner.trash.find(params)),
            count: (params?: FindParams<M>) => online("count()", () => inner.trash.count(params)),
            restore: async (id: string | number, options?: RestoreOptions<M>) => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                id = this.currentId(slug, id);
                await settleQueued("restore", [id]);
                const row = await online("restore()", () => inner.trash.restore(id, options), ticket);
                await restored(row ? [row] : [], ticket);
                return row;
            },
            restoreMany: async (ids: (string | number)[], options?: RestoreOptions<M>) => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                if (!Array.isArray(ids)) throw invalidBulkBody("trash.restoreMany expects an array of ids.");
                ids = ids.map((id) => this.currentId(slug, id));
                await settleQueued("restore", ids);
                const rows = await online("restoreMany()", () => inner.trash.restoreMany(ids, options), ticket);
                await restored(rows, ticket);
                return rows;
            },
            purge: async (id: string | number, options?: WriteOptions) => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                id = this.currentId(slug, id);
                await settleQueued("purge", [id]);
                await online("purge()", () => inner.trash.purge(id, options), ticket);
                purged([id], ticket);
            },
            purgeMany: async (ids: (string | number)[], options?: WriteOptions) => {
                const ticket = this.ticket() ?? await this.nextTicket();
                await this.ensureCollection(slug);
                if (!Array.isArray(ids)) throw invalidBulkBody("trash.purgeMany expects an array of ids.");
                if (ids.length === 0) return;
                ids = ids.map((id) => this.currentId(slug, id));
                await settleQueued("purge", ids);
                await online("purgeMany()", () => inner.trash.purgeMany(ids, options), ticket);
                purged(ids, ticket);
            }
        };
    }

    // ─── Live queries ────────────────────────────────────────────────────────

    private observe<M extends AnyRow>(
        slug: string,
        wrapped: TableClient<M>,
        inner: TableClient<M>,
        params: FindParams<M> | undefined,
        onResult: (result: LiveResult<M>) => void,
        onError?: (error: Error) => void,
        options?: ObserveOptions
    ): () => void {
        let closed = false;
        const asked = params;
        let unlisten: (() => void) | undefined;
        const failed = onePerRefusal(onError);

        const observer: Observer = {
            slug,
            params,
            settled: false,
            refresh: () => wrapped.find(asked).catch(() => undefined),
            emit: () => {
                if (closed || !this.collections.get(slug)?.ready) return;
                const params = this.withCurrentIds(asked);
                const result = this.answer<M>(slug, params, this.snapshotFor(slug, params));
                // Every field the callback receives has to be in the
                // signature, or a change to one of them is deduplicated away —
                // a row settling from "saving" to saved is exactly that.
                const signature = `${result.fromCache ? "c" : "s"}${result.hasPendingWrites ? "p" : "-"}${result.partial ? "?" : ""}${observer.error ? "e" : ""}`
                    + this.signature(slug, result.data, result.meta.total);
                if (observer.settled && signature === observer.signature) return;
                observer.signature = signature;
                observer.settled = true;
                onResult(observer.error ? { ...result, error: observer.error } : result);
            }
        };
        this.observersFor(slug).add(observer);

        void (async () => {
            await this.ensureCollection(slug);
            if (closed) return;
            // Emit whatever is already local before touching the network. An
            // app that has run this query before renders instantly.
            if (this.hasLocalAnswer(this.collections.get(slug), slug, params)) observer.emit();
            const asOf = this.tick();
            try {
                await wrapped.find(params);
                observer.error = undefined;
            } catch (error) {
                if (closed) return;
                // Realtime may have answered the query while the read failed.
                const answered = this.isAnsweredSince(slug, this.readKey(slug, observer), asOf);
                observer.error = answered ? undefined : error as Error;
                // A read that found nothing locally has nothing to emit, so the
                // failure is all the app gets.
                if (!observer.settled) {
                    failed.read(error as Error);
                    return;
                }
            }
            if (!closed) observer.emit();
        })();

        if (options?.realtime !== false && !isUnsupported(inner.listen)) {
            unlisten = this.follow(asked, (params) => this.withCurrentIds(params), (params) => inner.listen(params, (response) => {
                failed.answered();
                // Whose rows these are is not known yet — or not confirmed,
                // and the socket has no credentials. The observer reads the
                // query itself once it is.
                const ticket = this.ticket();
                if (!ticket || ticket.unverified) return;
                void this.takePage(slug, params, response, ticket).then(() => this.notifyCollection(slug, false));
            }, failed.live));
        }

        return () => {
            closed = true;
            this.observersFor(slug).delete(observer);
            unlisten?.();
        };
    }

    private observeById<M extends AnyRow>(
        slug: string,
        wrapped: TableClient<M>,
        inner: TableClient<M>,
        id: string | number,
        onResult: (row: M | undefined, meta: RowSnapshotMeta) => void,
        onError?: (error: Error) => void,
        options?: ObserveByIdOptions
    ): () => void {
        // Both reads load the same relations, so every emission carries them.
        const read = byIdRead(options);
        let closed = false;
        let unlisten: (() => void) | undefined;
        const failed = onePerRefusal(onError);
        const asked = id;
        /** The server's row when it has no `id` to be kept under (see {@link hasId}). */
        let unkept: { row: M; ticket: ScopeTicket } | undefined;
        /** When realtime last said something of it ({@link clock}). */
        let heardAt = 0;
        const load = async (): Promise<void> => {
            const ticket = this.ticket() ?? await this.nextTicket();
            const asOf = this.tick();
            const row = await wrapped.findById(asked, read);
            if (heardAt > asOf) return;
            unkept = row !== undefined && !hasId(row) ? { row, ticket } : undefined;
        };
        const observer: Observer = {
            slug,
            id,
            settled: false,
            refresh: () => load().then(() => observer.emit(), () => undefined),
            emit: () => {
                if (closed || !this.collections.get(slug)?.ready) return;
                const id = this.currentId(slug, asked);
                const live = unkept && this.isCurrent(unkept.ticket) ? unkept.row : undefined;
                if (live) {
                    const signature = JSON.stringify(live);
                    if (observer.settled && signature === observer.signature) return;
                    observer.signature = signature;
                    observer.settled = true;
                    onResult(live, { fromCache: false, hasPendingWrites: false });
                    return;
                }
                const row = this.localRow<M>(slug, id);
                const entry = this.collections.get(slug)?.rows.get(String(id));
                const fromCache = !this.collections.get(slug)?.freshRows.has(String(id));
                const hasPendingWrites = this.hasPending(slug, id);
                const signature = `${fromCache ? "c" : "s"}${hasPendingWrites ? "p" : "-"}|`
                    + (row === undefined ? MISSING : `${String(id)}:${entry?.rev ?? 0}`);
                if (observer.settled && signature === observer.signature) return;
                observer.signature = signature;
                observer.settled = true;
                onResult(row, { fromCache, hasPendingWrites });
            }
        };
        this.observersFor(slug).add(observer);

        void (async () => {
            await this.ensureCollection(slug);
            if (closed) return;
            if (this.localRow<M>(slug, this.currentId(slug, asked)) !== undefined) observer.emit();
            try {
                await load();
            } catch (error) {
                if (closed) return;
                if (!observer.settled) {
                    failed.read(error as Error);
                    return;
                }
            }
            if (!closed) observer.emit();
        })();

        if (options?.realtime !== false && !isUnsupported(inner.listenById)) {
            unlisten = this.follow(asked, (id) => this.currentId(slug, id), (id) => inner.listenById(id, (row) => {
                failed.answered();
                // As in `observe`: before the scope is known, the observer's
                // own read is what fills it in.
                const ticket = this.ticket();
                if (!ticket || ticket.unverified) return;
                heardAt = this.tick();
                const key = this.readKey(slug, { id });
                if (!row || hasId(row)) this.noteFrame(slug, key, row ? [row] : [], outlineOf(row ? [row] : []), { about: String(id) });
                if (!row) {
                    unkept = undefined;
                    if (!this.hasPending(slug, id)) this.removeLocalRow(slug, id, ticket, true);
                    this.notifyCollection(slug, false);
                    return;
                }
                if (!hasId(row)) {
                    unkept = { row, ticket };
                    observer.emit();
                    return;
                }
                void this.ingest(slug, [row], ticket, { frame: key }).then((inDoubt) => {
                    this.notifyCollection(slug, false);
                    if (inDoubt) this.askAgain(slug);
                });
            }, failed.live, read));
        }

        return () => {
            closed = true;
            this.observersFor(slug).delete(observer);
            unlisten?.();
        };
    }

    private observersFor(slug: string): Set<Observer> {
        let set = this.observers.get(slug);
        if (!set) {
            set = new Set();
            this.observers.set(slug, set);
        }
        return set;
    }

    /** Cheap change detection: which rows, in what order, at which revision. */
    private signature(slug: string, rows: AnyRow[], total: number): string {
        const state = this.collections.get(slug);
        const parts = rows.map((row) => {
            const key = String(row.id);
            const entry = state?.rows.get(key);
            // A stored row is told apart by its revision; anything else — a
            // projection, as served or narrowed from a local row — by what it
            // holds, since nothing revises it.
            return entry?.row === row ? `${key}:${entry.rev}` : `${key}=${JSON.stringify(row)}`;
        });
        return `${total}|${parts.join(",")}`;
    }

    private notifyCollection(slug: string, broadcast = true): void {
        const set = this.observers.get(slug);
        if (set) for (const observer of [...set]) callSafely(() => observer.emit());
        if (broadcast) this.broadcast({ type: "rows", slugs: [slug] });
    }

    /** Connectivity came back (or the user changed): re-read everything live. */
    private revalidateAll(): void {
        for (const slug of this.observers.keys()) {
            this.notifyCollection(slug, false);
            this.collections.get(slug)?.owed.clear();
            this.scheduleRefresh(slug);
        }
    }

    // ─── Reading the local database ──────────────────────────────────────────

    private collectionState(slug: string): CollectionState {
        let state = this.collections.get(slug);
        if (!state) {
            state = emptyCollection(false);
            this.collections.set(slug, state);
        }
        return state;
    }

    private ensureCollection(slug: string): Promise<CollectionState> {
        // Whose rows to load is not known yet.
        if (this.scopeHold) return this.scopeKnown().then(() => this.ensureCollection(slug));
        const state = this.collectionState(slug);
        if (!state.loaded) {
            const scope = this.scope;
            state.loaded = (async () => {
                await this.ensureQueueLoaded();
                const [rows, snapshots, absent, confirmed, counts] = await Promise.all([
                    stubbornly(() => this.store.listCacheEntries(`${scope}|row|${slug}|`)).catch(() => []),
                    stubbornly(() => this.store.listCacheEntries(`${scope}|q|${slug}|`)).catch(() => []),
                    stubbornly(() => this.store.listCache(`${scope}|abs|${slug}|`)).catch(() => []),
                    this.readConfirmed(scope, slug).catch(() => new Map<string, ConfirmedWrite[]>()),
                    stubbornly(() => this.store.listCacheEntries(`${scope}|count|${slug}|`)).catch(() => []),
                    this.loadRenumberedRows(this.currentTicket())
                ]);
                // A scope switch mid-load must not graft the previous user's
                // rows onto the new one.
                if (this.scope !== scope || this.collections.get(slug) !== state) return;
                for (const [key, stored] of this.withQueuedWrites(slug, rows)) {
                    state.rows.set(key, { ...stored, rev: ++this.revCounter, created: this.isLocallyCreated(slug, key) });
                }
                for (const entry of oldestFirst(snapshots)) {
                    const key = entry.key.slice(`${scope}|q|${slug}|`.length);
                    if (entry.value) state.snapshots.set(key, this.placed(readSnapshot(entry.value)));
                }
                // The changes every answer has by now are done with. Only here,
                // where all that any tab has stored was just read.
                const oldest = Math.min(...[...state.snapshots.values()].map(({ asOf }) => asOf ?? 0), ...counts.map(({ cachedAt }) => cachedAt));
                const over: string[] = [];
                for (const [key, writes] of confirmed) {
                    if (writes[writes.length - 1].asOf <= oldest) over.push(key);
                    else if (!state.confirmed.has(key)) state.confirmed.set(key, writes);
                }
                if (over.length > 0) void this.deleteCache(over.map((key) => this.confirmedKey(slug, key)));
                for (const entry of absent) {
                    state.absent.add(entry.key.slice(`${scope}|abs|${slug}|`.length));
                }
            })().catch(() => undefined).finally(() => { state.ready = true; });
        }
        return state.loaded.then(() => state);
    }

    private snapshotFor(slug: string, params?: FindParams): QuerySnapshot | undefined {
        return this.collections.get(slug)?.snapshots.get(buildQueryString(params));
    }

    private hasLocalAnswer(state: CollectionState | undefined, slug: string, params?: FindParams): boolean {
        if (!state) return false;
        // Where a cursor points is the server's to say: the cached rows cannot
        // stand in for a page it never answered here.
        return state.snapshots.has(buildQueryString(params)) || (state.rows.size > 0 && params?.after === undefined);
    }

    /**
     * Answer a query from the local database.
     *
     * With a snapshot, the server's own page — its ids, order and total — is
     * the skeleton, and the local rows fill it in: rows deleted locally drop
     * out, rows edited locally show the edit, and rows *created* locally join
     * the first page if they match — whether the server has yet to hear of it
     * or has confirmed it since it gave that page. Without one, the query is
     * evaluated outright over every cached row, which is the best that can be
     * done for a query the server has never answered here.
     */
    private answer<M extends AnyRow>(
        slug: string,
        params: FindParams | undefined,
        snapshot: QuerySnapshot | undefined
    ): LiveResult<M> {
        const state = this.collections.get(slug);
        const exact = isExactlyEvaluable(params);
        const fromCache = !state?.fresh.has(buildQueryString(params));
        if (!state) {
            return {
                data: [],
                meta: { ...resolvePagination(params), total: 0, hasMore: false },
                fromCache: true,
                hasPendingWrites: false,
                partial: true
            };
        }

        if (!snapshot) {
            const local = runLocalQuery<M>([...state.rows.values()].map((e) => e.row) as M[], params);
            return {
                ...local,
                fromCache,
                hasPendingWrites: local.data.some((row) => this.hasPending(slug, row.id as string | number)),
                partial: true
            };
        }
        if (snapshot.rows) return this.projectedAnswer<M>(slug, params, snapshot, snapshot.rows, fromCache);

        const rows: M[] = [];
        const seen = new Set<string>();
        /** Rows the server counted that we know are no longer in the result. */
        let removed = 0;
        for (const id of snapshot.ids) {
            const key = String(id);
            const entry = state.rows.get(key);
            if (!entry) {
                // Gone for a reason (deleted here, or confirmed gone by the
                // server) versus merely evicted to stay under the cache cap:
                // only the former should move the total the server gave us.
                if (state.absent.has(key) || this.hasPending(slug, key)) removed++;
                continue;
            }
            // A local edit that moves a row out of its own filter should take
            // it off the list, exactly as a refetch would.
            if (exact && this.isNewerThan(slug, key, snapshot) && !matchesParams(entry.row, params)) {
                removed++;
                continue;
            }
            rows.push(entry.row as M);
            seen.add(key);
        }

        // Rows the server had not seen when it answered belong on the first
        // page of a matching query. Injecting them into *every* page would
        // show the same new row once per page.
        let added = 0;
        if (exact && isFirstPage(params, snapshot)) {
            for (const [key, entry] of state.rows) {
                if (seen.has(key) || !this.joinsPage(slug, key, params, snapshot)) continue;
                if (!matchesParams(entry.row, params)) continue;
                rows.push(entry.row as M);
                seen.add(key);
                added++;
            }
        }

        // Order is part of the query, not a detail of how the rows were
        // obtained. This used to sort only when a locally-created row had been
        // injected — every other read handed back cache order, which is
        // insertion order, and a caller that asked for `orderBy` got whatever
        // the store happened to hold. In the admin that is the table's
        // `sort` being silently ignored on every list backed by this overlay:
        // the query carries it, the server honours it, and the answer served
        // from here did not.
        //
        // …but only when the local sort would land where the server's did.
        // `snapshot.ids` already arrived in the server's order, so re-sorting a
        // text column with `Intl.Collator` *replaces* a correct order with a
        // possibly different one — under the C collation Postgres puts
        // `Banana` before `apple` and the collator does not. When the column
        // cannot be ordered locally the snapshot's order is the better answer,
        // and the result says so rather than presenting it as the sorted page
        // that was asked for.
        const orderIsLocal = isLocallySortable(rows, params?.orderBy);
        const sorted = Boolean(params?.orderBy && orderIsLocal);
        if (sorted && (added > 0 || !isInOrder(rows, params?.orderBy))) sortRows(rows, params?.orderBy);

        const elsewhere = this.movedElsewhere(slug, params, snapshot, seen);
        const page = fitToLimit(rows, snapshot.limit, added, sorted);
        const counted = this.countedInFrame(slug, snapshot, rows, sorted ? page : []);
        const total = Math.max(rows.length - counted, snapshot.total - removed + added - counted + elsewhere);
        return {
            data: page,
            meta: answerMeta(snapshot, total, page.length < rows.length - counted, elsewhere < 0 ? page.length : undefined),
            fromCache,
            hasPendingWrites: rows.some((row) => this.hasPending(slug, row.id as string | number)),
            // Not the page that was asked for if either the membership
            // decision or the order could not be reproduced here, or a row
            // that was never served here may belong on it by now.
            partial: !exact || !orderIsLocal || this.mayMissRow(slug, params, snapshot, page)
        };
    }

    /**
     * Answer a projected query (`fields`, `distinct`) from the server's own
     * answer to it.
     *
     * The server's rows are the answer. The local database contributes only
     * what it knows better: a row with unsynced writes shows them, narrowed to
     * the columns the server sent, or drops out if it was deleted here or
     * edited out of a filter this side can evaluate; and rows created here
     * join the first page when there is somewhere to put them. A distinct
     * query, or an order on a column the projection does not carry, leaves
     * them out, and the result says it is partial.
     */
    private projectedAnswer<M extends AnyRow>(
        slug: string,
        params: FindParams | undefined,
        snapshot: QuerySnapshot,
        served: AnyRow[],
        fromCache: boolean
    ): LiveResult<M> {
        const state = this.collectionState(slug);
        const exact = isExactlyEvaluable(params);
        const rows: AnyRow[] = [];
        const seen = new Set<string>();
        let removed = 0;
        for (const row of served) {
            const key = row.id === undefined || row.id === null ? undefined : String(row.id);
            if (key !== undefined) seen.add(key);
            if (key === undefined || !this.isNewerThan(slug, key, snapshot)) {
                rows.push(row);
                continue;
            }
            const local = state.rows.get(key)?.row;
            // Merely evicted: what the server served is the last word held.
            if (!local && !state.absent.has(key) && !this.hasPending(slug, key)) {
                rows.push(row);
                continue;
            }
            if (!local || (exact && !matchesParams(local, params))) {
                removed++;
                continue;
            }
            rows.push(pick(local, Object.keys(row)));
        }

        let added = 0;
        let unplaced = false;
        if (exact && isFirstPage(params, snapshot)) {
            const shape = served.length > 0 ? Object.keys(served[0]) : ["id", ...(params?.fields ?? [])];
            const placeable = !params?.distinct
                && (normalizeOrderBy(params?.orderBy) ?? []).every(([field]) => shape.includes(field));
            for (const [key, entry] of state.rows) {
                if (seen.has(key) || !this.joinsPage(slug, key, params, snapshot)) continue;
                if (!matchesParams(entry.row, params)) continue;
                if (!placeable) {
                    unplaced = true;
                    continue;
                }
                rows.push(pick(entry.row, shape));
                seen.add(key);
                added++;
            }
        }
        const orderIsLocal = added === 0 || isLocallySortable(rows, params?.orderBy);
        const sorted = Boolean(added > 0 && params?.orderBy && orderIsLocal);
        if (sorted) sortRows(rows, params!.orderBy!);
        const page = fitToLimit(rows, snapshot.limit, added, sorted);
        const elsewhere = this.movedElsewhere(slug, params, snapshot, seen);
        const counted = this.countedInFrame(slug, snapshot, rows, sorted ? page : []);
        const total = Math.max(rows.length - counted, snapshot.total - removed + added - counted + elsewhere);

        return {
            data: page as M[],
            meta: answerMeta(snapshot, total, page.length < rows.length - counted, elsewhere < 0 ? page.length : undefined),
            fromCache,
            hasPendingWrites: rows.some((row) => row.id !== undefined && row.id !== null
                && this.hasPending(slug, row.id as string | number)),
            partial: !exact || !orderIsLocal || unplaced || this.mayMissRow(slug, params, snapshot, page)
        };
    }

    /** Answer from this device a read that was made at `asOf`. */
    private localFind<M extends AnyRow>(slug: string, params?: FindParams, asOf = this.tick()): LiveResult<M> {
        const state = this.collections.get(slug);
        const snapshot = this.snapshotFor(slug, params);
        // However recent it looks, this answer did not come from the server;
        // unless the server has answered a later read meanwhile.
        const key = buildQueryString(params);
        if (!this.isAnsweredSince(slug, key, asOf)) state?.fresh.delete(key);
        if (!snapshot && !this.hasLocalAnswer(state, slug, params)) {
            throw offlineError(`Offline: no cached data for "${slug}".`);
        }
        const answer = this.answer<M>(slug, params, snapshot);
        return snapshot ? answer : { ...answer, partial: true };
    }

    /**
     * A temporary id of the type this table's ids actually have.
     *
     * There is no schema here to read it off — the generated `Database` types
     * are erased at compile time, and the whole point of this path is that the
     * server is unreachable. So it is read off the rows the local database
     * already holds: a table whose cached ids are numbers gets a negative
     * number, and everything else gets a UUID.
     *
     * A table with nothing cached falls back to a UUID, which is the same
     * guess as before — but that is a first write on a device that has never
     * read the table, which is also the case where nothing local can tell
     * the difference. Reading one row first is enough to fix it.
     */
    private mintOfflineId(slug: string): string | number {
        for (const entry of this.collections.get(slug)?.rows.values() ?? []) {
            const id = (entry.row as AnyRow).id;
            if (typeof id === "number") return generateOfflineNumericId();
            if (typeof id === "string") break;
        }
        return generateOfflineStringId();
    }

    /**
     * Keep the version a server row came with, or forget the one held when it
     * came with none: a row from a list carries no version, and may be newer
     * than the one held. Only with `onConflict`, the one reader of it.
     */
    private noteETag(state: CollectionState, key: string, row: AnyRow): void {
        if (!this.onConflict) return;
        const etag = etagOf(row);
        if (etag) (state.etags ??= new Map()).set(key, etag);
        else state.etags?.delete(key);
    }

    private etagFor(slug: string, id: string | number): string | undefined {
        return this.collections.get(slug)?.etags?.get(String(id));
    }

    private rawLocalRow(slug: string, id: string | number): AnyRow | undefined {
        const entry = this.collections.get(slug)?.rows.get(String(id));
        return entry ? { ...entry.row } : undefined;
    }

    private localRow<M extends AnyRow>(slug: string, id: string | number): M | undefined {
        return this.collections.get(slug)?.rows.get(String(id))?.row as M | undefined;
    }

    // ─── Writing the local database ──────────────────────────────────────────

    private setLocalRow(slug: string, id: string | number, row: AnyRow, ticket: ScopeTicket): void {
        if (!this.isCurrent(ticket)) return;
        const state = this.collectionState(slug);
        const key = String(id);
        const cachedAt = this.now();
        state.rows.set(key, { row: { ...row }, cachedAt, rev: ++this.revCounter, created: this.isLocallyCreated(slug, key) });
        state.freshRows.delete(key);
        this.forgetTombstone(slug, key);
        void this.writeCache(this.rowKey(slug, key), dehydrateRow(row), cachedAt);
        this.evictRows(slug);
    }

    /**
     * Drop a row and, when the server is the one saying it is gone, remember
     * that. "I looked it up and it does not exist" is real knowledge: without
     * it, opening a deleted row while offline would report a missing local
     * database instead of a missing row.
     */
    private removeLocalRow(
        slug: string,
        id: string | number,
        ticket: ScopeTicket,
        known = false,
        asOf = this.tick(true),
        before: AnyRow | null | undefined = this.collections.get(slug)?.rows.get(String(id))?.row
    ): void {
        if (!this.isCurrent(ticket)) return;
        // "The server says it is gone" is not something a request with no
        // credentials can say.
        if (known && ticket.unverified) return;
        const state = this.collectionState(slug);
        const key = String(id);
        state.rows.delete(key);
        state.etags?.delete(key);
        if (known) {
            state.absent.add(key);
            state.freshRows.add(key);
            this.noteRow(state, key, { asOf, time: this.now() });
            const { key: confirmedKey, entry } = this.noteConfirmed(slug, state, key, asOf, before);
            void this.writeCache(confirmedKey, entry.value);
            void this.writeCache(this.absentKey(slug, key), true);
            this.capTombstones(slug);
        } else {
            state.freshRows.delete(key);
        }
        // Held here or not: the tab that stored it may be another.
        void this.deleteCache([this.rowKey(slug, key)]);
    }

    /**
     * Take a read's word that a row is not there — unless a queued write is to
     * recreate it, or it has been heard of since the read was sent, which is
     * what the answer says.
     */
    private takeAbsence(slug: string, id: string | number, ticket: ScopeTicket, asOf: number): boolean {
        if (this.hasPending(slug, id)) return false;
        const state = this.collectionState(slug);
        const key = String(id);
        if (state.rows.has(key) && (state.news.get(key)?.asOf ?? 0) > asOf) return true;
        this.removeLocalRow(slug, id, ticket, true, asOf);
        return false;
    }

    /** Keep the server's answer about one row, or answer that something newer is known. */
    private async takeRow(slug: string, id: string | number, row: AnyRow | undefined, ticket: ScopeTicket, asOf: number): Promise<boolean> {
        const overtaken = row
            ? await this.ingest(slug, [row], ticket, { read: asOf })
            : this.takeAbsence(slug, id, ticket, asOf);
        if (!overtaken && this.isCurrent(ticket)) {
            this.confirmAgainstFrames(slug, new Map([[String(id), row]]), { key: this.readKey(slug, { id }), page: outlineOf(row ? [row] : []) });
        }
        return overtaken;
    }

    private noteRow(state: CollectionState, key: string, news: RowNews): void {
        const known = state.news.get(key);
        // Set anew, so the map stays in the order the news came and gives up
        // the oldest: only a read still on its way can be older than it.
        state.news.delete(key);
        state.news.set(key, {
            ...news,
            asOf: Math.max(known?.asOf ?? 0, news.asOf),
            written: news.written ?? known?.written
        });
        if (state.news.size <= Math.max(this.maxCachedRows, 1_000)) return;
        for (const oldest of state.news.keys()) {
            state.news.delete(oldest);
            break;
        }
    }

    /**
     * Whether something else may be newer than what `source` says of a row: it
     * was heard of since a read was sent, or a write was. A frame has no time
     * of its own. One that brings back a deleted row, undoes a write just made
     * here, or differs from what another subscription just said may have been
     * overtaken on its way.
     */
    private isInDoubt(state: CollectionState, key: string, source: RowSource): boolean {
        const known = state.news.get(key);
        if ("read" in source) return (known?.asOf ?? 0) > source.read;
        if ("write" in source) return (known?.asOf ?? 0) > source.write;
        if (!state.rows.has(key)) return true;
        const now = this.now();
        return (known?.written ?? 0) > now - FRAME_DELAY_MS
            || (known !== undefined && known.frame !== source.frame && known.time > now - FRAMES_APART_MS);
    }

    private forgetTombstone(slug: string, key: string): void {
        const state = this.collectionState(slug);
        if (!state.absent.delete(key)) return;
        void this.deleteCache([this.absentKey(slug, key)]);
    }

    /**
     * Merge server rows into the local database. A row with unsynced local
     * writes keeps them: the server's copy is the base the queued mutations
     * are re-applied to, not a replacement for what the user did.
     *
     * Rows that came back unchanged keep their identity and revision, so a
     * refetch that changed nothing does not re-render every live query that
     * touches them — or rewrite them all to disk.
     *
     * A `projection` (see {@link isProjection}) only refreshes the columns it
     * carries on rows already held, and never creates one. It is not a row:
     * stored as one, it replaced the full row every other query reads and
     * wrote the narrowed copy to disk, so a list lost its columns because a
     * dropdown elsewhere asked for titles.
     *
     * Where something newer may be known of a row that `source` contradicts
     * ({@link isInDoubt}), a read is not taken; a write is, being what the user
     * just did, and so is a frame, which mostly is the newer one. Answers
     * whether there was any such row: what is right is then the server's to say.
     */
    private async ingest(
        slug: string,
        rows: AnyRow[],
        ticket: ScopeTicket,
        source: RowSource,
        projection = false
    ): Promise<boolean> {
        if (rows.length === 0 || !this.isCurrent(ticket) || ticket.unverified) return false;
        const asOf = "read" in source ? source.read : this.tick("write" in source);
        let doubted = false;
        const state = await this.ensureCollection(slug);
        if (!this.isCurrent(ticket)) return false;
        const cachedAt = this.now();
        const writes: { key: string; entry: { value: unknown; cachedAt: number } }[] = [];
        const deletes: string[] = [];
        for (const raw of rows) {
            if (!raw || raw.id === undefined || raw.id === null) continue;
            const key = String(raw.id);
            const existing = state.rows.get(key);
            const base = projection && existing ? { ...existing.row, ...raw } : { ...raw };
            const merged = this.hasPending(slug, key)
                ? this.applyPendingToRow(slug, key, base)
                : base;
            if (merged !== undefined && this.isInDoubt(state, key, source)
                && (existing ? contradicts(existing.row, merged) : state.absent.has(key))) {
                doubted = true;
                if ("read" in source) continue;
            }
            this.noteETag(state, key, raw);
            if ("write" in source) {
                // Heard of since the write was sent, the row held may have it already.
                const before = this.isInDoubt(state, key, source) ? undefined : existing?.row;
                writes.push(this.noteConfirmed(slug, state, key, asOf, before ?? (source.created ? null : undefined)));
            }
            if (projection && !existing) continue;
            this.noteRow(state, key, {
                asOf,
                time: cachedAt,
                ...("frame" in source ? { frame: source.frame } : {}),
                ...("write" in source ? { written: cachedAt } : {})
            });
            if (merged === undefined) {
                // A queued delete says this row is gone; do not resurrect it.
                state.rows.delete(key);
                deletes.push(this.rowKey(slug, key));
                continue;
            }
            this.forgetTombstone(slug, key);
            // Only a whole row is the server's word on the row.
            if (!projection) state.freshRows.add(key);
            if (existing && JSON.stringify(existing.row) === JSON.stringify(merged)) {
                existing.cachedAt = cachedAt;
                continue;
            }
            state.rows.set(key, { row: merged, cachedAt, rev: ++this.revCounter });
            writes.push({ key: this.rowKey(slug, key), entry: { value: dehydrateRow(merged), cachedAt } });
        }
        if (writes.length > 0) void this.store.setCacheMany(writes).catch(() => undefined);
        if (deletes.length > 0) void this.deleteCache(deletes);
        // Not these: whoever asked for them has yet to be answered with them.
        this.evictRows(slug, new Set(rows.map((row) => String(row?.id))));
        return doubted;
    }

    /** Keep the rows a write sent at `sentAt` came to. */
    private async ingestOwn(slug: string, rows: AnyRow[], ticket: ScopeTicket, sentAt: number, created = false): Promise<void> {
        if (await this.ingest(slug, rows, ticket, { write: sentAt, created })) this.askAgain(slug);
    }

    /**
     * Keep the server's answer to a query, and return the one to show: this, or
     * the one held if that is newer. A frame has no `sentAt`.
     */
    private async takePage(
        slug: string,
        params: FindParams | undefined,
        result: FindResult<AnyRow>,
        ticket: ScopeTicket,
        sentAt?: number
    ): Promise<QuerySnapshot> {
        const key = buildQueryString(params);
        const asOf = sentAt ?? this.tick();
        const source = sentAt === undefined ? { frame: key } : { read: sentAt };
        // Rows only an older answer has may be the ones that have left since.
        const newest = !this.isAnsweredSince(slug, key, asOf);
        const rows = result.data ?? [];
        const doubted = newest && await this.ingest(slug, rows, ticket, source, isProjection(params));
        const snapshot = this.recordSnapshot(slug, params, result, ticket, asOf, sentAt === undefined);
        if (newest && this.isCurrent(ticket) && !ticket.unverified) {
            const page = outlineOf(rows, result.meta?.total);
            if (sentAt === undefined) this.noteFrame(slug, key, rows, page, { asOf, doubted });
            else this.confirmAgainstFrames(slug, rowsById(rows), { key, page: this.shownOf(slug, key, snapshot) });
        }
        // A frame's rows are on other screens as well by now.
        if (doubted || (sentAt === undefined && this.lacksWrite(slug, params, snapshot))) this.askAgain(slug, sentAt === undefined ? undefined : key);
        return snapshot;
    }

    /**
     * Whether a frame lacks a row written here that would be in it: it was
     * overtaken on its way, or somebody else has taken the row out again. A
     * full page says so of a row that its order puts before the last one it
     * has; any other may be on a later page.
     */
    private lacksWrite(slug: string, params: FindParams | undefined, snapshot: QuerySnapshot): boolean {
        const state = this.collections.get(slug);
        if (!state || !isExactlyEvaluable(params) || !isFirstPage(params, snapshot)) return false;
        const has = new Set(snapshot.ids.map(String));
        const full = snapshot.ids.length >= snapshot.limit;
        const last = full ? state.rows.get(String(snapshot.ids.at(-1)))?.row : undefined;
        /** By the order the list puts it in, ties too: what it shows is what the frame is to agree with. */
        const isBeforeLast = (row: AnyRow) => last !== undefined && params?.orderBy !== undefined
            && isLocallySortable([row, last], params.orderBy) && sortRows([last, row], params.orderBy)[0] === row;
        return [...state.confirmed.keys()].some((key) => {
            const row = state.rows.get(key)?.row;
            return row !== undefined && !has.has(key) && !this.hasPending(slug, key)
                && this.joinsPage(slug, key, params, snapshot) && matchesParams(row, params) && (!full || isBeforeLast(row));
        });
    }

    /**
     * What a list on screen comes to with `snapshot`, but for what is still
     * queued: with a row created elsewhere that realtime said is gone before
     * this tab heard of it, or that a read then on its way had counted already.
     */
    private shownOf(slug: string, key: string, snapshot: QuerySnapshot): PageOutline {
        const observer = this.hasPendingIn(slug) ? undefined : this.observerOf(slug, key);
        const { ids, rows, total } = snapshot;
        if (!observer || observer.id !== undefined) return outlineOf(rows ?? ids.map((id) => ({ id })), total);
        const { data, meta } = this.answer(slug, observer.params, snapshot);
        return outlineOf(data, meta.total);
    }

    private noteFrame(slug: string, key: string, rows: readonly AnyRow[], page: PageOutline, more: Pick<LiveFrame, "about" | "asOf" | "doubted">): void {
        const { frames } = this.collectionState(slug);
        const before = frames.get(key);
        if (before) this.cancelConfirm(before);
        frames.delete(key);
        if (!this.observerOf(slug, key)) return;
        frames.set(key, { ...more, rows: rowsById(rows), page, asked: new Set(), confirming: false });
    }

    private cancelConfirm(frame: LiveFrame): void {
        if (!frame.timer) return;
        clearTimeout(frame.timer);
        this.repeatTimers.delete(frame.timer);
        frame.timer = undefined;
    }

    /**
     * Have what is on screen read once more where a read differs from what
     * realtime last said of it, and realtime does not follow.
     *
     * It mostly does, within moments. But of a row created and deleted at once,
     * or a value changed and changed back, it says nothing: the query reads as
     * it did when the server last sent it. A read made in between had it, and
     * it stayed on screen.
     *
     * Once per difference, and never for what the second read says: where a
     * hook makes the two differ for good, no number of reads would settle it.
     * A row that is `undefined` is gone; `read` is the read they are all of, its
     * page as the list shows it ({@link shownOf}), `stored` where another tab
     * made it and `rows` is what is new here.
     */
    private confirmAgainstFrames(
        slug: string,
        rows: ReadonlyMap<string, AnyRow | undefined>,
        read?: { key: string; page: PageOutline; stored?: true }
    ): void {
        const frames = this.collections.get(slug)?.frames;
        if (!frames || (read && frames.get(read.key)?.confirming)) return;
        for (const [key, frame] of frames) {
            const differs: unknown[] = [...rows].filter(([id, row]) => {
                const live = frame.rows.get(id);
                if (!live) return row !== undefined && frame.about === id;
                return row === undefined || contradicts(live, row);
            });
            if (read?.key === key) {
                const { ids, total } = read.page;
                if (ids !== frame.page.ids) differs.push(ids);
                if (total !== undefined && frame.page.total !== undefined && total !== frame.page.total) differs.push(total);
                if (differs.length === 0 && !read.stored) {
                    // Whatever it was, it has passed.
                    this.cancelConfirm(frame);
                    frame.asked.clear();
                    // The same answer, so what it shows of a write holds for both.
                    frame.asOf = this.collections.get(slug)?.answersAsOf.get(key);
                    frame.doubted = false;
                }
            }
            if (differs.length === 0) continue;
            const difference = JSON.stringify(differs);
            if (frame.asked.has(difference)) continue;
            frame.asked.add(difference);
            this.confirmLater(slug, key, frame);
        }
    }

    private confirmLater(slug: string, key: string, frame: LiveFrame): void {
        const { frames } = this.collectionState(slug);
        if (frame.timer || this.disposed) return;
        const timer = setTimeout(() => {
            this.repeatTimers.delete(timer);
            frame.timer = undefined;
            if (this.collections.get(slug)?.frames.get(key) !== frame) return;
            const observer = this.observerOf(slug, key);
            if (!observer) {
                frames.delete(key);
                return;
            }
            // Back online, everything on screen is read again.
            if (!this.connectivity.shouldAttempt()) return;
            frame.confirming = true;
            void observer.refresh().then(() => { frame.confirming = false; });
        }, CONFIRM_AFTER_MS);
        unref(timer);
        frame.timer = timer;
        this.repeatTimers.add(timer);
    }

    /** Whether a read that failed like this may well succeed later. */
    private isPassing(error: unknown): boolean {
        return isRetryableError(error) || verdictOn(error, this.scope === SIGNED_OUT_SCOPE) === "unavailable";
    }

    /** A read of what is on screen failed, or was not worth sending: it is made with the next retry. */
    private oweRead(slug: string, key: string, asOf: number, error?: unknown): void {
        const state = this.collectionState(slug);
        // One that was overtaken is being repeated as it is.
        if (!this.autoSync || state.overtaken.has(key) || !this.observerOf(slug, key)) return;
        state.owed.set(key, asOf);
        if (error !== undefined && !isNetworkError(error) && !this.connectivity.retryScheduled()) this.connectivity.deferRetry(retryAfterMs(error));
        this.ensureReplay();
    }

    /**
     * The reads on screen that wait for the server to be well: those that
     * failed, or every one while it cannot be reached, since they are all made
     * again when it can.
     */
    private readsOwed(): { slug: string; key: string; observer: Observer }[] {
        if (this.scopeHold || this.unverified) return [];
        const offline = !this.connectivity.isOnline();
        const reads = new Map<string, { slug: string; key: string; observer: Observer }>();
        for (const [slug, observers] of this.observers) {
            const owed = this.collections.get(slug)?.owed;
            if (!offline && !owed?.size) continue;
            for (const observer of observers) {
                const key = this.readKey(slug, observer);
                if (offline || owed?.has(key)) reads.set(`${slug}|${key}`, { slug, key, observer });
            }
        }
        return [...reads.values()];
    }

    /** The wait is over: what is queued is sent, and what is owed to the screen is read. */
    private async retryDue(): Promise<void> {
        const { failures } = this.connectivity;
        if (this.scopeHold || this.unverified || this.canSend()) await this.sync().catch(() => undefined);
        if (this.disposed) return;
        if (this.connectivity.isOnline()) await Promise.all(this.readsOwed().map(({ observer }) => observer.refresh()));
        else if (this.connectivity.failures === failures) {
            // One is enough to find out whether it is worth asking for the rest.
            for (const { slug, key, observer } of this.readsOwed()) {
                // For this read alone: with none to make, a queued write's wait stands.
                this.connectivity.allowAttempt();
                if (!this.connectivity.shouldAttempt()) break;
                await observer.refresh();
                if (this.connectivity.failures !== failures) break;
                // Refused is answered too.
                const state = this.collections.get(slug);
                if (this.observerOf(slug, key) && !state?.owed.has(key) && !state?.overtaken.has(key)) this.connectivity.markSuccess();
                if (this.connectivity.isOnline()) break;
            }
        }
        if (this.readsOwed().length > 0 && !this.connectivity.retryScheduled()) this.connectivity.deferRetry();
    }

    private observerOf(slug: string, key: string): Observer | undefined {
        return [...this.observers.get(slug) ?? []].find((observer) => this.readKey(slug, observer) === key);
    }

    private isAnsweredSince(slug: string, key: string, asOf: number): boolean {
        return (this.collections.get(slug)?.answersAsOf.get(key) ?? 0) > asOf;
    }

    /**
     * Fold the queued mutations for one row over a base, newest last.
     * `afterMutationId` skips everything up to and including that mutation,
     * which is how a just-replayed write avoids being applied on top of the
     * server's response to it.
     */
    private applyPendingToRow(
        slug: string,
        idKey: string,
        base: AnyRow | undefined,
        afterMutationId?: string
    ): AnyRow | undefined {
        let row = base;
        let skipping = afterMutationId !== undefined;
        for (const op of this.queue) {
            if (skipping) {
                if (op.mutationId === afterMutationId) skipping = false;
                continue;
            }
            row = this.afterWrite(op, slug, idKey, row);
        }
        return row;
    }

    /**
     * A table's stored rows with every queued write on top. The queue is what
     * was promised, and the stored rows can lack a write in it: the page
     * closed, or the storage was full, after the write was queued and before
     * its row was stored; or two tabs edited one row, and the last to store it
     * left out the other's edit.
     */
    private withQueuedWrites(slug: string, stored: readonly OfflineCacheRecord[]): Map<string, Omit<RowEntry, "rev">> {
        const rows = new Map<string, Omit<RowEntry, "rev">>();
        for (const { value, cachedAt } of stored) {
            const row = value as AnyRow | undefined;
            if (row && row.id !== undefined && row.id !== null) rows.set(String(row.id), { row: hydrateRow(row), cachedAt });
        }
        const put = (key: string, row: AnyRow | undefined, op: PendingMutation) => {
            const id = this.currentId(slug, key);
            // Created by a replay that was cut short: still queued, and there
            // already under the id the server gave it.
            if (String(id) !== key) {
                rows.delete(key);
                if (row && !rows.has(String(id))) rows.set(String(id), { row: { ...row, id }, cachedAt: op.queuedAt });
            } else if (row) rows.set(key, { row, cachedAt: rows.get(key)?.cachedAt ?? op.queuedAt });
            else rows.delete(key);
        };
        for (const queued of this.queue) {
            if (queued.collection !== slug) continue;
            const op = this.withServerIds(queued);
            if (op.type === "createMany") {
                for (const row of (op.data as AnyRow[] | undefined) ?? []) put(String(row.id), { ...row }, op);
                continue;
            }
            for (const key of this.idsOf(op)) {
                const before = rows.get(key)?.row ?? op.rollback?.rows?.[key] ?? undefined;
                put(key, this.afterWrite(op, slug, key, before), op);
            }
        }
        return rows;
    }

    /** A row, or its absence, as one queued write leaves it. */
    private afterWrite(op: PendingMutation, slug: string, idKey: string, row: AnyRow | undefined): AnyRow | undefined {
        if (op.collection !== slug) return row;
        if (op.type === "createMany") {
            const match = (op.data as AnyRow[] | undefined)?.find((r) => String(r.id) === idKey);
            return match ? { ...match } : row;
        }
        // The bulk verbs name their rows in a list rather than in `id`,
        // and were skipped here — so a server row arriving before the
        // replay (a realtime frame, a refetch) put back what an offline
        // bulk edit had changed, and a row deleted in bulk.
        if (op.type === "updateMany") {
            return (op.updates ?? [])
                .filter((u) => String(u.id) === idKey)
                .reduce<AnyRow | undefined>((held, u) => ({ ...(held ?? {}), ...u.data, id: u.id }), row);
        }
        if (op.type === "deleteMany") return op.ids?.some((id) => String(id) === idKey) ? undefined : row;
        if (op.id === undefined || String(op.id) !== idKey) return row;
        if (op.type === "create") return { ...(op.data as AnyRow) };
        if (op.type === "update") return { ...(row ?? {}), ...(op.data as AnyRow), id: op.id };
        return undefined;
    }

    private recordSnapshot(
        slug: string,
        params: FindParams | undefined,
        result: FindResult<AnyRow>,
        ticket: ScopeTicket,
        asOf: number,
        frame = false
    ): QuerySnapshot {
        const window = resolvePagination(params);
        const meta = result.meta ?? { total: result.data?.length ?? 0, ...window, hasMore: false };
        const key = buildQueryString(params);
        const held = this.collections.get(slug)?.snapshots.get(key);
        const snapshot: QuerySnapshot = {
            // A frame has no time of its own, and may be from before a write
            // just made, unless an answer held already has that.
            asOf: frame ? Math.max(held?.asOf ?? 0, asOf - FRAME_DELAY_MS) : asOf,
            ...(frame ? { frame } : {}),
            ids: (result.data ?? []).map((row) => row.id as string | number).filter((id) => id !== undefined),
            total: meta.total ?? result.data?.length ?? 0,
            limit: meta.limit ?? window.limit,
            offset: meta.offset ?? window.offset,
            hasMore: meta.hasMore ?? false,
            ...(result.meta ? { meta: result.meta } : {}),
            ...(isProjection(params) || (result.data ?? []).some((row) => !hasId(row)) ? { rows: (result.data ?? []).map((row) => ({ ...row })) } : {})
        };
        if (!this.isCurrent(ticket) || ticket.unverified) return snapshot;
        const state = this.collectionState(slug);
        if (held && this.isAnsweredSince(slug, key, asOf)) return held;
        // Set anew: the first in the map is the first to be evicted.
        state.snapshots.delete(key);
        state.snapshots.set(key, snapshot);
        state.answersAsOf.set(key, asOf);
        state.fresh.add(key);
        state.overtaken.delete(key);
        if ((state.owed.get(key) ?? asOf) <= asOf) state.owed.delete(key);
        for (const observer of this.observers.get(slug) ?? []) {
            if (observer.error && this.readKey(slug, observer) === key) observer.error = undefined;
        }
        void this.writeCache(
            `${this.scope}|q|${slug}|${key}`,
            snapshot.rows ? { ...snapshot, rows: snapshot.rows.map((row) => dehydrateRow(row)) } : snapshot
        );
        this.evictSnapshots(slug);
        return snapshot;
    }

    /**
     * A write changed which rows belong in a list, and only the server can say
     * how — a row it generated is in no cached page, and the totals moved.
     * Re-run every live query on the table; queries nobody is watching
     * are corrected by their next `find`.
     *
     * Coalesced per microtask so a burst of writes costs one round trip, and
     * skipped entirely while offline, where the local database is already the
     * best answer available.
     */
    private scheduleRefresh(slug: string): void {
        if (this.refreshPending.has(slug)) return;
        const observers = this.observers.get(slug);
        if (!observers || observers.size === 0) return;
        this.refreshPending.add(slug);
        void Promise.resolve().then(() => {
            this.refreshPending.delete(slug);
            if (this.disposed || !this.connectivity.shouldAttempt()) return;
            for (const observer of [...(this.observers.get(slug) ?? [])]) void observer.refresh();
        });
    }

    /** What an observer reads: a row, or a query by its key. */
    private readKey(slug: string, { id, params }: Pick<Observer, "id" | "params">): string {
        return id === undefined ? buildQueryString(this.withCurrentIds(params)) : `id:${String(this.currentId(slug, id))}`;
    }

    /**
     * Have what is on screen read again because something newer overtook an
     * answer: of the read `key` names, or of any on the table. Repeated until an
     * answer comes that nothing overtook, or the old one would stay; at growing
     * intervals, since on a table that never rests that may be a while.
     */
    private askAgain(slug: string, key?: string): void {
        const { overtaken } = this.collectionState(slug);
        for (const observer of this.observers.get(slug) ?? []) {
            const read = this.readKey(slug, observer);
            if (key === undefined || read === key) overtaken.add(read);
        }
        this.repeatReads(slug);
    }

    private repeatReads(slug: string): void {
        const state = this.collections.get(slug);
        if (!state || state.repeating || this.disposed) return;
        if (state.overtaken.size === 0) return;
        if (this.now() - state.repeatedAt > MAX_REPEAT_WAIT_MS) state.repeats = 0;
        state.repeating = true;
        const wait = Math.max(
            state.repeats === 0 ? 0 : Math.min(MAX_REPEAT_WAIT_MS, 500 * 2 ** state.repeats),
            this.connectivity.msUntilRetry()
        );
        const timer = setTimeout(() => {
            this.repeatTimers.delete(timer);
            if (this.collections.get(slug) !== state) return;
            const reads = new Map<string, Observer>();
            for (const observer of this.observers.get(slug) ?? []) reads.set(this.readKey(slug, observer), observer);
            // Nobody is looking any more: the next read is a fresh one.
            for (const key of state.overtaken) if (!reads.has(key)) state.overtaken.delete(key);
            state.repeats++;
            state.repeatedAt = this.now();
            const now = this.connectivity.shouldAttempt() ? [...state.overtaken] : [];
            void Promise.all(now.map((key) => reads.get(key)?.refresh())).then(() => {
                state.repeating = false;
                this.repeatReads(slug);
            });
        }, wait);
        unref(timer);
        this.repeatTimers.add(timer);
    }

    /** What is on screen: the queries, and the rows they and the single-row reads show. */
    private onScreen(slug: string): { queries: Set<string>; rows: Set<string> } {
        const queries = new Set<string>();
        const rows = new Set<string>();
        for (const observer of this.observers.get(slug) ?? []) {
            if (observer.id !== undefined) {
                rows.add(String(this.currentId(slug, observer.id)));
                continue;
            }
            const key = this.readKey(slug, observer);
            queries.add(key);
            for (const id of this.collections.get(slug)?.snapshots.get(key)?.ids ?? []) rows.add(String(id));
        }
        return { queries, rows };
    }

    /**
     * Never what is on screen: taken from under a list, its rows left it one by
     * one while another part of the app read the table to its end.
     */
    private evictRows(slug: string, keep?: ReadonlySet<string>): void {
        const state = this.collections.get(slug);
        if (!state || state.rows.size <= this.maxCachedRows) return;
        const shown = this.onScreen(slug).rows;
        const evictable = [...state.rows.entries()]
            .filter(([key]) => !shown.has(key) && !keep?.has(key) && !this.hasPending(slug, key))
            .sort((a, b) => a[1].cachedAt - b[1].cachedAt);
        const excess = state.rows.size - this.maxCachedRows;
        const doomed = evictable.slice(0, excess);
        for (const [key] of doomed) {
            state.rows.delete(key);
            state.etags?.delete(key);
        }
        if (doomed.length > 0) void this.deleteCache(doomed.map(([key]) => this.rowKey(slug, key)));
    }

    /**
     * Tombstones are tiny but unbounded — every row the app ever asked for and
     * did not find leaves one. Capped against the row budget, oldest first,
     * whenever one is added: the cap used to sit behind the row cache's own
     * early return, so it only applied once the rows were over theirs, and
     * looking up missing ids grew the set without limit.
     */
    private capTombstones(slug: string): void {
        const state = this.collections.get(slug);
        if (!state || state.absent.size <= this.maxCachedRows) return;
        const stale = [...state.absent].slice(0, state.absent.size - this.maxCachedRows);
        for (const key of stale) state.absent.delete(key);
        void this.deleteCache(stale.map((key) => this.absentKey(slug, key)));
    }

    private evictSnapshots(slug: string): void {
        const state = this.collections.get(slug);
        if (!state || state.snapshots.size <= this.maxCachedQueries) return;
        // In the order they were last answered; see `recordSnapshot`.
        const excess = state.snapshots.size - this.maxCachedQueries;
        const shown = this.onScreen(slug).queries;
        const doomed = [...state.snapshots.keys()].filter((key) => !shown.has(key)).slice(0, excess);
        if (doomed.length === 0) return;
        for (const key of doomed) {
            state.snapshots.delete(key);
            state.answersAsOf.delete(key);
            state.fresh.delete(key);
        }
        void this.deleteCache(doomed.map((key) => `${this.scope}|q|${slug}|${key}`));
    }

    // ─── Queue ───────────────────────────────────────────────────────────────

    private ensureQueueLoaded(): Promise<void> {
        if (this.scopeHold) return this.scopeKnown().then(() => this.ensureQueueLoaded());
        if (!this.queueLoad) {
            const scope = this.scope;
            const load = this.queueLoad = stubbornly(() => this.readQueue(`${scope}|`)).then((queue) => {
                // A scope switch during the load must not graft the old
                // user's queue onto the new one.
                if (this.scope !== scope) return;
                this.queue = this.notSent(queue);
                this.queueReady = true;
                this.queueWait = SENT_RETRY_MS;
                this.patchStatus({ pending: this.queue.length });
                this.notifyQueue();
                // Left by an earlier visit: nothing was set in this one to send it.
                void this.resume();
            }).catch(() => {
                // The next to ask reads it again: what is in it is still to be sent.
                if (this.queueLoad !== load) return;
                this.queueLoad = undefined;
                this.loadQueueLater();
            });
        }
        return this.queueLoad;
    }

    /** Nobody may ask again in this visit, and until the queue is read nothing in it is sent. */
    private loadQueueLater(): void {
        if (this.disposed || this.queueTimer !== undefined) return;
        this.queueTimer = setTimeout(() => {
            this.queueTimer = undefined;
            void this.ensureQueueLoaded();
        }, this.queueWait);
        unref(this.queueTimer);
        this.queueWait = Math.min(this.queueWait * 2, MAX_SENT_RETRY_MS);
    }

    /**
     * Run `step` once every step asked for before it is done.
     *
     * The queue is read, decided on and written across awaits, so two steps
     * at once each acted on what the other was changing: a replay re-reading
     * the queue put back an entry as it was before an edit merged into it, and
     * sent that. In turns there is one state to act on. No step waits for the
     * network, or takes a turn of its own.
     */
    private inTurn<T>(step: () => Promise<T>): Promise<T> {
        const result = this.queueTurn.then(step);
        // The next turn must survive a failed one, or every later write dies
        // on the same stale rejection.
        this.queueTurn = result.catch(() => undefined);
        return result;
    }

    /**
     * Change the queue of the user `ticket` is for: `decide` is given its
     * entries in replay order (only those in `ids`, when given, leaving out what
     * is no longer there, or was sent), and all that is `stored`, and answers
     * what to write and remove. In a store
     * other tabs write to as well, reading, deciding and writing are one step
     * for them too.
     *
     * With `added`, `decide` only adds to the queue: the entries this tab has in
     * memory are not read again, except the last. Reading a queue of thousands
     * for each write made each slower than the one before.
     *
     * Only ever within {@link inTurn}. `decide` must leave the entries it is
     * given as they are, and put changed copies: they may be the ones in memory.
     */
    private async changeQueue<T>(
        ticket: ScopeTicket,
        ids: readonly string[] | undefined,
        decide: (entries: PendingMutation[], stored: PendingMutation[]) => QueueStep<T>,
        added = false
    ): Promise<T> {
        const prefix = `${ticket.scope}|`;
        let entries: PendingMutation[] = [];
        let step: QueueStep<T> | undefined;
        const take = (stored: PendingMutation[]): QueueStep<T> => {
            const read = stored.map((op) => this.withMark(op));
            entries = this.notSent(read);
            return step = decide(entries, read);
        };
        if (this.shared) {
            const inMemory = added && this.isCurrent(ticket)
                ? new Map(this.queue.map((op) => [prefix + op.mutationId, op]))
                : undefined;
            const change = (stored: PendingMutation[]) => {
                const read = stored.map((op) => inMemory?.get(prefix + op.mutationId) === op ? op : hydrateMutation(op));
                const { put = [], remove, refused = [] } = take(read.sort(byMutationId));
                return {
                    put: [
                        ...put.map((op) => ({ key: prefix + op.mutationId, mutation: dehydrateMutation(op) })),
                        ...refused.map((op) => ({ key: refusedPrefix(ticket.scope) + op.mutationId, mutation: dehydrateMutation(op) }))
                    ],
                    remove: remove?.map((id) => prefix + id),
                    result: undefined
                };
            };
            await this.changeSharedQueue(prefix, ids?.map((id) => prefix + id), change, inMemory && ((key) => inMemory.get(key)));
        } else {
            // Nobody else writes to it, so what is in memory is what is stored.
            const all = this.isCurrent(ticket) ? this.queue : await this.readQueue(prefix);
            const { put, remove, refused } = take(ids ? all.filter((op) => ids.includes(op.mutationId)) : [...all]);
            for (const op of put ?? []) await this.persistMutation(prefix + op.mutationId, op);
            for (const op of refused ?? []) await this.persistMutation(refusedPrefix(ticket.scope) + op.mutationId, op);
            for (const id of remove ?? []) await this.store.dequeue(prefix + id);
        }
        if (this.isCurrent(ticket)) this.mirror(entries, step!, ids);
        return step!.result;
    }

    /**
     * {@link changeQueue} for a replay, which goes on when the store fails: a
     * queue that never drains is worse than one this tab alone keeps right.
     */
    private changeQueueAnyway<T>(
        ticket: ScopeTicket,
        ids: readonly string[] | undefined,
        decide: (entries: PendingMutation[]) => QueueStep<T>,
        onFailure?: () => void
    ): Promise<T> {
        return this.inTurn(() => this.changeQueue(ticket, ids, decide).catch(() => {
            onFailure?.();
            const all = this.isCurrent(ticket) ? this.queue : [];
            const entries = all.filter((op) => !ids || ids.includes(op.mutationId));
            const step = decide(entries);
            if (this.isCurrent(ticket)) this.mirror(entries, step, ids);
            for (const op of entries) if (step.remove?.includes(op.mutationId)) this.sent.set(op.mutationId, { op, ticket });
            if (step.remove?.length) this.dropSentLater();
            return step.result;
        }));
    }

    /** A queued write, marked `sent` if it was and the store does not say so. */
    private withMark(op: PendingMutation): PendingMutation {
        const sent = op.sent ? undefined : this.unmarked.get(op.mutationId);
        return sent ? { ...op, sent } : op;
    }

    private notSent(queue: PendingMutation[]): PendingMutation[] {
        return this.sent.size === 0 ? queue : queue.filter((op) => !this.sent.has(op.mutationId));
    }

    /** Bring the queue in memory up to what one step read (`entries`) and did. */
    private mirror(entries: PendingMutation[], { put = [], remove = [] }: QueueStep<unknown>, ids?: readonly string[]): void {
        const written = new Map([...entries, ...put].map((op) => [op.mutationId, op]));
        const gone = new Set([...remove, ...(ids ?? []).filter((id) => !written.has(id))]);
        const next: PendingMutation[] = [];
        for (const op of ids ? this.queue : entries) {
            if (!gone.has(op.mutationId)) next.push(written.get(op.mutationId) ?? op);
            written.delete(op.mutationId);
        }
        const added = [...written.values()].filter((op) => !gone.has(op.mutationId));
        const last = next[next.length - 1];
        next.push(...added);
        if (last && added.some((op) => byMutationId(last, op) > 0)) next.sort(byMutationId);
        this.queue = next;
    }

    /**
     * {@link SharedQueue.changeQueue}, or for a store of the app's own, which
     * has no such step, the same under a lock the other tabs take too.
     */
    private async changeSharedQueue(
        prefix: string,
        keys: readonly string[] | undefined,
        change: (stored: PendingMutation[]) => QueueChange<undefined>,
        known?: (key: string) => PendingMutation | undefined
    ): Promise<void> {
        const store = this.store;
        // Not a class an app made out of the memory store: what that one does
        // with a write is in the methods it overrides.
        if (store instanceof IndexedDBOfflineStore
            || (store instanceof MemoryOfflineStore && store.constructor === MemoryOfflineStore)) {
            await store.changeQueue(prefix, keys, change, known);
            return;
        }
        const run = async () => {
            const stored = await store.listQueue(prefix);
            const { put, remove } = change(keys ? stored.filter((op) => keys.includes(prefix + op.mutationId)) : stored);
            for (const { key, mutation } of put ?? []) await store.enqueue(key, mutation);
            for (const key of remove ?? []) await store.dequeue(key);
        };
        await this.withWebLock(`corabase-offline-queue:${prefix}`, run, run);
    }

    /**
     * Put a write in the queue and in the local database.
     *
     * Everything about it that depends on what is there already — the rows
     * it starts from, whether it joins the write before it — is decided in its
     * turn, on the queue as it is then. Read when the write was called, it was
     * out of date for two edits made at once, and the second put back the
     * row without the first.
     *
     * Answers with the rows as the write leaves them, in the order it names them.
     * One that `wentOut`, with no answer, and that the store does not take, may
     * have been applied all the same: told only that the disk is full, an app
     * that tried it again had the row twice.
     */
    private enqueue(
        mutation: Omit<PendingMutation, "mutationId" | "queuedAt" | "rollback">,
        ticket: ScopeTicket,
        wentOut: boolean
    ): Promise<(AnyRow | undefined)[]> {
        return this.inTurn(async () => {
            if (this.isCurrent(ticket)) await this.ensureQueueLoaded();
            // Made by a user who has since signed out. It is still their
            // write, so it is kept under their scope — it replays when they
            // are back — but it must not join the queue that now replays
            // under someone else's credentials, nor start from their rows.
            const theirs = this.isCurrent(ticket);
            const targets = this.targetsOf(mutation);
            const rows = await this.changeQueue(ticket, undefined, (entries) => {
                const before = new Map(targets.map((id) => [String(id), theirs ? this.rowUnder(entries, mutation.collection, id) : undefined]));
                const after = new Map([...before].map(([key, row]) => [key, this.afterWrite({ ...mutation, mutationId: "", queuedAt: 0 }, mutation.collection, key, row)]));
                const step = this.joinQueue(entries, mutation, () => ({
                    ...mutation,
                    ...(theirs ? this.versionOf(entries, mutation) : {}),
                    mutationId: createMutationIdAfter(entries[entries.length - 1]?.mutationId),
                    queuedAt: Date.now(),
                    schemaVersion: QUEUE_SCHEMA_VERSION,
                    ...(theirs
                        ? { rollback: { rows: Object.fromEntries([...before].map(([key, row]) => [key, row ?? null])) } }
                        : {})
                }));
                return { ...step, result: targets.map((id) => after.get(String(id))) };
            }, !this.mayCancel(mutation)).catch((cause: unknown) => {
                if (!wentOut || !mutation.sent) throw cause;
                throw outcomeUnknown(`a write to "${mutation.collection}"`, { idempotencyKey: mutation.sent.idempotencyKey, cause });
            });
            if (!this.isCurrent(ticket)) {
                // Signed in again since, or their data was cleared: the queue
                // in memory is theirs, and was read before this joined it.
                if (ticket.scope === this.scope) void this.reloadQueue().then(() => this.ensureReplay());
                return rows;
            }
            targets.forEach((id, i) => {
                const row = rows[i];
                if (row) this.setLocalRow(mutation.collection, id, row, ticket);
                else this.removeLocalRow(mutation.collection, id, ticket);
            });
            this.afterQueueChange();
            this.requestPersistence();
            this.ensureReplay();
            return rows;
        });
    }

    /**
     * How a write joins the queue: into the edit before it, cancelling out what
     * is there, or as the entry `create` makes of it.
     */
    private joinQueue(
        entries: PendingMutation[],
        mutation: Omit<PendingMutation, "mutationId" | "queuedAt" | "rollback">,
        create: () => PendingMutation
    ): { put?: PendingMutation[]; remove?: string[] } {
        // Tail coalescing: repeated edits to the most recently written row
        // (typing in a form) collapse into the queued op instead of
        // growing the queue. Only the queue *tail* may absorb an update —
        // merging into an earlier op would move this write across ops
        // queued after it, silently reordering what the app did.
        const tail = entries[entries.length - 1];
        if (mutation.type === "update"
            && tail
            && !this.inFlight.has(tail.mutationId)
            // Not into a write already sent, by this tab or another: if that
            // one committed, its replay is answered from the server's record
            // of the first request, which an edit merged in here predates —
            // so the edit stays a write of its own.
            && tail.sent === undefined
            // Nor into an entry a newer version wrote: this one cannot
            // vouch for what it would be merging into.
            && (tail.schemaVersion ?? 1) <= QUEUE_SCHEMA_VERSION
            // Nor into one edit of a merged write that was refused and split:
            // those stand or fall one at a time.
            && !isPieceMutationId(tail.mutationId)
            && tail.collection === mutation.collection
            && (tail.type === "create" || tail.type === "update")
            && tail.id === mutation.id
            // Nor an edit that names the row it is made to into the row's
            // create: the number the server gives it is not known until that
            // has been sent.
            && !(tail.type === "create" && tail.generatedId === true && tail.id !== undefined
                && replaceMintedId({ ...(mutation.data as AnyRow), id: undefined }, tail.id, "").changed)
            // Nor an edit with a precondition of its own the tail does
            // not share: merged, it would be sent with the tail's.
            && (mutation.ifMatch === undefined || mutation.ifMatch === tail.ifMatch)) {
            const data = mutation.data as AnyRow;
            return {
                put: [{
                    ...tail,
                    // An update also remembers the edits it is made of, so a
                    // refusal of one of them is not a refusal of all (see
                    // `splitCoalesced`).
                    ...(tail.type === "update"
                        ? { parts: [...(tail.parts ?? [{ ...(tail.data as AnyRow) }]), { ...data }] }
                        : {}),
                    // The id must survive the merge: a queued create carries
                    // the client-generated id inside its data. The rollback
                    // stays the tail's — the state before the *first* of the
                    // merged writes, which is what undoing them all restores.
                    data: { ...(tail.data as AnyRow), ...data, id: tail.id }
                }]
            };
        }

        // Cancel-out: deleting a row whose create is still queued — and
        // whose id the SDK generated, so the server cannot already have a
        // row under it — means the server never saw the row. Remove every
        // queued op for it and queue nothing. Creates with caller-supplied
        // ids do NOT cancel (the id may name an existing server row, which
        // the delete must still remove), and neither do rows queued inside
        // a createMany (the bulk op replays first, then the delete).
        //
        // A create already sent, or on the wire now, disqualifies the shortcut:
        // the server has been told about the row, so "it never saw it" is false
        // and the delete has to replay after it.
        if (mutation.type === "delete" && mutation.id !== undefined) {
            const { collection, id } = mutation;
            const own = entries.filter((m) =>
                m.collection === collection && m.id === id && (m.type === "create" || m.type === "update"));
            const cancels = own.some((m) => m.type === "create" && m.generatedId === true)
                && own.every((m) => m.sent === undefined && !this.inFlight.has(m.mutationId))
                // Another write names the row, in a batch with other rows or as
                // a reference, and would be refused over a row never created.
                && !entries.some((m) => !own.includes(m)
                    && (this.touches(m, collection, String(id)) || mentionsMintedId(m, id)));
            if (cancels) return { remove: own.map((m) => m.mutationId) };
        }

        return { put: [create()] };
    }

    /**
     * May this delete cancel out a create that is queued ({@link joinQueue})?
     * Whether that one has been sent is then for the store to say.
     */
    private mayCancel({ type, collection, id }: Pick<PendingMutation, "type" | "collection" | "id">): boolean {
        return type === "delete"
            && this.queue.some((op) => op.type === "create" && op.collection === collection && op.id === id && op.generatedId === true);
    }

    /**
     * A row as it stands under `entries`: the local one, with the writes other
     * tabs have queued that this tab has not heard of yet.
     */
    private rowUnder(entries: PendingMutation[], slug: string, id: string | number): AnyRow | undefined {
        const known = new Set(this.queue.map((op) => op.mutationId));
        return entries
            .filter((op) => !known.has(op.mutationId))
            .reduce((row, op) => this.afterWrite(op, slug, String(id), row), this.rawLocalRow(slug, id));
    }

    /**
     * The version of the row an edit was made against, for `onConflict`. On top
     * of another queued write it is that write's row, which has no version
     * until it replays — so none.
     */
    private versionOf(
        entries: PendingMutation[],
        { type, collection, id, ifMatch }: Pick<PendingMutation, "type" | "collection" | "id" | "ifMatch">
    ): { ifMatch?: string } {
        if (!this.onConflict || type !== "update" || id === undefined || ifMatch) return {};
        if (entries.some((op) => this.touches(op, collection, String(id)))) return {};
        const version = this.etagFor(collection, id);
        return version ? { ifMatch: version } : {};
    }

    /**
     * Ask the browser to keep the offline database, once, when there is first
     * something in it worth keeping. Without it IndexedDB is best-effort
     * storage, evicted under pressure (and by Safari after seven days without
     * a visit) with the unsent writes in it.
     */
    private requestPersistence(): void {
        if (this.persistenceRequested || !(this.store instanceof IndexedDBOfflineStore)) return;
        this.persistenceRequested = true;
        const storage = (globalThis as { navigator?: { storage?: { persist?: () => Promise<boolean> } } }).navigator?.storage;
        if (typeof storage?.persist !== "function") return;
        storage.persist().then((persisted) => this.patchStatus({ persisted }), () => undefined);
    }

    /** The queue's row ids for one table — see {@link pendingIndex}. */
    private pendingIds(slug: string): PendingIds | undefined {
        if (!this.pendingIndex) {
            const index = new Map<string, PendingIds>();
            const note = (entry: PendingIds, key: string, op: PendingMutation) => {
                entry.writes.add(key);
                if (!entry.first.has(key)) entry.first.set(key, op);
            };
            for (const op of this.queue) {
                let entry = index.get(op.collection);
                if (!entry) index.set(op.collection, entry = { writes: new Set(), creates: new Set(), first: new Map() });
                if (op.type === "createMany") {
                    for (const row of (op.data as AnyRow[] | undefined) ?? []) {
                        note(entry, String(row.id), op);
                        entry.creates.add(String(row.id));
                    }
                } else if (op.type === "updateMany") {
                    for (const update of op.updates ?? []) note(entry, String(update.id), op);
                } else if (op.type === "deleteMany") {
                    for (const id of op.ids ?? []) note(entry, String(id), op);
                } else if (op.id !== undefined) {
                    note(entry, String(op.id), op);
                    if (op.type === "create") entry.creates.add(String(op.id));
                }
            }
            this.pendingIndex = index;
        }
        return this.pendingIndex.get(slug);
    }

    /**
     * Did the queued writes to this row bring it into the query's filter? The
     * row as it was before the first of them is that write's rollback; one
     * that did not match then is in no server page of the query, so only
     * this side can put it on screen.
     */
    private movedIntoFilter(slug: string, idKey: string, params: FindParams | undefined): boolean {
        const before = this.pendingIds(slug)?.first.get(idKey)?.rollback?.rows?.[idKey];
        return before !== undefined && before !== null && !matchesParams(before, params);
    }

    /**
     * The first change to a row that the server confirmed since `asOf`, which an
     * answer from then does not have.
     */
    private changeSince(slug: string, idKey: string, asOf = 0): ConfirmedWrite | undefined {
        return this.collections.get(slug)?.confirmed.get(idKey)?.find((write) => write.asOf > asOf);
    }

    /** Whether the row held is newer than what `snapshot` says of it. */
    private isNewerThan(slug: string, idKey: string, { asOf }: QuerySnapshot): boolean {
        return this.hasPending(slug, idKey) || this.changeSince(slug, idKey, asOf) !== undefined;
    }

    /** Whether a row that is not in `snapshot`, and matches its query, was brought into it since. */
    private joinsPage(slug: string, idKey: string, params: FindParams | undefined, { asOf, ids, limit, hasMore }: QuerySnapshot): boolean {
        const change = this.changeSince(slug, idKey, asOf);
        const pending = this.hasPending(slug, idKey);
        if (!change && !pending) return false;
        // The answer was all there were. It may have had a write whose own
        // answer came later, or never, so the row before that does not tell.
        if (!hasMore && ids.length < limit) return true;
        // One that matched already is on a page after this one.
        if (change?.before !== undefined) return change.before === null || !matchesParams(change.before, params);
        return pending && (this.isLocallyCreated(slug, idKey) || this.movedIntoFilter(slug, idKey, params));
    }

    /**
     * Whether a row that `snapshot` does not have may be on its page by now: a
     * row was written since that came onto the page, left it, or crossed it.
     * Only another answer tells then. A frame is one for the rows it has as
     * they are now, for it has no time to go by ({@link FRAME_DELAY_MS}).
     */
    private mayMissRow(slug: string, params: FindParams | undefined, snapshot: QuerySnapshot, page: readonly AnyRow[]): boolean {
        const first = isFirstPage(params, snapshot);
        if (first && !snapshot.hasMore) return false;
        const state = this.collectionState(slug);
        const pending = this.pendingIds(slug);
        const orderBy = params?.orderBy;
        const query = buildQueryString(params);
        const last = state.frames.get(query);
        const frame = last?.asOf !== undefined && last.asOf === state.answersAsOf.get(query) ? last : undefined;
        if (frame?.doubted) return true;
        const now = (key: string): AnyRow | undefined => state.rows.get(key)?.row;
        /** The row as the snapshot saw it: `null` for none, `undefined` where that is not known. */
        const then = (key: string): AnyRow | null | undefined => {
            // Of a projection's row, what it is ordered by may not be there.
            const [row, live] = [now(key), snapshot.rows ? undefined : frame?.rows.get(key)];
            if (!this.isNewerThan(slug, key, snapshot) || (row && live && !contradicts(row, live))) return row;
            const change = this.changeSince(slug, key, snapshot.asOf);
            return change ? change.before : pending?.first.get(key)?.rollback?.rows?.[key];
        };
        /** Behind it for certain: rows that tie are the server's to order, and so are texts. */
        const isAfter = (row: AnyRow, other: AnyRow) => isLocallySortable([row, other], orderBy) && !isInOrder([row, other], orderBy);
        const inQuery = (row: AnyRow | null | undefined) => (row && matchesParams(row, params) ? row : undefined);
        const moved = [...new Set([...state.confirmed.keys(), ...pending?.writes ?? []])].filter((key) => {
            if (!this.isNewerThan(slug, key, snapshot)) return false;
            const before = then(key);
            if (before === undefined) return true;
            const [was, is] = [inQuery(before), inQuery(now(key))];
            if (!was || !is) return was !== is;
            return (normalizeOrderBy(orderBy) ?? []).some(([field]) => !looseEquals(was[field], is[field]));
        });
        if (first && page.length < snapshot.limit) return true;
        if (moved.length === 0) return false;
        const served = snapshot.ids.map(String);
        const [start, end] = [then(served[0]), then(served[served.length - 1])];
        if (!orderBy || !start || !end) return true;
        if (first) {
            // What was never served comes after the last row that was, so the
            // page is whole up to there, but for rows known from a later one.
            const shown = new Set(page.map((row) => String(row.id)));
            const bottom = now(String(page[page.length - 1].id));
            if (!bottom || (moved.includes(String(bottom.id)) && !isAfter(end, bottom))) return true;
            return moved.some((key) => {
                const row = shown.has(key) ? undefined : inQuery(now(key));
                return row !== undefined && !isAfter(row, bottom);
            });
        }
        const sideOf = (row: AnyRow | undefined) => {
            if (!row || isAfter(row, end)) return "after";
            if (isAfter(start, row)) return "before";
            return isAfter(row, start) && isAfter(end, row) ? "on" : undefined;
        };
        return moved.some((key) => {
            const before = then(key);
            const side = sideOf(inQuery(now(key)));
            return before === undefined || side === undefined || side !== (served.includes(key) ? "on" : sideOf(inQuery(before)));
        });
    }

    /** Keep a change the server confirmed, for the answers from before it. Answers what is to be stored of it. */
    private noteConfirmed(
        slug: string,
        state: CollectionState,
        idKey: string,
        asOf: number,
        before: AnyRow | null | undefined
    ): { key: string; entry: { value: unknown; cachedAt: number } } {
        const writes = [...state.confirmed.get(idKey) ?? [], { asOf, ...(before === undefined ? {} : { before }) }];
        // Told apart no further back, the two oldest count as one.
        if (writes.length > MAX_CONFIRMED_PER_ROW) writes.splice(0, 2, { ...writes[0], asOf: writes[1].asOf });
        // Set anew, so the map stays in the order they came and gives up the oldest.
        state.confirmed.delete(idKey);
        state.confirmed.set(idKey, writes);
        if (state.confirmed.size > this.maxCachedRows) {
            const stale = [...state.confirmed.keys()].slice(0, state.confirmed.size - this.maxCachedRows);
            for (const key of stale) state.confirmed.delete(key);
            void this.deleteCache(stale.map((key) => this.confirmedKey(slug, key)));
        }
        const value = writes.map(({ before, ...write }) => before === undefined ? write : { ...write, before: before && dehydrateRow(before) });
        return { key: this.confirmedKey(slug, idKey), entry: { value, cachedAt: this.now() } };
    }

    private async readConfirmed(scope: string, slug: string): Promise<Map<string, ConfirmedWrite[]>> {
        const prefix = `${scope}|w|${slug}|`;
        const stored = await stubbornly(() => this.store.listCacheEntries(prefix));
        return new Map(stored.map(({ key, value }) => [key.slice(prefix.length), (value as ConfirmedWrite[]).map((write) => (
            this.placed(write.before ? { ...write, before: hydrateRow<AnyRow>(write.before) } : write)
        ))]));
    }

    /** What another visit or tab has put in time, with the {@link clock} moved past it. */
    private placed<T extends { asOf?: number }>(known: T): T {
        this.clock = Math.max(this.clock, known.asOf ?? 0);
        return known;
    }

    private hasPending(slug: string, id: string | number): boolean {
        return this.pendingIds(slug)?.writes.has(String(id)) ?? false;
    }

    /** Does this table have any write the server has not seen? */
    private hasPendingIn(slug: string): boolean {
        return (this.pendingIds(slug)?.writes.size ?? 0) > 0;
    }

    /** Is this row one the server has never been told about? */
    private isLocallyCreated(slug: string, idKey: string): boolean {
        return this.pendingIds(slug)?.creates.has(idKey) ?? false;
    }

    /**
     * How far rows that went from `before` to `after` move a count of the
     * query. Not at all where the server alone can say which of them match.
     */
    private movedBy(params: FindParams | undefined, changes: RowChange[]): number {
        const rows = changes.flat().filter((row): row is AnyRow => Boolean(row));
        if (!isExactlyEvaluable(params, rows)) return 0;
        const counts = (row: AnyRow | null | undefined) => (row && matchesParams(row, params) ? 1 : 0);
        return changes.reduce((delta, [before, after]) => delta + counts(after) - counts(before), 0);
    }

    /**
     * How far rows written since `snapshot` that are not on its page move its
     * total. `onPage` are those that are, which the page itself accounts for.
     */
    private movedElsewhere(slug: string, params: FindParams | undefined, snapshot: QuerySnapshot, onPage: ReadonlySet<string>): number {
        // The first page was all there were; and a distinct read counts values, not rows.
        if ((isFirstPage(params, snapshot) && !snapshot.hasMore) || params?.distinct) return 0;
        const state = this.collectionState(slug);
        const pending = this.pendingIds(slug);
        // A frame may have been counted after a write confirmed at about the
        // same time: only what is still queued is known to be missing from it.
        const isRead = snapshot.asOf !== undefined && !snapshot.frame;
        const served = new Set(snapshot.ids.map(String));
        const changes: RowChange[] = [];
        for (const key of new Set([...isRead ? state.confirmed.keys() : [], ...pending?.writes ?? []])) {
            if (onPage.has(key) || served.has(key)) continue;
            const change = isRead ? this.changeSince(slug, key, snapshot.asOf) : undefined;
            if (!change && !this.hasPending(slug, key)) continue;
            const before = change ? change.before
                : pending?.first.get(key)?.rollback?.rows?.[key] ?? (this.isLocallyCreated(slug, key) ? null : undefined);
            const after = state.rows.get(key)?.row ?? (state.absent.has(key) || this.hasPending(slug, key) ? null : undefined);
            // Not known to have been counted, or merely evicted: it moves
            // nothing rather than a guess.
            if (before !== undefined && after !== undefined) changes.push([before, after]);
        }
        return this.movedBy(params, changes);
    }

    /**
     * How many of the `rows` added to a frame its total has already. A frame
     * may be from after a write confirmed at about the same time, and does not
     * say so when the row is on a later page: only one that its order puts on
     * the `placed` page, and that is not there, is known to be missing from it.
     * One that is full may be so by chance, and be all there are.
     */
    private countedInFrame(slug: string, { frame, limit, ids }: QuerySnapshot, rows: readonly AnyRow[], placed: readonly AnyRow[]): number {
        if (!frame || ids.length < limit) return 0;
        const served = new Set(ids.map(String));
        const here = new Set(placed);
        return rows.filter((row) => !served.has(String(row.id)) && !here.has(row) && !this.hasPending(slug, String(row.id))).length;
    }

    /** How many rows the queue adds to (or removes from) a server-side count. */
    private pendingDelta(slug: string, params?: FindParams): number {
        // Each write moves the count by whether its row matched before it
        // and after it. "Before" is the row the write's rollback keeps; a row
        // that was not cached when it was written is unknown, and moves
        // nothing rather than a guess.
        const changes: RowChange[] = [];
        for (const op of this.queue) {
            if (op.collection !== slug) continue;
            const before = (id: string | number | undefined) => id === undefined ? undefined : op.rollback?.rows?.[String(id)];
            const edited = (id: string | number | undefined, data: unknown) => {
                const was = before(id);
                if (was) changes.push([was, { ...was, ...(data as AnyRow) }]);
            };
            if (op.type === "create" || op.type === "createMany") {
                const rows = op.type === "create" ? [op.data as AnyRow] : (op.data as AnyRow[] | undefined) ?? [];
                // A create over a row this device already held (a
                // caller-supplied id) replaces it rather than adding one.
                for (const row of rows) changes.push([before(row?.id as string | number | undefined), row]);
            } else if (op.type === "update") edited(op.id, op.data);
            else if (op.type === "updateMany") for (const update of op.updates ?? []) edited(update.id, update.data);
            else if (op.type === "delete") changes.push([before(op.id), undefined]);
            else if (op.type === "deleteMany") for (const id of op.ids ?? []) changes.push([before(id), undefined]);
        }
        return this.movedBy(params, changes);
    }

    /** How many rows the writes confirmed since `asOf` add to (or remove from) a count taken then. */
    private confirmedDelta(slug: string, params: FindParams | undefined, asOf: number): number {
        const state = this.collections.get(slug);
        if (!state) return 0;
        const changes: RowChange[] = [];
        for (const key of state.confirmed.keys()) {
            const before = this.changeSince(slug, key, asOf)?.before;
            if (before === undefined) continue;
            // As the server has it: what is queued on top is {@link pendingDelta}'s.
            const queued = this.pendingIds(slug)?.first.get(key)?.rollback?.rows?.[key];
            const now = queued !== undefined ? queued : state.rows.get(key)?.row ?? (state.absent.has(key) ? null : undefined);
            if (now !== undefined) changes.push([before, now]);
        }
        return this.movedBy(params, changes);
    }

    // ─── Replay ──────────────────────────────────────────────────────────────

    sync(): Promise<{ flushed: number; remaining: number }> {
        if (this.flushPromise) {
            // One still running for a user who has since signed out says
            // nothing about the queue of the one signed in now, and the same
            // user signed in anew has theirs still to be read.
            if (this.flushEpoch === undefined || this.flushEpoch === this.scopeEpoch) return this.flushPromise;
            const next = () => this.sync();
            return this.flushPromise.then(next, next);
        }
        this.connectivity.retryStarted();
        // The lock is per user, so it is taken once the user is known.
        const run = () => {
            const { scope } = this;
            this.flushEpoch = this.scopeEpoch;
            // Another user by the time the lock is ours has a lock of their
            // own, which another tab may hold; their sign-in asked for a
            // replay, and it runs next.
            return this.withLock(async () => this.scope === scope ? this.flush() : { flushed: 0, remaining: 0 });
        };
        this.flushPromise = (this.scopeHold || this.unverified ? this.userKnown().then(run) : run())
            .catch((error: unknown) => {
                // Not the server's answer: the replay itself failed, and would
                // again at once.
                if (!this.connectivity.retryScheduled()) this.connectivity.deferRetry();
                throw error;
            })
            .finally(() => {
                this.flushPromise = undefined;
                this.flushEpoch = undefined;
                this.ensureReplay();
            });
        return this.flushPromise;
    }

    /**
     * While anything is queued that may be sent, a user is unconfirmed, or a
     * read on screen waits for the server to be well, that is under way or a
     * retry is scheduled. This is the one place that holds it, so it is called
     * wherever either half can have changed: a read failed, a write joined the
     * queue, a replay ended (whatever it did, and whatever joined meanwhile),
     * the queue was read from the store, the connection was found back. A
     * replay that is asked for takes the place of the retry that was waiting,
     * and may end without having sent anything, so "offline" does not mean that
     * a retry is on its way.
     */
    private ensureReplay(): void {
        if (!this.autoSync || this.disposed || this.flushPromise) return;
        if (this.scopeHold || this.connectivity.retryScheduled()) return;
        if (!(this.unverified ? this.askWhoIsSignedIn : this.canSend())) {
            if (this.readsOwed().length > 0) this.connectivity.ensureRetry();
            return;
        }
        if (this.connectivity.shouldAttempt()) void this.sync().catch(() => undefined);
        else this.connectivity.ensureRetry();
    }

    private canSend(): boolean {
        const next = this.nextToSend();
        // One from a newer version of the SDK waits for that, which no replay here can be.
        return next !== undefined && (this.queue[next.index].schemaVersion ?? 1) <= QUEUE_SCHEMA_VERSION;
    }

    /**
     * The server answered a request that did not go through here: a sign-in, a
     * refreshed session. After {@link setScope}, or what is read again and sent
     * at this news would be the previous user's.
     */
    serverAnswered(): void {
        this.connectivity.markSuccess();
    }

    /**
     * The tables whose queued writes were answered that it takes somebody
     * signed in, or {@link EVERY_TABLE} when the account's own token is what was
     * refused. They are not sent again until something can have changed that: a
     * sign-in, `sync()` called by the app, a page loaded again.
     */
    private readonly signInNeeded = new Set<string>();

    /**
     * Queued writes refused when they were sent ahead of ones that wait, over
     * something those may be about to change. Not judged until they are gone.
     */
    private readonly outOfOrder = new Map<string, readonly string[]>();

    private nothingWaits(): void {
        this.signInNeeded.clear();
        this.outOfOrder.clear();
    }

    /** Somebody signed in, or the app set another token: what waited for that can go. */
    credentialsChanged(): void {
        if (this.signInNeeded.size === 0) return;
        this.signInNeeded.clear();
        void this.sync().catch(() => undefined);
    }

    /**
     * The first queued write that can be sent, and the ones ahead of it that
     * wait. `failed` are those that failed in this drain, and `failing` the
     * tables where nothing says yet whether the write or the server is to blame.
     */
    private nextToSend(failed?: ReadonlySet<string>, failing?: ReadonlySet<string>): { index: number; waiting: WaitingWrites } | undefined {
        if (this.signInNeeded.has(EVERY_TABLE)) return undefined;
        const waiting = new WaitingWrites();
        const queued = this.outOfOrder.size > 0 ? new Set(this.queue.map((op) => op.mutationId)) : undefined;
        for (let index = 0; index < this.queue.length; index++) {
            const op = this.queue[index];
            const targets = this.idsOf(op);
            if (!failed?.has(op.mutationId)
                && !failing?.has(op.collection)
                && !this.signInNeeded.has(op.collection)
                && !this.outOfOrder.get(op.mutationId)?.some((id) => queued?.has(id))
                && !waiting.hold(op, targets)) return { index, waiting };
            waiting.add(op, targets);
        }
        return undefined;
    }

    /** Finish what a tab now closed left: writes to send, or refusals to report. */
    private async resume(): Promise<void> {
        this.ensureReplay();
        if (!this.autoSync || this.queue.length > 0 || this.scopeHold) return;
        const left = await this.unreported(this.scope);
        if (left.length > 0 && !this.disposed) void this.sync().catch(() => undefined);
    }

    private async flush(): Promise<{ flushed: number; remaining: number }> {
        const ticket = this.ticket() ?? await this.nextTicket();
        await this.ensureQueueLoaded();
        // Another tab may have queued or drained work since we last looked.
        await this.reloadQueue();
        await this.reportRefused(ticket);
        if (this.queue.length === 0) return { flushed: 0, remaining: 0 };
        // A user taken without a session: nobody's credentials are theirs to
        // replay under yet. See `keepLastUser`.
        if (this.unverified) return { flushed: 0, remaining: this.queue.length };
        // No `shouldAttempt` guard: every caller of `sync` — the app, the
        // retry timer, an `online` event, a sign-in — is asking for a real
        // attempt, and its outcome is what reopens the connection.

        await this.loadRenumberedRows(ticket);
        this.patchStatus({ syncing: true });
        const touched = new Set<string>();
        const queuedAtStart = this.queue.map((op) => op.mutationId);
        let flushed = 0;
        // Creates a folded replay was refused or deferred for: from then on,
        // in this drain, they go one at a time — see `replayBatchSize`.
        const unbatched = new Set<string>();
        // Writes the server failed over in this drain, and those of them that
        // may not be to blame: it may be failing over everything. Another write
        // going through tells, or a read when none does. A read says less, so
        // after one a second failure ends the drain.
        const failed = new Set<string>();
        const doubted = new Map<PendingMutation, Error>();
        let readTold = false;
        let noTurns = 0;
        const serverAnswered = async (): Promise<void> => {
            const failures = [...doubted];
            doubted.clear();
            for (const [op, error] of failures) await this.countFailure(op, error, ticket);
        };
        try {
            // Stops at a change of user: the queue in memory is theirs now.
            while (!this.disposed && this.isCurrent(ticket)) {
                const failing = new Set([...doubted.keys()].map((op) => op.collection));
                let next = this.nextToSend(new Set([...failed, ...this.hadNoTurn]), failing);
                if (!next && failing.size === 0) {
                    for (const id of this.hadNoTurn) if (!failed.has(id)) this.hadNoTurn.delete(id);
                    next = this.nextToSend(failed, failing);
                }
                if (!next) {
                    if (readTold || failing.size === 0 || !await this.answersReads(failing, ticket)) break;
                    readTold = true;
                    await serverAnswered();
                    continue;
                }
                const { waiting } = next;
                const head = this.queue[next.index];
                // Written by a newer version of the SDK, in a layout this one
                // may misread. It waits — with everything behind it, which may
                // depend on it — for a client that can replay it.
                if ((head.schemaVersion ?? 1) > QUEUE_SCHEMA_VERSION) {
                    this.patchStatus({
                        lastError: `A queued write was saved by a newer version of the SDK (layout ${String(head.schemaVersion)}); ` +
                            "it is kept, and replays once this page runs that version."
                    });
                    break;
                }
                touched.add(head.collection);
                const run = this.foldableRun(unbatched, next.index, waiting);
                if (run.length > 1) {
                    const outcome = await this.replayRun(run, ticket);
                    if (outcome === "later") break;
                    if (outcome === "signIn") continue;
                    if (outcome === "changed") {
                        this.afterQueueChange(false);
                        continue;
                    }
                    if (outcome === "unbatch" || outcome === "noTurn") {
                        for (const member of run) unbatched.add(member.mutationId);
                        if (outcome === "noTurn" && ++noTurns >= NO_TURNS_IN_A_ROW) break;
                        continue;
                    }
                    flushed += run.length;
                    await this.tableServed(run, ticket);
                    readTold = false;
                    noTurns = 0;
                    await serverAnswered();
                    continue;
                }
                // Held across `drop` as well as `replay`: between the ACK and
                // the dequeue the op is still in `queue`, still the tail, and
                // still about to be removed — coalescing into it there loses
                // the write exactly as coalescing during the request does.
                this.inFlight.add(head.mutationId);
                try {
                    const claimed = await this.claim([head], ticket);
                    // Gone since it was read: cancelled out, or cleared, in
                    // another tab.
                    if (!claimed) {
                        this.afterQueueChange(false);
                        continue;
                    }
                    const [op] = claimed;
                    try {
                        await this.replay(op, ticket);
                    } catch (error) {
                        if (isNetworkError(error)) {
                            // Still offline — keep the op and everything behind it.
                            this.connectivity.markFailure();
                            break;
                        }
                        // The row moved on since the edit was made. Not a
                        // failure of the write: the app decides.
                        // Without `onConflict` the precondition was the
                        // caller's own, and its refusal is reported like any
                        // other: "overwrite" would undo what they asked for.
                        if ((op.type === "update" || op.type === "delete") && op.ifMatch && this.onConflict
                            && isPreconditionFailed(error)) {
                            this.connectivity.markSuccess();
                            await this.resolveConflict(op, error, ticket);
                            continue;
                        }
                        const verdict = verdictOn(error, ticket.scope === SIGNED_OUT_SCOPE);
                        // Kept with its place in line, since later writes may
                        // depend on it, and with its attempts.
                        if (verdict === "unavailable") {
                            await this.postpone(op, error, ticket);
                            break;
                        }
                        if (verdict === "signIn") {
                            await this.awaitSignIn(op, error, ticket);
                            continue;
                        }
                        if (verdict === "unserved" && await this.unservedTooLong(op, ticket)) {
                            await this.rejectMutation(op, error as Error, ticket);
                            continue;
                        }
                        if (verdict !== "refused") {
                            failed.add(op.mutationId);
                            await this.postpone(op, error, ticket);
                            if (verdict === "noTurn") {
                                this.hadNoTurn.add(op.mutationId);
                                if (++noTurns >= NO_TURNS_IN_A_ROW) break;
                            }
                            if (readTold) break;
                            doubted.set(op, error as Error);
                            continue;
                        }
                        op.unservedSince = undefined;
                        await this.tableServed([op], ticket);
                        op.lastError = messageOf(error);
                        if (waiting.ids.length > 0 && mayBeOutOfOrder(error)) {
                            await this.saveOutcome(op, ticket);
                            this.outOfOrder.set(op.mutationId, [...waiting.ids]);
                            continue;
                        }
                        op.attempts = (op.attempts ?? 0) + 1;
                        // Several edits merged into one request, refused as a
                        // whole: maybe over just one of them. Split it back,
                        // and let each edit stand or fall on its own.
                        if (isFieldRefusal(error) && (op.parts?.length ?? 0) > 1) {
                            if (!await this.splitCoalesced(op, ticket)) {
                                // Whole for now, and what depends on it waits.
                                failed.add(op.mutationId);
                                await this.postpone(op, error, ticket);
                            }
                            continue;
                        }
                        await this.rejectMutation(op, error as Error, ticket);
                        continue;
                    }
                    this.connectivity.markSuccess();
                    // Acknowledged, so it leaves the queue of the user who
                    // made it — even if that is no longer the signed-in one.
                    await this.drop(op, ticket);
                    await this.tableServed([op], ticket);
                    flushed++;
                    readTold = false;
                    noTurns = 0;
                    await serverAnswered();
                } finally {
                    this.inFlight.delete(head.mutationId);
                }
            }
        } finally {
            this.patchStatus({ syncing: false });
        }

        // The user changed mid-drain. What there was to clean up for theirs
        // is done; nothing on screen is theirs any more.
        if (!this.isCurrent(ticket)) return { flushed, remaining: this.queue.length };

        // By what left it, not by its length: a write queued meanwhile, here or
        // in another tab, makes up for one that was sent.
        const left = new Set(this.queue.map((op) => op.mutationId));
        if (queuedAtStart.some((id) => !left.has(id))) {
            for (const slug of touched) {
                this.notifyCollection(slug);
                // The server has now seen these writes, and its page
                // composition and totals moved with them.
                this.scheduleRefresh(slug);
            }
            // One message for the whole drain — including a drain that only
            // rolled writes back, which other tabs need to hear about just as
            // much as one that succeeded.
            this.broadcast({ type: "queue" });
        }
        if (this.queue.length === 0) this.patchStatus({ lastSyncedAt: Date.now() });
        return { flushed, remaining: this.queue.length };
    }

    /**
     * The creates at the head of the queue that may replay as one request —
     * see {@link OfflineConfig.replayBatchSize}. Fewer than two means the head
     * replays on its own.
     *
     * Consecutive, so the queue's order holds; one table, since a bulk
     * write is one table's. Each is a create never sent (so its request
     * is still its own to choose) with an id the SDK minted as a string — a
     * lost answer then cannot duplicate it, because the server refuses that
     * id the second time and the single replay recognises the row as its
     * own. A create whose values name another member's minted id waits: the
     * server may give that row a different id, which only a replay one at a
     * time can carry over.
     */
    private foldableRun(unbatched: ReadonlySet<string>, from: number, waiting: WaitingWrites): PendingMutation[] {
        if (this.replayBatchSize < 2) return [];
        // A run already sent once (its answer lost) is sent again only as the
        // same request: the same members, under the same key. Never sent,
        // members join while they fit.
        const head = this.queue[from];
        const resent = head?.sent?.run;
        const foldable = (op: PendingMutation | undefined, collection?: string): op is PendingMutation =>
            op !== undefined
            && op.type === "create"
            && op.generatedId === true
            && typeof op.id === "string"
            && (resent === undefined ? op.sent === undefined : op.sent?.run === resent)
            && !op.upsert
            && (op.schemaVersion ?? 1) <= QUEUE_SCHEMA_VERSION
            && !unbatched.has(op.mutationId)
            && !this.hadNoTurn.has(op.mutationId)
            && (collection === undefined || op.collection === collection);
        if (!foldable(head)) return [];
        const run = [head];
        for (let i = from + 1; i < this.queue.length && (resent !== undefined || run.length < this.replayBatchSize); i++) {
            const next = this.queue[i];
            if (!foldable(next, head.collection)) break;
            if (resent === undefined && waiting.hold(next, this.idsOf(next))) break;
            if (run.some((member) => mentionsMintedId(next, member.id!))) break;
            run.push(next);
        }
        // A member gone since (refused alone, say) makes it another request.
        if (resent !== undefined && runKey(run) !== resent) return [];
        return run;
    }

    /**
     * Replay a {@link foldableRun} as one `createMany`.
     *
     * - `"done"`: every member is acknowledged, adopted and dropped.
     * - `"later"`: the connection failed, or what answered does not say
     *   whether the request was carried out; the members stay queued, as one
     *   write would, to be sent again as this same request.
     * - `"signIn"`: it takes somebody signed in; the members wait for that.
     * - `"changed"`: nothing was sent, since another tab took a member out of
     *   the queue. What is left is another run.
     * - `"noTurn"`: the database had no turn for it. As `"unbatch"`, but
     *   counted: one at a time may not fare better.
     * - `"unbatch"`: anything else — a refusal, a busy server. Nothing was
     *   written (a bulk write is one transaction), and the caller replays the
     *   members one at a time, where each refusal, retry budget and recovery
     *   applies to its own write.
     *
     * The key names the run by its first and last member and its length,
     * which fixes its composition: a run re-sent after a lost answer is the
     * same request under the same key, and is answered from the server's
     * record of it.
     */
    private async replayRun(members: PendingMutation[], ticket: ScopeTicket): Promise<"done" | "later" | "signIn" | "changed" | "unbatch" | "noTurn"> {
        const inner = this.innerFor(members[0].collection);
        const idempotencyKey = runKey(members);
        for (const member of members) this.inFlight.add(member.mutationId);
        try {
            // Every member is marked sent before the request goes out, as a
            // single create is: from then on the server may hold its row, so a
            // later edit queues as an update and a delete is sent rather than
            // cancelled against it. The mark names the run, which is sent
            // again whole if this answer is lost.
            const run = await this.claim(members, ticket, idempotencyKey);
            if (!run) return "changed";
            // The caller stops there: the queue in memory is another user's.
            if (ticket.scope !== this.scope) return "unbatch";
            let rows: AnyRow[];
            try {
                rows = await this.sendCreate(
                    run.map((member) => member.data as AnyRow), run.map((member) => member.id!), idempotencyKey, ticket,
                    (data, key) => inner.createMany(data, { idempotencyKey: key })
                );
            } catch (error) {
                if (isNetworkError(error)) {
                    this.connectivity.markFailure();
                    return "later";
                }
                const [first] = run;
                const verdict = verdictOn(error, ticket.scope === SIGNED_OUT_SCOPE);
                if (verdict === "noTurn") {
                    await this.postpone(first, error, ticket);
                    return "noTurn";
                }
                if (verdict === "signIn") {
                    await this.awaitSignIn(first, error, ticket);
                    return "signIn";
                }
                // Alone, each would go under a key of its own, and on a table
                // that numbers its rows be a second one next to what this
                // request wrote. Timeouts are counted, on the first member, so
                // that a batch too big for a proxy to wait for does go one by
                // one at last.
                if (!isOutcomeUnknown(error)) return "unbatch";
                if (isTimeout(error)) first.attempts = (first.attempts ?? 0) + 1;
                if ((first.attempts ?? 0) >= this.maxRetries) {
                    // On its own it starts over.
                    first.attempts = undefined;
                    await this.saveOutcome(first, ticket);
                    return "unbatch";
                }
                await this.postpone(first, error, ticket);
                return "later";
            }
            this.connectivity.markSuccess();
            for (let i = 0; i < run.length; i++) {
                await this.adoptServerRow(run[i], run[i].id, rows[i], ticket);
                await this.drop(run[i], ticket);
            }
            return "done";
        } finally {
            for (const member of members) this.inFlight.delete(member.mutationId);
        }
    }

    private async replay(op: PendingMutation, ticket: ScopeTicket): Promise<void> {
        // Whatever kind of write it is, before the first thing it sends.
        this.assertStillTheirs(ticket);
        const inner = this.innerFor(op.collection);
        if (op.type === "create") {
            // The queued row already carries its (client-generated) id.
            let row: AnyRow | undefined;
            try {
                // The mutation id names this write, so a server that stores keys
                // recognises a replay instead of inserting a second row. This is
                // the only defence for a table with a server-assigned id: the id
                // the client chose is not sent, so a duplicate is invisible
                // from here. Ignored by servers that do not support it.
                row = await this.sendQueuedWrite(
                    op,
                    ticket,
                    (data, idempotencyKey, id) => this.unlessUnreadable((unread) =>
                        inner.create(data as AnyRow, id, { idempotencyKey, ...unread }), ticket)
                );
            } catch (error) {
                // A lost response, not a rejection. The request reached the
                // server and committed; only the ACK went missing, so the
                // replay finds the row already there.
                //
                // Restricted to ids the SDK minted: a fresh uuid cannot name a
                // row anyone else created, so a duplicate under it is
                // necessarily this mutation's own first attempt. A
                // caller-supplied id carries no such guarantee — it may well
                // collide with a row that was already there, which is a real
                // conflict the caller has to hear about.
                //
                // Without this, `rejectMutation` rolled the write back and
                // DELETED the local row — the one case where the row does exist
                // on the server. The user watched their own saved record vanish.
                // Nor for a number, which was not sent.
                if (!(op.generatedId === true && typeof op.id === "string" && isDuplicateKeyError(error))) throw error;
                this.assertStillTheirs(ticket);
                // Only a row that reads back under our id proves the 409 was
                // our own first attempt. A 409 says nothing more than "a
                // unique constraint refused this": another row holding the
                // same email answers exactly the same way. The read used to
                // be trusted when it failed too (`.catch(() => undefined)` and
                // return) — so a refused create was dropped from the queue as
                // synced, `onSyncError` never fired, and the record the user
                // saw saved existed nowhere.
                //
                // A read that fails is thrown on: a network error keeps the
                // write queued, anything else is judged like any other
                // failure. A read that finds nothing means the conflict was
                // with some other row, and the original refusal is the answer.
                row = await inner.findById(op.id) as AnyRow | undefined;
                if (!row) throw error;
            }
            row ??= await this.unansweredRow(op, ticket);
            // Filed under a number that nothing here says: the next read has it.
            if (!row) this.removeLocalRow(op.collection, op.id!, ticket);
            await this.adoptServerRow(op, op.id, row, ticket);
        } else if (op.type === "createMany") {
            const queued = (op.data as AnyRow[]) ?? [];
            // The mutation id names this batch, exactly as it names a single
            // `create` above — and it matters more here. Without it, a batch
            // whose ACK went missing replays as a second genuine import and
            // duplicates every row it holds, not one. `upsert` masked that for
            // the callers who set it; nothing covered the ones who did not.
            const asSent = (sent: NonNullable<PendingMutation["sent"]>) => inner.createMany(sent.data as AnyRow[], {
                ...(op.upsert ? { upsert: true } : {}),
                ...(sent.onConflict?.length ? { onConflict: sent.onConflict } : {}),
                idempotencyKey: sent.idempotencyKey
            });
            // A natural-key upsert is only ever the request already sent: the
            // ids minted here must not reach a statement that decides for
            // itself which row each one lands on.
            let rows: AnyRow[];
            try {
                rows = op.sent?.onConflict?.length
                    ? await asSent(op.sent)
                    : await this.sendQueuedWrite(
                        op,
                        ticket,
                        (data, idempotencyKey) => op.upsert
                            ? inner.createMany(data as AnyRow[], { upsert: true, idempotencyKey })
                            : this.unlessUnreadable((unread) =>
                                inner.createMany(data as AnyRow[], { idempotencyKey, ...unread }), ticket)
                    );
            } catch (error) {
                // As for a single create: the server had carried it out, and
                // no longer has the key that says so. A batch is written whole
                // or not at all, so one row under an id made here tells for
                // all of them. The rest are as they were sent until the next
                // read of them.
                const ours = mintedIdsOf(op).find((id) => typeof id === "string");
                if (op.upsert || ours === undefined || !isDuplicateKeyError(error)) throw error;
                this.assertStillTheirs(ticket);
                const landed = await inner.findById(ours) as AnyRow | undefined;
                if (!landed) throw error;
                rows = queued.map((row) => row.id === ours ? landed : row);
            }
            for (let i = 0; i < rows.length; i++) {
                await this.adoptServerRow(op, queued[i]?.id as string | number | undefined, rows[i], ticket);
            }
            // Stored, and not theirs to read: see `unlessUnreadable`.
            if (rows.length === 0) for (const row of queued) this.removeLocalRow(op.collection, row.id as string | number, ticket);
        } else if (op.type === "updateMany") {
            const queued = op.updates ?? [];
            // Keyed like every other replay: an update re-applied in full is
            // naturally idempotent, but one interleaved with another writer's is
            // not, and a lost ACK would otherwise re-apply a stale batch over
            // newer data.
            const rows = await inner.updateMany(
                queued.map(u => ({ id: u.id,
data: u.data as AnyRow })),
                { idempotencyKey: op.sent?.idempotencyKey ?? op.mutationId }
            );
            for (let i = 0; i < rows.length; i++) {
                await this.ingestReplaced(op, queued[i].id, rows[i], ticket);
            }
        } else if (op.type === "update") {
            // Always keyed, and by now recorded as sent (see `claim`), so a
            // replay is the same request under the same key. Sent bare, a
            // replay whose first attempt committed and lost its answer wrote
            // the queued values again — over whatever a colleague had written
            // since.
            const answered: AnyRow | undefined = await inner.update(op.id!, op.data as AnyRow, {
                idempotencyKey: op.sent?.idempotencyKey ?? op.mutationId,
                ...(op.ifMatch ? { ifMatch: op.ifMatch } : {})
            });
            const row = answered ?? await this.unansweredRow(op, ticket);
            if (row) await this.ingestReplaced(op, op.id!, row, ticket);
        } else if (op.type === "deleteMany") {
            const ids = op.ids ?? [];
            try {
                await inner.deleteMany(ids, { idempotencyKey: op.sent?.idempotencyKey ?? op.mutationId });
            } catch (error) {
                // The batch is refused whole when one of its rows is already
                // gone — deleted by someone else while this one was queued.
                // That row is as gone as the user wanted it; the rest are
                // deleted one at a time, each under a key of its own, and a
                // row that is gone by then counts as deleted too. Treated as a
                // refusal, every row of the batch was put back.
                await this.assertRowGone(op.collection, error, ticket);
                for (const id of ids) {
                    this.assertStillTheirs(ticket);
                    try {
                        await inner.delete(id, { idempotencyKey: `${op.mutationId}:${String(id)}` });
                    } catch (rowError) {
                        if (!namesNoRow(rowError)) throw rowError;
                    }
                }
            }
            for (const id of ids) this.removeLocalRow(op.collection, id, ticket, true, undefined, rowBefore(op, id));
        } else if (op.type === "delete") {
            // A delete's request is its id, which nothing rewrites once it has
            // been sent, so it is always keyed: a replay of one that committed
            // is answered from the key instead of a 404 for the missing row.
            // One of a row that is already gone did what it was for. Rolled
            // back, it put a row the server no longer has back on screen, and
            // reported the opposite of what happened.
            try {
                await inner.delete(op.id!, {
                    idempotencyKey: op.sent?.idempotencyKey ?? op.mutationId,
                    ...(op.ifMatch ? { ifMatch: op.ifMatch } : {})
                });
            } catch (error) {
                await this.assertRowGone(op.collection, error, ticket);
            }
            this.removeLocalRow(op.collection, op.id!, ticket, true, undefined, rowBefore(op, op.id!));
        }
    }

    /**
     * Send a create, and if it is refused, once more without asking for the
     * row. That is how a table takes rows from who may not read them, and the
     * app may have asked it so (`returning: false`), which the queue does not
     * say: refused, their message was gone. The refusal stored nothing, so the
     * key is free. First with the row, for what is queued behind it needs the
     * id the server gave it.
     */
    private async unlessUnreadable<T>(send: (unread: { returning?: false }) => Promise<T>, ticket: ScopeTicket): Promise<T> {
        try {
            return await send({});
        } catch (error) {
            if (!(error instanceof CorabaseApiError) || error.code !== "WRITE_DENIED") throw error;
            this.assertStillTheirs(ticket);
            return send({ returning: false });
        }
    }

    /** The row of a write that the server answered as done, and not with what. */
    private async unansweredRow(op: PendingMutation, ticket: ScopeTicket): Promise<AnyRow | undefined> {
        this.assertStillTheirs(ticket);
        // A number minted here was not sent, and names no row there.
        if (op.type === "create" && op.generatedId === true && typeof op.id === "number") return undefined;
        try {
            return await this.innerFor(op.collection).findById(op.id!);
        } catch (error) {
            // A row they may not read was written all the same.
            if (this.isPassing(error) || isNetworkError(error)) throw error;
            return undefined;
        }
    }

    /**
     * Throw what a delete failed with, unless it is that the row is not there.
     * A table the server no longer has, or serves under another name, answers
     * the same 404 for every row in it: taken for a row gone, the delete
     * counted as done, and nobody heard that nothing was deleted.
     */
    private async assertRowGone(slug: string, error: unknown, ticket: ScopeTicket): Promise<void> {
        if (!namesNoRow(error)) throw error;
        this.assertStillTheirs(ticket);
        try {
            await this.innerFor(slug).find({ limit: 1 });
        } catch (readError) {
            if (isNetworkError(readError) || verdictOn(readError, ticket.scope === SIGNED_OUT_SCOPE) !== "refused") throw readError;
            if (isNotFoundError(readError)) throw error;
        }
    }

    /**
     * Take queued writes to send them: as they are stored now, not as this tab
     * last saw them, since another tab may have merged an edit into one. A
     * create or an update is recorded as sent in the same step, with the
     * request about to go out, so from here on nothing is merged into it and
     * no delete cancels it. One already recorded (sent online before it was
     * queued, or by an earlier replay) keeps what it holds: that is the request
     * the server may have stored.
     *
     * Before the request, so that a lost answer cannot leave it unmarked. A
     * create that committed and lost its answer used to take the next edit
     * into its body — whose replay answered 409 and adopted the old row,
     * dropping the edit — and a delete cancelled it out and was never sent.
     *
     * A browser with no room for that sends them all the same, and tells the
     * other tabs: one that did not know cancelled the create of a row deleted
     * there, which the server had stored, or merged an edit into a write whose
     * key was then refused, and the edit was gone.
     *
     * Nothing when one of them is no longer queued.
     */
    private async claim(ops: PendingMutation[], ticket: ScopeTicket, run?: string): Promise<PendingMutation[] | undefined> {
        const ids = ops.map((op) => op.mutationId);
        const claimed = (op: PendingMutation): PendingMutation => {
            if (op.sent || (op.type !== "create" && op.type !== "update")) return { ...op };
            return {
                ...op,
                sent: {
                    idempotencyKey: op.mutationId,
                    ...(op.type === "create" ? { data: { ...withoutIds(op.data as AnyRow, mintedIdsOf(op).filter(isNumber)) } } : {}),
                    ...(run ? { run } : {})
                }
            };
        };
        let stored = true;
        const taken = await this.changeQueueAnyway<PendingMutation[] | undefined>(ticket, ids, (entries) => {
            if (entries.length < ids.length) return { result: undefined };
            const current = entries.map((op) => this.withServerIds(op));
            const taken = current.map(claimed);
            return { put: taken.filter((op, i) => current[i] !== entries[i] || op.sent !== entries[i].sent || this.unmarked.has(op.mutationId)), result: taken };
        }, () => { stored = false; });
        const marks = (taken ?? []).flatMap(({ mutationId, sent }) => sent ? [{ mutationId, sent }] : []);
        for (const { mutationId, sent } of marks) {
            if (stored) this.unmarked.delete(mutationId);
            else this.unmarked.set(mutationId, sent);
        }
        if (!stored && marks.length > 0) this.broadcast({ type: "sent", marks }, ticket.scope);
        // A write queued under a temporary id after the server replaced it put
        // that row back in the local database as well.
        taken?.forEach((op, i) => {
            const moved = this.targetsOf(op).map(String);
            for (const id of this.targetsOf(ops[i])) {
                if (moved.includes(String(id)) || !this.isCurrent(ticket)) continue;
                this.removeLocalRow(op.collection, id, ticket);
            }
        });
        return taken;
    }

    /** A queued write with every temporary id the server has since replaced ({@link renumberedRows}). */
    private withServerIds(op: PendingMutation): PendingMutation {
        if (this.renumberedRows.size === 0) return op;
        const named = scalarsIn([this.targetsOf(op), op.data, op.updates?.map((u) => u.data)]);
        // Not the rows it creates itself. A replay cut short while they were
        // being renumbered has to be this same request again: with other ids in
        // it, its key was refused, and rows that had been saved were undone.
        for (const id of mintedIdsOf(op)) named.delete(String(id));
        let current = op;
        for (const id of named) {
            for (const moved of this.renumberedRows.get(id) ?? []) current = renumbered(current, moved) ?? current;
        }
        return current;
    }

    private async loadRenumberedRows(ticket: ScopeTicket): Promise<void> {
        const entries = await stubbornly(() => this.store.listCacheEntries(`${ticket.scope}|alias|`)).catch(() => []);
        if (!this.isCurrent(ticket)) return;
        const stale = entries.filter((entry) => entry.cachedAt < this.now() - RENUMBERED_KEPT_MS);
        if (stale.length > 0) void this.deleteCache(stale.map((entry) => entry.key));
        for (const entry of entries) {
            if (stale.includes(entry)) continue;
            const moved = entry.value as RenumberedRow;
            this.noteRenumbered(moved);
            this.moveRow(moved);
        }
    }

    /**
     * A row another tab had numbered, held here under its temporary id. That
     * tab says so at the end of its replay, unless it was closed before.
     */
    private moveRow({ collection, from, to }: RenumberedRow): void {
        const state = this.collections.get(collection);
        const held = state?.rows.get(String(from));
        if (!state || !held) return;
        state.rows.delete(String(from));
        state.freshRows.delete(String(from));
        if (!state.rows.has(String(to)) && !state.absent.has(String(to))) {
            state.rows.set(String(to), { ...held, row: { ...held.row, id: to }, rev: ++this.revCounter });
        }
        this.notifyCollection(collection, false);
    }

    private noteRenumbered(moved: RenumberedRow): void {
        const id = String(moved.from);
        const noted = this.renumberedRows.get(id) ?? [];
        if (!noted.some(({ collection }) => collection === moved.collection)) this.renumberedRows.set(id, [...noted, moved]);
    }

    /**
     * The id a row goes by now. The app may hold a temporary one for as long
     * as the row is on screen, and use it after the server has replaced it.
     */
    private currentId(slug: string, id: string | number): string | number {
        return this.renumberedRows.get(String(id))?.find(({ collection }) => collection === slug)?.to ?? id;
    }

    /** The same for every temporary id that values, or a query, name. */
    private withCurrentIds<T>(value: T): T {
        if (this.renumberedRows.size === 0) return value;
        let current: unknown = value;
        for (const id of scalarsIn(value)) {
            for (const { from, to } of this.renumberedRows.get(id) ?? []) current = replaceMintedId(current, from, to).value;
        }
        return current as T;
    }

    /** Whether `value` names a row still queued to be created, by the temporary id the server does not know. */
    private namesQueuedRow(value: unknown): boolean {
        return this.queue.some((op) => mintedIdsOf(op).some((id) => replaceMintedId(value, id, "").changed));
    }

    /** A question the server cannot answer, since it is about a row it was not told of yet. */
    private isOverQueuedRow(error: unknown, value: unknown): boolean {
        return error instanceof CorabaseApiError && error.code === "INVALID_FILTER_VALUE" && this.namesQueuedRow(value);
    }

    /**
     * A subscription to a row, or to a query, that may be named by a temporary
     * id. It is opened once the server knows the row, under the id it has there.
     */
    private follow<K>(asked: K, now: (target: K) => K, open: (target: K) => () => void): () => void {
        let target = asked;
        let key: string | undefined;
        let close: (() => void) | undefined;
        const check = () => {
            // From the last one: a user who leaves takes what is known with them.
            target = now(target);
            const wanted = JSON.stringify(target) ?? "";
            if (wanted === key || this.namesQueuedRow(target)) return;
            close?.();
            // First: what it opens may answer at once.
            key = wanted;
            close = open(target);
        };
        const start = () => {
            this.followers.add(check);
            check();
        };
        let closed = false;
        // On a page just loaded, whether an id is temporary is not known yet.
        const inDoubt = !this.queueReady && !this.scopeHold
            && [...scalarsIn(asked)].some((id) => Number(id) < -1e12 || looksMinted(id, 0));
        if (!inDoubt) start();
        else {
            void this.ensureQueueLoaded()
                .then(() => this.loadRenumberedRows(this.currentTicket()))
                .then(() => { if (!closed) start(); });
        }
        return () => {
            closed = true;
            this.followers.delete(check);
            close?.();
        };
    }

    /** Change a queued write in place, if it is still queued. */
    private async amend(op: PendingMutation, ticket: ScopeTicket, change: (stored: PendingMutation) => PendingMutation): Promise<void> {
        await this.changeQueueAnyway(ticket, [op.mutationId], (entries) => ({ put: entries.map(change), result: undefined }));
    }

    /** Record how the last attempt at a write went, for the next one to count on. */
    private saveOutcome(op: PendingMutation, ticket: ScopeTicket): Promise<void> {
        return this.amend(op, ticket, (stored) => ({ ...stored, attempts: op.attempts, lastError: op.lastError, unservedSince: op.unservedSince }));
    }

    /**
     * Whether the server has not served a write's table for as long as the
     * write waits for it. Noted on every write to the table, since only the
     * first is sent while it is away: counted from its own first sending, each
     * would wait a week after the one before.
     */
    private async unservedTooLong(op: PendingMutation, ticket: ScopeTicket): Promise<boolean> {
        const now = Date.now();
        op.unservedSince ??= now;
        if (now - op.unservedSince >= UNSERVED_KEPT_MS) return true;
        if (this.queue.some((other) => other.collection === op.collection && other.unservedSince === undefined)) {
            await this.changeQueueAnyway(ticket, undefined, (entries) => ({
                put: entries
                    .filter((other) => other.collection === op.collection && other.unservedSince === undefined)
                    .map((other) => ({ ...other, unservedSince: now })),
                result: undefined
            }));
        }
        return false;
    }

    /** The server judged these, so it serves their table: one that waits for it again has its whole time. */
    private async tableServed(sent: readonly PendingMutation[], ticket: ScopeTicket): Promise<void> {
        const [{ collection }] = sent;
        if (!this.queue.some((other) => other.collection === collection && other.unservedSince !== undefined)) return;
        await this.changeQueueAnyway(ticket, undefined, (entries) => ({
            put: entries
                .filter((other) => other.collection === collection && other.unservedSince !== undefined)
                .map((other) => ({ ...other, unservedSince: undefined })),
            result: undefined
        }));
    }

    /** Keep a write, and the ones the same answer is waiting for, until somebody signs in. */
    private async awaitSignIn(op: PendingMutation, error: unknown, ticket: ScopeTicket): Promise<void> {
        op.lastError = messageOf(error);
        await this.saveOutcome(op, ticket);
        if (!this.isCurrent(ticket)) return;
        // Signed out, another table may take writes from anybody. An account
        // whose token is refused has nothing any table would take.
        this.signInNeeded.add(ticket.scope === SIGNED_OUT_SCOPE ? op.collection : EVERY_TABLE);
        this.patchStatus({ lastError: op.lastError });
    }

    /** The server is well, so it is this write it fails over. That does not go on for ever. */
    private async countFailure(op: PendingMutation, error: Error, ticket: ScopeTicket): Promise<void> {
        if (verdictOn(error, ticket.scope === SIGNED_OUT_SCOPE) !== "failing") return;
        op.attempts = (op.attempts ?? 0) + 1;
        if (op.attempts < this.maxRetries) await this.saveOutcome(op, ticket);
        else await this.rejectMutation(op, error, ticket);
    }

    /** Whether the server has a proper answer, a refusal too, to a read of one of these tables. */
    private async answersReads(tables: ReadonlySet<string>, ticket: ScopeTicket): Promise<boolean> {
        for (const slug of tables) {
            if (!this.isCurrent(ticket)) return false;
            try {
                await this.innerFor(slug).find({ limit: 1, count: "none" });
                return true;
            } catch (error) {
                if (verdictOn(error, ticket.scope === SIGNED_OUT_SCOPE) === "refused" && !isNetworkError(error)) return true;
            }
        }
        return false;
    }

    /** Keep a write as it is and come back after a backoff, or when the server said to. */
    private async postpone(op: PendingMutation, error: unknown, ticket: ScopeTicket): Promise<void> {
        op.lastError = messageOf(error);
        await this.saveOutcome(op, ticket);
        this.connectivity.deferRetry(retryAfterMs(error), true);
        if (this.isCurrent(ticket)) this.patchStatus({ lastError: op.lastError });
    }

    /**
     * Send a queued create under its key.
     *
     * A write the queue sent once already, before it was queued, carries that
     * attempt's key and is sent under it again, as queued. If the server holds
     * the key for a different request, the first attempt committed and only its
     * answer was lost: the difference is an id minted here, or one the server
     * has replaced since. Sending that request again returns the stored answer
     * instead of a second copy of the rows.
     */
    private sendQueuedWrite<T>(
        op: PendingMutation,
        ticket: ScopeTicket,
        send: (data: PendingMutation["data"], idempotencyKey: string, id?: string | number) => Promise<T>
    ): Promise<T> {
        // By 0.43, whose requests held the numbers too.
        const before = rowIds([op.sent?.data ?? []].flat());
        return this.sendCreate(op.data, mintedIdsOf(op), op.sent?.idempotencyKey ?? op.mutationId, ticket, async (data, key, left) => {
            try {
                return await send(data, key);
            } catch (error) {
                if (!op.sent || !isIdempotencyKeyReusedError(error)) throw error;
                this.assertStillTheirs(ticket);
                return send(withoutIds(op.sent.data, left), key, op.sent.id);
            }
        }, before);
    }

    /**
     * Send rows to be created, with the ids minted here for them left to the
     * server where it numbers them. A table takes an id that comes with a row
     * as that row's key: a temporary number was refused, or stored for good in
     * a `bigint`.
     *
     * A number is never sent. A UUID may be the key of a table that has UUIDs,
     * and is what a row of a table nothing is known of gets as well: it is
     * sent, and left out once the server has refused it. That request is
     * another one, under a key of its own that follows from the first, so
     * sending both again after a lost answer comes to the same.
     */
    private async sendCreate<D extends PendingMutation["data"], T>(
        data: D,
        minted: readonly (string | number)[],
        idempotencyKey: string,
        ticket: ScopeTicket,
        send: (data: D, idempotencyKey: string, left: readonly (string | number)[]) => Promise<T>,
        before: readonly (string | number)[] = []
    ): Promise<T> {
        try {
            return await send(withoutIds(data, minted.filter(isNumber)), idempotencyKey, []);
        } catch (error) {
            if (!isOverMintedId(error, minted.filter((id) => !isNumber(id) || before.includes(id)))) throw error;
            this.assertStillTheirs(ticket);
            return send(withoutIds(data, minted), `${idempotencyKey}:numbered`, minted);
        }
    }

    /**
     * Take the server's version of a row the client created offline.
     *
     * The server may have assigned a different id — a table that numbers its
     * rows never keeps the one we invented — in which case every local trace of the temporary id
     * has to move with it, including queued writes that were made against it
     * before it was ever sent.
     */
    private async adoptServerRow(
        op: PendingMutation,
        localId: string | number | undefined,
        row: AnyRow | undefined,
        ticket: ScopeTicket
    ): Promise<void> {
        if (!row) return;
        const slug = op.collection;
        const serverId = row.id as string | number | undefined;
        if (localId !== undefined && serverId !== undefined && String(serverId) !== String(localId)) {
            const oldKey = String(localId);
            const shown = this.isCurrent(ticket) ? this.rawLocalRow(slug, localId) : undefined;
            // A minted id names nothing but this row, so wherever another
            // queued write carries it — a post's `author_id`, in any
            // table — it is a reference to this row, and has to follow it.
            // The queue is ordered across tables for exactly this case;
            // the id used to be moved only in the row's own table, so the
            // post replayed pointing at an author that never existed.
            const minted = mintedIdsOf(op).some((id) => String(id) === oldKey);
            const moved = { collection: slug, from: localId, to: serverId, minted };
            // Before the row itself: were this tab closed between the two, the
            // others would take them for two rows. With no room to say so in the
            // store they are told: a write to the number overtook the ones queued
            // under the temporary id, and those were refused.
            const key = `${ticket.scope}|alias|${slug}|${oldKey}`;
            const noted = minted
                ? this.store.setCache(key, { value: moved, cachedAt: this.now() }).catch(() => {
                    const unstored = this.unstoredNumbers.get(op.mutationId) ?? new Map<string, RenumberedRow>();
                    this.unstoredNumbers.set(op.mutationId, unstored.set(key, moved));
                    this.broadcast({ type: "renumbered", moved }, ticket.scope);
                })
                : undefined;
            this.removeLocalRow(slug, localId, ticket);
            if (minted) {
                // Before the queue is moved: a write that misses that joins
                // the queue later, and is sent later.
                if (this.isCurrent(ticket)) this.noteRenumbered(moved);
                // On screen until the queue has been moved as well.
                if (shown) this.setLocalRow(slug, serverId, { ...row, ...shown, id: serverId }, ticket);
                await noted;
            }
            await this.changeQueueAnyway(ticket, undefined, (entries) => ({
                put: entries.filter((queued) => queued.mutationId !== op.mutationId)
                    .flatMap((queued) => renumbered(queued, moved) ?? []),
                result: undefined
            }));
            await this.ingestReplaced(op, serverId, row, ticket, rowBefore(op, localId) ?? null);
            // What is open on this row, or on rows that name it, is about its new id now.
            for (const [open, observers] of this.isCurrent(ticket) ? this.observers : []) {
                if (![...observers].some(({ id, params }) => replaceMintedId([id, params], localId, serverId).changed)) continue;
                this.notifyCollection(open);
                this.scheduleRefresh(open);
            }
            return;
        }
        const id = serverId ?? localId!;
        await this.ingestReplaced(op, id, row, ticket, rowBefore(op, id) ?? null);
    }

    /**
     * Write a server row over the local one, ignoring the mutation that just
     * produced it — re-applying that would put the pre-server values back on
     * top of the server's answer — but keeping every write queued *after* it.
     * Those are still unsent, and dropping them here would make the row snap
     * back to the server's version in front of the user, only to change again
     * when they replay a moment later.
     */
    private async ingestReplaced(
        op: PendingMutation,
        id: string | number,
        row: AnyRow,
        ticket: ScopeTicket,
        before: AnyRow | null | undefined = rowBefore(op, id)
    ): Promise<void> {
        if (!this.isCurrent(ticket)) return;
        const slug = op.collection;
        const state = await this.ensureCollection(slug);
        if (!this.isCurrent(ticket)) return;
        const key = String(id);
        const asOf = this.tick(true);
        // Out of the queue already, another tab sent it as well and was answered
        // first: the row before it is not what was there until now, nor is this
        // answer, the same one again, the row as it is now.
        const first = this.queue.some(({ mutationId }) => mutationId === op.mutationId);
        const confirmed = this.noteConfirmed(slug, state, key, asOf, first ? before : undefined);
        void this.writeCache(confirmed.key, confirmed.entry.value);
        if (!first && state.rows.has(key)) return;
        this.noteETag(state, key, row);
        const merged = this.applyPendingToRow(slug, key, { ...row }, op.mutationId);
        if (merged === undefined) {
            // A queued delete is still waiting behind this write.
            this.removeLocalRow(slug, key, ticket);
            return;
        }
        const cachedAt = this.now();
        this.noteRow(state, key, { asOf, time: cachedAt, written: cachedAt });
        state.rows.set(key, { row: merged, cachedAt, rev: ++this.revCounter });
        if (this.applyPendingToRow(slug, key, undefined, op.mutationId) === undefined) {
            // Nothing local is left on top of it, so this *is* the server's row.
            state.freshRows.add(key);
        }
        void this.writeCache(this.rowKey(slug, key), dehydrateRow(merged), cachedAt);
    }

    /**
     * The server refused a mutation. Put back what it changed, and discard the
     * queued writes that were built on top of it: an edit to a row whose
     * creation was rejected can only fail the same way, and applying it would
     * leave the local database claiming a row the server does not have.
     *
     * The cascade stops the moment a later write stops *depending* on the
     * rejected one. An `update` reads the row it edits, so it is doomed with
     * it; a `create` overwrites the row outright and a `delete` needs nothing
     * of it, so both stand on their own and are kept — dropping them would
     * silently lose writes the server would have accepted.
     */
    private async rejectMutation(op: PendingMutation, error: Error, ticket: ScopeTicket, report = true): Promise<void> {
        // Refused after its user signed out. Rolling back and reporting it
        // would put their write, and its error, in front of whoever is signed
        // in now; it stays in their queue and is refused again, to them, when
        // they are back.
        if (!this.isCurrent(ticket)) return;
        // An edit refused because its row is gone on the server: the row the
        // edit started from is not there to restore. Putting it back showed a
        // row nobody has, and served it offline until something refetched.
        const goneKey = op.type === "update" && isNotFoundError(error) ? String(op.id) : undefined;
        // One step, on the queue as it is stored: another tab may have queued
        // more on top of the write since this one last read it.
        const undone = await this.changeQueueAnyway(ticket, undefined, (entries) => {
            const position = entries.findIndex((m) => m.mutationId === op.mutationId);
            const later = position < 0 ? [] : [...this.addedSince(op, entries[position]), ...entries.slice(position + 1)];
            const doomed = [op, ...this.doomedWith(op, later, error)];
            const kept = later.filter((m) => !doomed.includes(m));
            // Each row goes back to what it was before the first write
            // discarded, with whatever is still queued after that on top. What
            // is kept was written over rows the discarded writes had changed,
            // so the state its own refusal would restore moves with it.
            const rows: UndoneRow[] = [];
            const rebased = new Map<string, Record<string, AnyRow | null>>();
            for (const dropped of doomed) {
                for (const [idKey, previous] of Object.entries(dropped.rollback?.rows ?? {})) {
                    if (rows.some((row) => row.slug === dropped.collection && row.idKey === idKey)) continue;
                    const gone = dropped === op && idKey === goneKey;
                    let row = gone ? undefined : previous ?? undefined;
                    for (const next of kept) {
                        if (byMutationId(next, dropped) < 0 || !this.touches(next, dropped.collection, idKey)) continue;
                        if (next.rollback && idKey in next.rollback.rows) {
                            rebased.set(next.mutationId, { ...rebased.get(next.mutationId), [idKey]: row ?? null });
                        }
                        row = this.afterWrite(next, dropped.collection, idKey, row);
                    }
                    rows.push({ slug: dropped.collection, idKey, row, gone });
                }
            }
            return {
                put: kept.flatMap((next) => {
                    const changed = rebased.get(next.mutationId);
                    return changed ? { ...next, rollback: { rows: { ...next.rollback?.rows, ...changed } } } : [];
                }),
                // The refused one last: a store that takes them out one by one,
                // cut short, still has the write that dooms the rest.
                remove: doomed.map((m) => m.mutationId).reverse(),
                refused: this.onSyncError
                    ? doomed.filter((m) => m !== op || report).map((m) => ({ ...m, refusal: storedRefusal(m === op ? error : dependencyRejected(op, error)) }))
                    : [],
                result: { doomed, rows }
            };
        });
        if (!this.isCurrent(ticket)) return;
        this.afterQueueChange(false);

        const { doomed } = undone;
        const touched = new Set([op.collection]);
        for (const { slug, idKey, row, gone } of undone.rows) {
            touched.add(slug);
            if (row === undefined) this.removeLocalRow(slug, idKey, ticket, gone);
            else this.setLocalRow(slug, idKey, row, ticket);
        }

        this.patchStatus({ lastError: error.message });
        for (const slug of touched) {
            this.notifyCollection(slug, false);
            this.scheduleRefresh(slug);
        }
        // Rows as this tab had them, which another may have known better.
        this.broadcast({ type: "rows", slugs: [...touched], undone: true });
        // The refused write is reported with the server's answer; the ones
        // discarded along with it were never sent, and say so — with that
        // answer as their cause, so "why" is one property away.
        for (const dropped of doomed) {
            // A write the app chose to discard is not news to it.
            if (dropped === op && !report) continue;
            callSafely(() => this.onSyncError?.(dropped === op ? error : dependencyRejected(op, error), forApp(dropped)));
        }
        await this.forgetRefused(doomed, ticket);
    }

    /**
     * Report the refused writes a tab took out of the queue and was closed, or
     * signed out, before it could report. Only while holding the replay lock:
     * without it, the tab that is about to may still be there.
     */
    private async reportRefused(ticket: ScopeTicket): Promise<void> {
        const left = await this.unreported(ticket.scope);
        if (left.length === 0 || !this.isCurrent(ticket)) return;
        const queued = new Set(this.queue.map((op) => op.mutationId));
        for (const { refusal, ...op } of left) {
            // Still queued, in a store that could not do both at once: the
            // server is about to judge it again.
            if (!queued.has(op.mutationId) && !this.told.has(op.mutationId)) callSafely(() => this.onSyncError?.(refusalError(refusal), forApp(op)));
        }
        await this.forgetRefused(left, ticket);
    }

    /** The refused writes nobody was told about — none on a page with nobody to tell. */
    private async unreported(scope: string): Promise<RefusedMutation[]> {
        if (!this.onSyncError) return [];
        const kept: PendingMutation[] = await this.readQueue(refusedPrefix(scope)).catch(() => []);
        return kept.filter(isRefused);
    }

    private async forgetRefused(ops: PendingMutation[], ticket: ScopeTicket): Promise<void> {
        if (!this.onSyncError) return;
        for (const op of ops) {
            // Kept, it is reported once more by a later visit, which is better than never.
            await this.store.dequeue(refusedPrefix(ticket.scope) + op.mutationId).then(
                () => this.told.delete(op.mutationId),
                () => this.told.add(op.mutationId)
            );
        }
    }

    /** The writes queued after a refused one that are discarded with it — see {@link rejectMutation}. */
    private doomedWith(op: PendingMutation, later: PendingMutation[], error: Error): PendingMutation[] {
        const doomed: PendingMutation[] = [];
        const orphaned = new Set([...Object.keys(op.rollback?.rows ?? {}), ...this.idsOf(op)]);
        // Rows created offline that the server will now never have. A write
        // anywhere in the queue that references one — a post whose author's
        // create was refused — can only fail on the reference, or worse, be
        // written pointing at nothing. See `replaceMintedId` for why matching
        // by value is sound for a minted id.
        const neverCreated = [...mintedIdsOf(op)];
        // One of several edits that were sent merged, refused over what it
        // contains: the ones after it were made apart from it, and each is
        // judged on its own. Discarding them lost good edits to a bad one.
        const alone = isPieceMutationId(op.mutationId) && isFieldRefusal(error);
        for (const next of later) {
            if (neverCreated.some((id) => mentionsMintedId(next, id))) {
                doomed.push(next);
                neverCreated.push(...mintedIdsOf(next));
                continue;
            }
            if (alone || next.collection !== op.collection) continue;
            const hit = this.idsOf(next).filter((id) => orphaned.has(id));
            if (hit.length === 0) continue;
            if (next.type === "update") doomed.push(next);
            else for (const id of hit) orphaned.delete(id);
        }
        return doomed;
    }

    /**
     * An edit replayed with `If-Match` and refused with a 412: ask
     * {@link OfflineConfig.onConflict}, and do what it says. A callback that
     * throws, or none, is "overwrite" — what replay did before it knew of
     * conflicts.
     */
    private async resolveConflict(op: PendingMutation, error: CorabaseApiError, ticket: ScopeTicket): Promise<ConflictResolution> {
        let resolution: ConflictResolution = "overwrite";
        if (this.onConflict) {
            this.resolving++;
            // A write the callback makes must not wait for one that is itself
            // waiting for this replay.
            for (const line of this.writing) if (line.syncing) line.release();
            try {
                resolution = await this.onConflict(error, forApp(op)) === "discard" ? "discard" : "overwrite";
            } catch (callbackError) {
                console.error("Error in offline onConflict:", callbackError);
            } finally {
                this.resolving--;
            }
        }
        if (resolution === "overwrite") {
            // Sent again under the same key: a refused precondition hands the
            // key back, and the body is the same.
            delete op.ifMatch;
            await this.amend(op, ticket, ({ ifMatch: _, ...stored }) => stored);
            return resolution;
        }
        await this.rejectMutation(op, error, ticket, false);
        // The row as the server has it now, which is what the user is left
        // looking at once their edit is gone.
        const slug = op.collection;
        const id = op.id!;
        try {
            const asOf = this.tick();
            const row = await this.innerFor(slug).findById(id);
            if (this.isCurrent(ticket)) {
                await this.takeRow(slug, id, row, ticket, asOf);
                this.notifyCollection(slug);
            }
        } catch {
            // The next read or realtime frame brings it.
        }
        return resolution;
    }

    /**
     * Put the separate edits a coalesced `update` was made of back in the
     * queue, in its place and in their order, each with the row as it stood
     * before it as its rollback — so a refusal undoes that edit alone.
     *
     * Their ids extend the merged op's, which sorts them after it and before
     * whatever was queued next, so the queue's order survives a reload.
     *
     * Answers whether the store took them. Apart in memory only, they were
     * taken for gone when their turn came, since what is stored is the merged
     * one, and that was sent again after the writes behind it.
     */
    private async splitCoalesced(op: PendingMutation, ticket: ScopeTicket): Promise<boolean> {
        const pieces = this.piecesOf(op, op.parts ?? [], op.rollback?.rows?.[String(op.id)] ?? null);
        try {
            await stubbornly(() => this.inTurn(() => this.changeQueue(ticket, [op.mutationId], (entries) =>
                entries.length === 0
                    ? { result: undefined }
                    : { put: [...pieces, ...this.addedSince(op, entries[0])], remove: [op.mutationId], result: undefined })));
        } catch {
            return false;
        }
        if (this.isCurrent(ticket)) this.afterQueueChange(false);
        return true;
    }

    /** Edits made to the row of a queued write, the first of them to `before`, each as a write of its own. */
    private piecesOf(op: PendingMutation, parts: AnyRow[], before: AnyRow | null, from = 0): PendingMutation[] {
        const idKey = String(op.id);
        return parts.map((part, index) => {
            const piece: PendingMutation = {
                mutationId: pieceMutationId(op.mutationId, from + index),
                collection: op.collection,
                type: "update",
                id: op.id,
                data: { ...part },
                queuedAt: op.queuedAt,
                ...(op.schemaVersion !== undefined ? { schemaVersion: op.schemaVersion } : {}),
                // The version the first edit was made against; the rest were
                // made on top of it.
                ...(from + index === 0 && op.ifMatch ? { ifMatch: op.ifMatch } : {}),
                rollback: { rows: { [idKey]: before === null ? null : { ...before } } }
            };
            if (before !== null) before = { ...before, ...part };
            return piece;
        });
    }

    /** Every row id a mutation writes to. */
    private targetsOf(op: Pick<PendingMutation, "type" | "id" | "ids" | "updates" | "data">): (string | number)[] {
        if (op.type === "createMany") {
            return ((op.data as AnyRow[] | undefined) ?? []).map((r) => r.id as string | number);
        }
        if (op.type === "updateMany") return (op.updates ?? []).map((u) => u.id);
        if (op.type === "deleteMany") return op.ids ?? [];
        return op.id === undefined ? [] : [op.id];
    }

    private touches(op: PendingMutation, slug: string, idKey: string): boolean {
        return op.collection === slug && this.idsOf(op).includes(idKey);
    }

    /** {@link targetsOf}, as the keys rows are filed under. */
    private idsOf(op: PendingMutation): string[] {
        return this.targetsOf(op).map(String);
    }

    private async drop(op: PendingMutation, ticket: ScopeTicket): Promise<void> {
        // Under the scope it was queued in: computed from the current one, a
        // replay acknowledged after a change of user dequeued a key that did
        // not exist, and the write was sent again when its user came back.
        this.sent.set(op.mutationId, { op, ticket });
        await this.dropSent(ticket);
        if (!this.isCurrent(ticket)) return;
        // No broadcast per item: draining a queue of fifty would be fifty
        // messages to every other tab. The flush announces itself once, at the end.
        this.afterQueueChange(false);
    }

    /**
     * Take what was sent, or refused, out of the queue. What the store fails to remove is
     * gone from the queue in memory, and tried again here until it is gone
     * there too: a later visit would send it once more, over whatever was
     * written since.
     */
    private dropSent(ticket: ScopeTicket): Promise<void> {
        return this.inTurn(async () => {
            const sent = [...this.sent].filter(([, of]) => of.ticket.scope === ticket.scope).map(([id]) => id);
            await this.storeNumbers(sent);
            const kept = sent.filter((id) => this.unstoredNumbers.has(id));
            if (kept.length > 0) {
                if (this.isCurrent(ticket)) this.mirror([], { remove: kept, result: undefined }, kept);
                this.dropSentLater();
            }
            const ids = sent.filter((id) => !kept.includes(id));
            if (ids.length === 0) return;
            const step: QueueStep<undefined> = { remove: ids, result: undefined };
            let added: PendingMutation[];
            try {
                added = await this.changeQueue(ticket, ids, (_entries, stored) => {
                    const put = stored.flatMap((entry) => this.addedSince(this.sent.get(entry.mutationId)?.op, entry));
                    return { put, remove: ids, result: put };
                });
            } catch {
                if (this.isCurrent(ticket)) this.mirror([], step, ids);
                this.dropSentLater();
                return;
            }
            for (const id of ids) {
                this.sent.delete(id);
                this.unmarked.delete(id);
            }
            this.sentWait = SENT_RETRY_MS;
            if (added.length === 0 || !this.isCurrent(ticket)) return;
            this.afterQueueChange();
            this.ensureReplay();
        });
    }

    /** Try once more to note the numbers these creates were answered with. */
    private async storeNumbers(ids: readonly string[]): Promise<void> {
        for (const id of ids) {
            const entries = [...this.unstoredNumbers.get(id) ?? []].map(([key, value]) => ({ key, entry: { value, cachedAt: this.now() } }));
            if (entries.length === 0) continue;
            await this.store.setCacheMany(entries).then(() => { this.unstoredNumbers.delete(id); }, () => undefined);
        }
    }

    /**
     * The edits another tab merged into a write while this one sent `op`, as
     * writes of their own in its place. It does not, once the entry says that
     * it was sent; but a browser with no room for that sends it all the same.
     */
    private addedSince(op: PendingMutation | undefined, stored: PendingMutation | undefined): PendingMutation[] {
        if (!op || !stored || (op.type !== "create" && op.type !== "update")) return [];
        const [was, is] = [op, stored].map((of) => this.withServerIds(of));
        const sent = was.data as AnyRow;
        const parts = was.parts?.length ?? 1;
        const changed = Object.entries(is.data as AnyRow)
            .filter(([column, value]) => column !== "id" && JSON.stringify(value) !== JSON.stringify(sent[column]));
        const added = op.type === "update" ? is.parts?.slice(parts) ?? [] : changed.length > 0 ? [Object.fromEntries(changed)] : [];
        const start = op.type === "create" ? {} : is.rollback?.rows?.[String(is.id)];
        return this.piecesOf(is, added, start ? { ...start, ...sent } : null, parts);
    }

    private dropSentLater(): void {
        if (this.sentTimer !== undefined || this.disposed) return;
        this.sentTimer = setTimeout(() => {
            this.sentTimer = undefined;
            const scopes = new Map([...this.sent.values()].map(({ ticket }) => [ticket.scope, ticket]));
            for (const ticket of scopes.values()) {
                const late = [...this.sent.values()].filter((of) => of.ticket.scope === ticket.scope).map(({ op }) => op);
                void this.dropSent(ticket).then(() => {
                    // Another tab's message may have had it read back in the meantime.
                    if (this.isCurrent(ticket)) this.afterQueueChange(false);
                    // The other tabs read it as queued until now, and put it on
                    // top of all the server said of its rows since.
                    const slugs = late.filter(({ mutationId }) => !this.sent.has(mutationId)).map(({ collection }) => collection);
                    if (slugs.length === 0) return;
                    this.broadcast({ type: "queue" }, ticket.scope);
                    this.broadcast({ type: "rows", slugs: [...new Set(slugs)], undone: true }, ticket.scope);
                });
            }
        }, this.sentWait);
        unref(this.sentTimer);
        this.sentWait = Math.min(this.sentWait * 2, MAX_SENT_RETRY_MS);
    }

    /** Replay uses unwrapped clients: a failure must never re-enqueue itself. */
    private innerFor(slug: string): SDKTableClient<AnyRow> {
        let inner = this.inners.get(slug);
        if (!inner) {
            inner = this.createInner(slug);
            this.inners.set(slug, inner);
        }
        return inner;
    }

    /**
     * Two tabs replaying the same queue would each send every mutation. The
     * lock keeps its name from before the rename, with the database it guards:
     * a tab on an older build takes this same one.
     */
    private withLock<T>(fn: () => Promise<T>): Promise<T> {
        return this.withWebLock(`rebase-offline-sync:${this.scope}`, fn, () => this.withLeaseFallback(fn));
    }

    /** Run `fn` under a Web Lock, or `otherwise` in a browser that has none or denies it. */
    private async withWebLock<T>(name: string, fn: () => Promise<T>, otherwise: () => Promise<T>): Promise<T> {
        const locks = (globalThis as { navigator?: { locks?: LockManager } }).navigator?.locks;
        if (!locks?.request) return otherwise();
        // The request settles with the callback's own outcome, so a failure
        // of the work and a refusal of the lock look the same from here. Only
        // the refusal may fall back: a replay that had started and thrown was
        // run a second time with no lock held, alongside whichever tab was
        // waiting for it.
        let started = false;
        try {
            return await locks.request(name, () => {
                started = true;
                return fn();
            }) as T;
        } catch (error) {
            if (started) throw error;
            // A browser that denies the lock (or a policy that blocks it) must
            // not stop the queue from draining at all.
            return otherwise();
        }
    }

    /**
     * Serialise replay across tabs without Web Locks — see `offline-lease.ts`.
     * Where there is no `localStorage` either (a worker), there is no other
     * tab sharing this queue through it to guard against.
     */
    private withLeaseFallback<T>(fn: () => Promise<T>): Promise<T> {
        const storage = browserLeaseStorage();
        if (!storage) return fn();
        return withStorageLease(storage, `rebase-offline-sync:${this.scope}`, this.tabId, fn);
    }

    // ─── Cross-tab ───────────────────────────────────────────────────────────

    private broadcast(
        message: { type: "rows"; slugs: string[]; undone?: true } | { type: "queue" } | { type: "sent"; marks: SentMark[] }
            | { type: "renumbered"; moved: RenumberedRow },
        scope = this.scope
    ): void {
        if (!this.channel) return;
        try {
            // A write made after `close()` is still queued, for whoever is left to send.
            const channel = this.disposed ? new BroadcastChannel(CHANNEL_NAME) : this.channel;
            channel.postMessage({ ...message, scope, sender: this.tabId, at: this.now() });
            if (this.disposed) channel.close();
        } catch {
            // Structured-clone failures here would only cost cross-tab freshness.
        }
    }

    private onBroadcast(message: unknown): void {
        if (this.disposed || !message || typeof message !== "object") return;
        const msg = message as { type?: string; scope?: string; sender?: string; slugs?: string[]; undone?: boolean; at?: number; marks?: SentMark[]; moved?: RenumberedRow };
        // Held, this tab is nobody's yet: there is nothing in memory to keep fresh.
        if (this.scopeHold || msg.sender === this.tabId || msg.scope !== this.scope) return;
        if (msg.type === "rows") {
            for (const slug of msg.slugs ?? []) {
                void this.reloadCollection(slug, msg.at).then(() => { if (msg.undone) this.askAgain(slug); });
            }
        } else if (msg.type === "queue") {
            void this.reloadQueue().then((read) => { if (!read) this.reloadLater(EVERY_TABLE); });
        } else if (msg.type === "sent") {
            for (const { mutationId, sent } of msg.marks ?? []) this.unmarked.set(mutationId, sent);
            this.queue = this.queue.map((op) => this.withMark(op));
        } else if (msg.type === "renumbered" && msg.moved) {
            this.noteRenumbered(msg.moved);
            this.moveRow(msg.moved);
        }
    }

    /**
     * Read what another tab wrote again when the browser failed to: the tab says
     * so once. What it had undone or renumbered stayed on screen here.
     */
    private reloadLater(slug: string, writtenAt?: number): void {
        this.unread.set(slug, writtenAt);
        if (this.reloadTimer !== undefined || this.disposed) return;
        this.reloadTimer = setTimeout(() => {
            this.reloadTimer = undefined;
            const unread = [...this.unread];
            this.unread.clear();
            void Promise.all(unread.map(([table, at]) => table === EVERY_TABLE
                ? this.reloadQueue().then((read) => { if (!read) this.reloadLater(table); })
                : this.reloadCollection(table, at)
            )).then(() => { if (this.unread.size === 0) this.reloadWait = SENT_RETRY_MS; });
        }, this.reloadWait);
        unref(this.reloadTimer);
        this.reloadWait = Math.min(this.reloadWait * 2, MAX_SENT_RETRY_MS);
    }

    /**
     * Send what another tab queued if it does not do so itself. It has every
     * reason to, and is left the time; but closed before it could, it left the
     * write with nothing to send it for as long as this tab stayed online.
     */
    private watchOthersQueue(): void {
        if (!this.autoSync || this.disposed || this.othersQueueTimer !== undefined || this.queue.length === 0) return;
        this.othersQueueTimer = setTimeout(() => {
            this.othersQueueTimer = undefined;
            void this.resume();
        }, OTHERS_QUEUE_WAIT_MS);
        unref(this.othersQueueTimer);
    }

    /** Re-read one table from the store, replacing what is in memory. `writtenAt` is when the other tab wrote to it. */
    private async reloadCollection(slug: string, writtenAt?: number): Promise<void> {
        const state = this.collections.get(slug);
        if (!state?.loaded || this.scopeHold) return; // never loaded here — nothing to keep fresh
        const queueRead = await this.reloadQueue();
        const scope = this.scope;
        const asOf = this.tick();
        const stored = await Promise.all([
            stubbornly(() => this.store.listCacheEntries(`${scope}|row|${slug}|`)),
            stubbornly(() => this.store.listCacheEntries(`${scope}|q|${slug}|`)),
            stubbornly(() => this.store.listCache(`${scope}|abs|${slug}|`)),
            this.readConfirmed(scope, slug),
            this.loadRenumberedRows(this.currentTicket())
        ]).catch(() => undefined);
        // Could not be read: what this tab holds is better than nothing at all.
        if (!stored || !queueRead) this.reloadLater(slug, writtenAt);
        if (!stored) return;
        const [rows, snapshots, absent, confirmed] = stored;
        if (this.scope !== scope || this.collections.get(slug) !== state) return;
        const next = new Map<string, RowEntry>();
        for (const [key, stored] of this.withQueuedWrites(slug, rows)) {
            const existing = state.rows.get(key);
            // Keep the previous revision when nothing actually changed, so a
            // cross-tab ping does not re-render every observer.
            const unchanged = existing && JSON.stringify(existing.row) === JSON.stringify(stored.row);
            next.set(key, { ...stored, rev: unchanged ? existing.rev : ++this.revCounter, created: this.isLocallyCreated(slug, key) });
        }
        const gone = new Set(absent.map((entry) => entry.key.slice(`${scope}|abs|${slug}|`.length)));
        const pages = new Map<string, QuerySnapshot>();
        for (const entry of oldestFirst(snapshots)) {
            const key = entry.key.slice(`${scope}|q|${slug}|`.length);
            if (entry.value) pages.set(key, this.placed(readSnapshot(entry.value)));
        }
        // What this tab has heard since the store was read is not in it.
        for (const [key, news] of state.news) {
            if (news.asOf <= asOf) continue;
            const held = state.rows.get(key);
            if (held) next.set(key, held);
            else next.delete(key);
            if (state.absent.has(key)) gone.add(key);
            else gone.delete(key);
        }
        for (const [key, writes] of state.confirmed) if (writes[writes.length - 1].asOf > asOf) confirmed.set(key, writes);
        for (const [key, heard] of state.answersAsOf) {
            const held = state.snapshots.get(key);
            if (heard > asOf && held) pages.set(key, held);
        }
        // Evicted by a tab that shows something else, not deleted; one that
        // cleared the store left no page at all.
        if (pages.size > 0) {
            const shown = this.onScreen(slug);
            for (const key of shown.queries) {
                const held = state.snapshots.get(key);
                if (held && !pages.has(key)) pages.set(key, held);
            }
            for (const key of shown.rows) {
                const held = state.rows.get(key);
                // One created here that is queued no longer was refused, or deleted.
                if (held && !held.created && !next.has(key) && !gone.has(key) && !this.hasPending(slug, key)) next.set(key, held);
            }
        }
        // And what the other tab has is news to the reads this one is waiting
        // for, though what it stored may be older than what this one just heard.
        const time = this.now();
        let inDoubt = this.isStraddled(state, writtenAt);
        const changed = new Map<string, AnyRow | undefined>();
        for (const [key, { row, rev }] of next) {
            const held = state.rows.get(key);
            if (held?.rev === rev) continue;
            if (this.isInDoubt(state, key, { frame: "another tab" }) && (held ? contradicts(held.row, row) : state.absent.has(key))) inDoubt = true;
            this.noteRow(state, key, { asOf, time });
            if (!this.hasPending(slug, key)) changed.set(key, row);
        }
        for (const key of gone) {
            if (state.absent.has(key)) continue;
            this.noteRow(state, key, { asOf, time });
            changed.set(key, undefined);
        }
        state.rows = next;
        state.snapshots = pages;
        state.absent = gone;
        state.confirmed = confirmed;
        // A read the other tab made, which realtime may say nothing of either.
        this.confirmAgainstFrames(slug, changed);
        for (const [key, page] of pages) {
            if (state.frames.has(key)) this.confirmAgainstFrames(slug, changed, { key, page: this.shownOf(slug, key, page), stored: true });
        }
        if (inDoubt) this.askAgain(slug);
        this.notifyCollection(slug, false);
    }

    /**
     * Whether an answer that may be from before another tab's write at `at`
     * came after it, and went over it in the store both tabs keep.
     */
    private isStraddled({ news }: CollectionState, at: number | undefined): boolean {
        if (at === undefined) return false;
        return [...news.values()].some(({ asOf, time, frame }) => time >= at && (frame !== undefined || asOf <= at));
    }

    /** Answers whether the queue could be read. */
    private reloadQueue(): Promise<boolean> {
        return this.inTurn(async () => {
            if (this.scopeHold) return true;
            const scope = this.scope;
            const queue = await this.readQueue(`${scope}|`).then((stored) => this.notSent(stored), () => undefined);
            if (!queue || this.scope !== scope) return queue !== undefined;
            // Created by another tab since: under which ids has to be known
            // before anything asks the server about those rows.
            const left = new Set(queue.map((op) => op.mutationId));
            if (this.queue.some((op) => !left.has(op.mutationId) && mintedIdsOf(op).length > 0)) {
                await this.loadRenumberedRows(this.currentTicket());
                if (this.scope !== scope) return true;
            }
            const resized = queue.length !== this.currentStatus.pending;
            const held = new Set(this.queue.map((op) => op.mutationId));
            this.queue = queue;
            if (resized) this.afterQueueChange(false);
            // However it was found out about.
            if (queue.length !== held.size || queue.some((op) => !held.has(op.mutationId))) this.watchOthersQueue();
            return true;
        });
    }

    // ─── Notifications ───────────────────────────────────────────────────────

    private afterQueueChange(broadcast = true): void {
        this.patchStatus({ pending: this.queue.length });
        for (const check of [...this.followers]) check();
        this.notifyQueue();
        if (broadcast) this.broadcast({ type: "queue" });
    }

    private notifyQueue(): void {
        for (const listener of this.queueListeners) callSafely(() => listener(this.queue.length));
    }

    private patchStatus(patch: Partial<OfflineStatus>): void {
        let changed = false;
        for (const [key, value] of Object.entries(patch) as [keyof OfflineStatus, never][]) {
            if (this.currentStatus[key] !== value) {
                this.currentStatus[key] = value;
                changed = true;
            }
        }
        if (!changed) return;
        const snapshot = { ...this.currentStatus };
        for (const listener of this.statusListeners) callSafely(() => listener(snapshot));
    }

    // ─── Store keys and access ───────────────────────────────────────────────

    private countKey(slug: string, params?: FindParams): string {
        return `${this.scope}|count|${slug}|${buildQueryString(params)}`;
    }

    private rowKey(slug: string, id: string | number): string {
        return `${this.scope}|row|${slug}|${String(id)}`;
    }

    private confirmedKey(slug: string, id: string | number): string {
        return `${this.scope}|w|${slug}|${String(id)}`;
    }

    private absentKey(slug: string, id: string | number): string {
        return `${this.scope}|abs|${slug}|${String(id)}`;
    }

    /** Queue a write in the store, its rows encoded as the cache's are. */
    private persistMutation(key: string, op: PendingMutation): Promise<void> {
        return this.store.enqueue(key, dehydrateMutation(op));
    }

    /** The store's queue under `prefix`, its rows revived, in the order it replays in. */
    private async readQueue(prefix: string): Promise<PendingMutation[]> {
        return (await this.store.listQueue(prefix)).map((op) => this.withMark(hydrateMutation(op))).sort(byMutationId);
    }

    private async readCache<T>(key: string): Promise<T | undefined> {
        try {
            const entry = await this.store.getCache(key);
            return entry?.value as T | undefined;
        } catch {
            // A broken cache read must degrade to "no cache", never break the app.
            return undefined;
        }
    }

    private async writeCache(key: string, value: unknown, cachedAt = this.now()): Promise<void> {
        try {
            await this.store.setCache(key, { value, cachedAt });
        } catch {
            // Quota errors and private-browsing restrictions must not fail the
            // read or write that got us here.
        }
    }

    private async deleteCache(keys: string[]): Promise<void> {
        try {
            await this.store.deleteCache(keys);
        } catch {
            // Same rationale as writeCache.
        }
    }
}
