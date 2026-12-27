/**
 * Persistence backends for the SDK's offline support.
 *
 * The store is a dumb, namespaced key/value surface with two areas: a read
 * cache (normalized rows, query snapshots and sync bookkeeping) and a mutation
 * queue (local writes waiting to reach the server). All structure — per-user
 * prefixes, the `row|`/`q|`/`meta|` namespaces, mutation ordering — is owned by
 * the {@link OfflineManager}; the store only promises that a prefix listing
 * comes back in lexicographic key order, which is what makes the queue a FIFO.
 *
 * Two implementations ship with the SDK:
 * - {@link IndexedDBOfflineStore} — the browser default; survives reloads.
 * - {@link MemoryOfflineStore} — the fallback everywhere IndexedDB does not
 *   exist (Node, React Native, tests); survives only the process.
 *
 * Environments with neither (React Native + AsyncStorage, Electron main, …)
 * implement this interface and pass it via `offline.store`.
 */

/** A cached value plus the moment it was written, for LRU eviction. */
export interface OfflineCacheEntry {
    value: unknown;
    cachedAt: number;
}

/** A cache entry with its key, as returned by prefix listings. */
export interface OfflineCacheRecord extends OfflineCacheEntry {
    key: string;
}

/**
 * What a mutation has to put back if the server rejects it.
 *
 * @outsidePromise How the queue replays a write.
 */
export interface MutationRollback {
    /**
     * The rows as they were locally *before* this mutation was applied, keyed
     * by id. A `null` value means "the row did not exist" — restoring it is a
     * delete, not a write.
     */
    rows: Record<string, Record<string, unknown> | null>;
}

/**
 * A local write waiting to be replayed against the server.
 *
 * `mutationId` orders the queue globally (not per collection): a create in one
 * collection may be the parent a later insert in another references, so replay
 * must preserve the order the app issued the writes in. It is lexicographically
 * time-ordered and carries a random suffix, so two browser tabs writing in the
 * same millisecond produce distinct, still-roughly-ordered ids instead of
 * silently overwriting each other's queue entry.
 *
 * An `OfflineStore` keeps an entry whole, the members it does not know
 * included, and hands it back as it was.
 */
export interface PendingMutation {
    /** Unique, lexicographically sortable identity — also the queue key suffix. */
    mutationId: string;
    collection: string;
    type: "create" | "createMany" | "update" | "updateMany" | "delete" | "deleteMany";
    /** Target row id for update/delete, and the (client-generated) id of an offline create. */
    id?: string | number;
    /** Target row ids for `deleteMany`. */
    ids?: (string | number)[];
    /** `{ id, data }` entries for `updateMany`. */
    updates?: { id: string | number; data: Record<string, unknown> }[];
    /**
     * True when the SDK minted this create's id itself. Only such creates may
     * cancel out against a later offline delete: a freshly generated UUID
     * cannot name a row the server already has, while a caller-supplied id
     * can — and there the delete must still replay to remove the server row.
     * @outsidePromise How the queue replays a write.
     */
    generatedId?: boolean;
    /**
     * For a `createMany`: the ids in it the SDK minted, as `generatedId` says of
     * a create's one. Absent on entries queued up to 0.43.
     * @outsidePromise How the queue replays a write.
     */
    mintedIds?: (string | number)[];
    /** The payload: a row for create/update, an array of rows for createMany. */
    data?: Record<string, unknown> | Record<string, unknown>[];
    /**
     * For an `update` that consecutive edits were coalesced into: each edit,
     * in the order the app made them. `data` is their merge, and is what is
     * sent. Kept so a refusal of the merge over one field can be told apart
     * from a refusal of the rest: the merge is split back into these and each
     * replayed on its own, so only the edit the server refuses is undone.
     * @outsidePromise How the queue replays a write.
     */
    parts?: Record<string, unknown>[];
    upsert?: boolean;
    /**
     * The request as it was already sent once, for a write tried online
     * that failed on the network before it was queued. Nothing says whether
     * it reached the server — only the answer may have been lost — so replay
     * keeps its key. For a create, sent with the rows as queued (their minted
     * ids, which later offline writes may reference), the server either takes
     * them, or, having committed the first attempt, refuses the key as held
     * for a different request, and this request is sent again for its stored
     * answer. Replaying under a fresh key wrote the rows a second time.
     *
     * An `update`, `delete`, `updateMany` or `deleteMany` carries only the key:
     * its queued request is the one it sent, since nothing is merged into an op
     * that has `sent`.
     *
     * A queued create or update is marked too, before its first replay goes
     * out, for the same reason: from then on the server may hold it.
     * @outsidePromise How the queue replays a write.
     */
    sent?: {
        idempotencyKey: string;
        /** `create`: the row it was called with; `createMany`: the rows. */
        data?: Record<string, unknown> | Record<string, unknown>[];
        /** `create`: the `id` argument it was called with. */
        id?: string | number;
        /** `createMany`: the conflict target the batch was sent with. */
        onConflict?: readonly string[];
        /**
         * A `create` replayed folded into a `replayBatchSize` run: that run's
         * key. While the run is still whole in the queue it is sent again as
         * that same request; otherwise each member replays alone, under its
         * own key.
         */
        run?: string;
    };
    queuedAt: number;
    /**
     * The layout this entry was written in — {@link QUEUE_SCHEMA_VERSION} at
     * the time. Absent on entries from before it was stamped, which are
     * version 1. An entry from a newer layout is never replayed by an older
     * client: it waits for a client that can read it.
     * @outsidePromise How the queue replays a write.
     */
    schemaVersion?: number;
    /** How many times replay has been attempted (diagnostics for a stuck queue). */
    attempts?: number;
    /** The last replay failure's message, when there was one. */
    lastError?: string;
    /**
     * Since when the server answers that it does not serve the table, when that was its last answer.
     * @outsidePromise How the queue replays a write.
     */
    unservedSince?: number;
    /**
     * Local state to restore if the server rejects this mutation.
     * @outsidePromise How the queue replays a write.
     */
    rollback?: MutationRollback;
    /**
     * An `update`'s precondition: the version of the row its edit was made
     * against, sent as `If-Match` on replay. Set only on a client with
     * `offline.onConflict`, and only when that version is known — see
     * `OfflineConfig.onConflict`.
     */
    ifMatch?: string;
}

/**
 * The layout of a {@link PendingMutation} this SDK writes and can replay.
 * Bump it with any change an older client would misread, so that client stops
 * at the entry instead of replaying it blindly — and convert the entries of
 * the older layouts as they are read (`offline-codec` `hydrateMutation`), so
 * a user's unsynced writes are neither lost nor replayed in a shape the
 * server no longer takes.
 *
 * - 1: payloads as handed to the client, the admin's view-model classes
 *   tagged by `__type` (`{ __type: "relation", id }`, `GeoPoint`, `Vector`,
 *   `reference`).
 * - 2: payloads are wire values only — what the REST API documents. A
 *   layout-1 entry is converted to them on read.
 */
export const QUEUE_SCHEMA_VERSION = 2;

export interface OfflineStore {
    getCache(key: string): Promise<OfflineCacheEntry | undefined>;
    setCache(key: string, entry: OfflineCacheEntry): Promise<void>;
    /** Write many entries at once — one transaction where the backend has them. */
    setCacheMany(entries: { key: string; entry: OfflineCacheEntry }[]): Promise<void>;
    deleteCache(keys: string[]): Promise<void>;
    /** Every cache key starting with `prefix`, with its write time (for eviction). */
    listCache(prefix: string): Promise<{ key: string; cachedAt: number }[]>;
    /** As {@link listCache}, but with the values — the local query engine's input. */
    listCacheEntries(prefix: string): Promise<OfflineCacheRecord[]>;

    enqueue(key: string, mutation: PendingMutation): Promise<void>;
    dequeue(key: string): Promise<void>;
    /** Queued mutations whose key starts with `prefix`, in lexicographic key order. */
    listQueue(prefix: string): Promise<PendingMutation[]>;

    /** Remove every cache entry and queued mutation whose key starts with `prefix`. */
    clear(prefix: string): Promise<void>;
}

// ─── Mutation ids ────────────────────────────────────────────────────────────

/**
 * Monotonic within a tab, unique across tabs, and sortable as a plain string:
 * `<ms base36, padded>-<counter>-<random>`. The padding is what keeps
 * lexicographic order equal to chronological order, and the random suffix is
 * what stops two tabs from writing the same queue key in the same millisecond
 * — which would silently drop one of the two writes.
 */
let mutationCounter = 0;
export function createMutationId(now: number = Date.now()): string {
    const time = now.toString(36).padStart(10, "0");
    const counter = (mutationCounter = (mutationCounter + 1) % 1_679_616).toString(36).padStart(4, "0");
    const random = Math.random().toString(36).slice(2, 10).padStart(8, "0");
    return `${time}-${counter}-${random}`;
}

/** The last value of a mutation id's counter. */
const LAST_COUNT = "zzzz";

/**
 * An id for a write made after the one `last` names: {@link createMutationId}'s
 * when that already sorts after it.
 *
 * The clock alone does not say so. It steps back when the device corrects it,
 * and each tab counts on its own, so of two writes in one millisecond the later
 * one can draw the smaller number. Either way the newer write replayed first
 * and the older one then overwrote it.
 */
export function createMutationIdAfter(last: string | undefined, now?: number): string {
    const id = createMutationId(now);
    if (last === undefined || compareMutationIds(id, last) > 0) return id;
    const [merged] = last.split(":");
    const parts = /^([0-9a-z]{10})-([0-9a-z]{4})-/.exec(merged);
    // Not an id of this module's making, so nothing to count on from: sorted
    // after it, and after the pieces it may have been split into.
    if (!parts) return `${merged}~${id}`;
    const [, time, count] = parts;
    const random = id.slice(-8);
    return count === LAST_COUNT
        ? `${(parseInt(time, 36) + 1).toString(36).padStart(10, "0")}-0000-${random}`
        : `${time}-${(parseInt(count, 36) + 1).toString(36).padStart(4, "0")}-${random}`;
}

/**
 * The id of the `index`th edit a merged write is split back into — see
 * `splitCoalesced`. After the merged write's own, before the next write's.
 */
export function pieceMutationId(merged: string, index: number): string {
    return `${merged}:${String(index).padStart(6, "0")}`;
}

/** Whether this write is one edit of a merged write that was split. */
export function isPieceMutationId(mutationId: string): boolean {
    return mutationId.includes(":");
}

/**
 * The order writes were made in, by their ids.
 *
 * The string order, but for the pieces of a split write: up to 0.43 their
 * index was not padded, so in the store's order the eleventh edit
 * (`…:10`) comes before the third (`…:2`). They are put in order by number.
 */
export function compareMutationIds(a: string, b: string): number {
    const left = a.split(":");
    const right = b.split(":");
    for (let i = 0; i < Math.max(left.length, right.length); i++) {
        if (left[i] === undefined) return -1;
        if (right[i] === undefined) return 1;
        const order = i === 0 ? 0 : Number(left[i]) - Number(right[i]);
        if (order) return order;
        if (left[i] !== right[i]) return left[i] < right[i] ? -1 : 1;
    }
    return 0;
}

// ─── Changing a shared queue ─────────────────────────────────────────────────

/** What one step does to the queue — see {@link SharedQueue.changeQueue}. */
export interface QueueChange<T> {
    put?: { key: string; mutation: PendingMutation }[];
    /** Keys, not mutation ids. */
    remove?: string[];
    result: T;
}

/**
 * A queue several tabs write to.
 *
 * Whether an edit may join the write queued before it, or a delete cancel one
 * out, depends on whether that write has been sent, and the tab sending it is
 * often another. Read, decided and written as separate steps, the answer was
 * out of date by the time it was acted on, and the edit joined a request that
 * had already left.
 */
export interface SharedQueue {
    /**
     * Read the entries under `prefix`, in key order (or only those under
     * `keys`, leaving out what is not there), and write what `decide` makes of
     * them, as one step that no other tab's can come between.
     *
     * An entry `known` answers for is not read again, only checked to be there
     * still, and goes to `decide` as it is. The last one is always read: it is
     * the one a tab adding a write may find sent, or merged into, by another.
     */
    changeQueue<T>(
        prefix: string,
        keys: readonly string[] | undefined,
        decide: (entries: PendingMutation[]) => QueueChange<T>,
        known?: (key: string) => PendingMutation | undefined
    ): Promise<T>;
}

// ─── Memory ──────────────────────────────────────────────────────────────────

/**
 * In-memory store: the default outside the browser and the workhorse of the
 * test suite. Values are deep-copied on the way in and out so a caller
 * mutating a returned row cannot silently edit the "persisted" copy — the
 * IndexedDB implementation gets the same guarantee for free from structured
 * cloning, and the two must not differ in aliasing behaviour.
 *
 * It has {@link SharedQueue.changeQueue} too, and does not say `implements
 * SharedQueue`: the method is an internal one, so the published declaration of
 * this class is without it, and the clause was an error in every project that
 * checks its libraries.
 */
export class MemoryOfflineStore implements OfflineStore {
    private cache = new Map<string, OfflineCacheEntry>();
    private queue = new Map<string, PendingMutation>();

    async getCache(key: string): Promise<OfflineCacheEntry | undefined> {
        const entry = this.cache.get(key);
        return entry ? structuredClone(entry) : undefined;
    }

    async setCache(key: string, entry: OfflineCacheEntry): Promise<void> {
        this.cache.set(key, structuredClone(entry));
    }

    async setCacheMany(entries: { key: string; entry: OfflineCacheEntry }[]): Promise<void> {
        for (const { key, entry } of entries) this.cache.set(key, structuredClone(entry));
    }

    async deleteCache(keys: string[]): Promise<void> {
        for (const key of keys) this.cache.delete(key);
    }

    async listCache(prefix: string): Promise<{ key: string; cachedAt: number }[]> {
        const out: { key: string; cachedAt: number }[] = [];
        for (const [key, entry] of this.cache) {
            if (key.startsWith(prefix)) out.push({ key, cachedAt: entry.cachedAt });
        }
        return out;
    }

    async listCacheEntries(prefix: string): Promise<OfflineCacheRecord[]> {
        const out: OfflineCacheRecord[] = [];
        for (const [key, entry] of this.cache) {
            if (key.startsWith(prefix)) out.push({ key, ...structuredClone(entry) });
        }
        out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
        return out;
    }

    async enqueue(key: string, mutation: PendingMutation): Promise<void> {
        this.queue.set(key, structuredClone(mutation));
    }

    async dequeue(key: string): Promise<void> {
        this.queue.delete(key);
    }

    async listQueue(prefix: string): Promise<PendingMutation[]> {
        return [...this.queue.entries()]
            .filter(([key]) => key.startsWith(prefix))
            .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
            .map(([, mutation]) => structuredClone(mutation));
    }

    /** @internal */
    async changeQueue<T>(
        prefix: string,
        keys: readonly string[] | undefined,
        decide: (entries: PendingMutation[]) => QueueChange<T>,
        known?: (key: string) => PendingMutation | undefined
    ): Promise<T> {
        const read = keys ?? [...this.queue.keys()].filter((key) => key.startsWith(prefix)).sort();
        const entries = read.flatMap((key, i) => {
            const held = i < read.length - 1 ? known?.(key) : undefined;
            const entry = this.queue.get(key);
            return entry ? [held ?? structuredClone(entry)] : [];
        });
        const { put = [], remove = [], result } = decide(entries);
        for (const { key, mutation } of put) this.queue.set(key, structuredClone(mutation));
        for (const key of remove) this.queue.delete(key);
        return result;
    }

    async clear(prefix: string): Promise<void> {
        for (const key of [...this.cache.keys()]) {
            if (key.startsWith(prefix)) this.cache.delete(key);
        }
        for (const key of [...this.queue.keys()]) {
            if (key.startsWith(prefix)) this.queue.delete(key);
        }
    }
}

// ─── IndexedDB ───────────────────────────────────────────────────────────────

/** Past this many queued writes to read one by one, all of them are read at once. */
const MAX_SINGLE_READS = 50;

/**
 * The database's name, frozen from before the rename to Corabase: it holds
 * the writes queued while offline, and a tab still running an older build
 * reads and syncs that same queue. A database under a new name would strand
 * those writes, or have two tabs replay them.
 */
const IDB_NAME = "rebase-offline";
/**
 * The layout of the database, bumped whenever a store's contents change shape.
 *
 * - v2 introduced the normalized row cache and string mutation ids. A v1
 *   database holds whole-response blobs under keys this version cannot read
 *   and queue entries ordered by a numeric `seq` this version no longer
 *   writes, so the upgrade drops both stores rather than trying to translate
 *   them. Offline support had not shipped in a release when v2 landed, so
 *   nothing in the wild loses a queued write to this.
 * - v3: cached rows are the server's wire rows. A v2 cache holds rows the
 *   previous SDK wrote with the admin's value classes tagged in
 *   (`{ __type: "GeoPoint" }`, `{ __type: "relation" }`, …), which nothing
 *   revives any more — rendered, they would show the tags. Cached rows are a
 *   copy of what the server serves, so the upgrade drops the cache and the
 *   next read fetches them again. The queue is kept: its entries carry their
 *   own layout (`QUEUE_SCHEMA_VERSION`) and older ones are converted when read.
 */
const IDB_VERSION = 3;
const CACHE_STORE = "cache";
const QUEUE_STORE = "queue";

/** The exclusive upper bound of an IDBKeyRange covering every key under `prefix`. */
function prefixRange(prefix: string): IDBKeyRange {
    return IDBKeyRange.bound(prefix, prefix + "￿", false, false);
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("IndexedDB request failed"));
    });
}

/** A `DOMException` by its name, whichever realm it comes from. */
function isNamed(error: unknown, name: string): boolean {
    return typeof error === "object" && error !== null && "name" in error && error.name === name;
}

/** How long the browser has to open the database. WebKit is known to never answer, and every call waited with it. */
const OPEN_WAIT_MS = 5_000;

/**
 * `opening`, or `undefined` when it does not settle in time. Waited in two
 * halves: a page frozen in the background finds one timer due as it wakes,
 * before the answer that came meanwhile is handed to it.
 */
async function answered<T>(opening: Promise<T>): Promise<T | undefined> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const half = () => new Promise<undefined>((resolve) => { timer = setTimeout(() => resolve(undefined), OPEN_WAIT_MS / 2); });
    try {
        return await Promise.race([opening, half().then(half)]);
    } finally {
        clearTimeout(timer);
    }
}

/** Resolve when the whole transaction commits, not just when the last request returns. */
function transactionDone(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        // Not its `error` event: the transaction has no error to tell before it
        // is over, so an app was never told that it is out of room.
        tx.onabort = () => reject(tx.error ?? new Error("IndexedDB transaction failed"));
    });
}

/** What a page holds of the queue in memory, for {@link keepQueue}. */
type HeldQueue = () => { key: string; mutation: PendingMutation }[];
const heldQueues = new WeakMap<IndexedDBOfflineStore, HeldQueue>();

/**
 * Put `held` back whenever the database is found to be gone under an open page:
 * site data cleared, evicted to make room, or WebKit's database process gone,
 * which takes a private window's data with it. The writes queued before were
 * otherwise taken for sent by another tab, and forgotten without a word.
 */
export function keepQueue(store: OfflineStore, held: HeldQueue): void {
    if (store instanceof IndexedDBOfflineStore) heldQueues.set(store, held);
}

/**
 * IndexedDB-backed store — the browser default, so cached rows and queued
 * writes survive a reload or a browser restart. Everything lives in one
 * database with two object stores; keys are the manager's full prefixed
 * strings, so multiple users (scopes) share the database without ever
 * sharing entries.
 */
export class IndexedDBOfflineStore implements OfflineStore, SharedQueue {
    private dbPromise?: Promise<IDBDatabase>;
    /** The connection {@link dbPromise} opened, once it has. */
    private connection?: IDBDatabase;
    /** Has this page had the database open? It is not new then, however empty. */
    private opened = false;
    /**
     * Where everything goes once the database turns out to belong to a newer
     * version of the SDK — see {@link backend}.
     */
    private fallback?: MemoryOfflineStore;

    /**
     * The database, or the in-memory stand-in when it cannot be opened at
     * this version.
     *
     * A tab still running an older build (a stale tab, a rolled-back deploy)
     * that opens a database a newer build upgraded gets a `VersionError` —
     * and every read and every write after it failed with an opaque
     * IndexedDB rejection, so the app went down instead of degrading. It now
     * works in memory for the life of the page, says so once, and leaves the
     * newer build's data alone.
     */
    private async backend(): Promise<IDBDatabase | MemoryOfflineStore> {
        if (this.fallback) return this.fallback;
        try {
            const db = this.connection ? await this.open() : await answered(this.open());
            if (db) return db;
            // Nobody else has what this page holds of the queue: the database
            // was open here before, and is not to be had now.
            return this.inMemory(
                "The browser does not open the offline database on this device. This page keeps its offline data in " +
                "memory only: what is queued is lost when the page is closed. Reload to try again.",
                this.opened ? heldQueues.get(this)?.() : undefined
            );
        } catch (error) {
            if (!isNamed(error, "VersionError")) throw error;
            return this.inMemory(
                "The offline database on this device was written by a newer version of the " +
                "SDK. This page keeps its offline data in memory only, and leaves that database untouched; " +
                "reload to pick up the newer version."
            );
        }
    }

    /**
     * Work in memory for the life of the page, starting from `queue`, and say
     * why once. Filled in one go: a queue read half filled looks half sent.
     */
    private inMemory(why: string, queue: ReturnType<HeldQueue> = []): MemoryOfflineStore {
        if (!this.fallback) {
            console.warn(`[corabase offline] ${why}`);
            this.fallback = new MemoryOfflineStore();
            for (const { key, mutation } of queue) void this.fallback.enqueue(key, mutation);
        }
        return this.fallback;
    }

    private open(): Promise<IDBDatabase> {
        if (!this.dbPromise) {
            this.dbPromise = new Promise((resolve, reject) => {
                const request = indexedDB.open(IDB_NAME, IDB_VERSION);
                request.onupgradeneeded = (event) => {
                    const db = request.result;
                    // A v1 database speaks a key layout this version cannot
                    // read; keeping it would surface as corrupt cache entries
                    // and un-replayable mutations. Start clean instead.
                    if (event.oldVersion > 0 && event.oldVersion < 2) {
                        if (db.objectStoreNames.contains(CACHE_STORE)) db.deleteObjectStore(CACHE_STORE);
                        if (db.objectStoreNames.contains(QUEUE_STORE)) db.deleteObjectStore(QUEUE_STORE);
                    }
                    // A v2 cache holds rows in the previous SDK's layout (see
                    // IDB_VERSION). They can be read again; the queue cannot.
                    if (event.oldVersion === 2 && db.objectStoreNames.contains(CACHE_STORE)) {
                        db.deleteObjectStore(CACHE_STORE);
                    }
                    if (!db.objectStoreNames.contains(CACHE_STORE)) db.createObjectStore(CACHE_STORE);
                    if (!db.objectStoreNames.contains(QUEUE_STORE)) db.createObjectStore(QUEUE_STORE);
                    if (event.oldVersion === 0 && this.opened) {
                        const queue = request.transaction?.objectStore(QUEUE_STORE);
                        for (const { key, mutation } of heldQueues.get(this)?.() ?? []) queue?.put(mutation, key);
                    }
                };
                request.onsuccess = () => {
                    const db = request.result;
                    // Answered after all, to a page that works in memory now.
                    if (this.fallback) {
                        db.close();
                        return;
                    }
                    // Another tab asking for a newer version needs this
                    // connection out of the way, or its upgrade blocks forever.
                    db.onversionchange = () => {
                        db.close();
                        this.forget(db);
                    };
                    // Closed by the browser: site data cleared, or the storage
                    // under it failed. The next call opens it again.
                    db.onclose = () => this.forget(db);
                    this.connection = db;
                    this.opened = true;
                    resolve(db);
                };
                // Reset so a transient failure (private browsing quota, a
                // version race with another tab) can be retried instead of
                // poisoning every later call with the same rejection.
                request.onerror = () => {
                    this.dbPromise = undefined;
                    reject(request.error ?? new Error("Failed to open IndexedDB"));
                };
                request.onblocked = () => {
                    this.dbPromise = undefined;
                    reject(new Error("IndexedDB upgrade blocked by another tab"));
                };
            });
        }
        return this.dbPromise;
    }

    /** Open again at the next call, unless something already has. */
    private forget(db: IDBDatabase): void {
        if (this.connection !== db) return;
        this.connection = undefined;
        this.dbPromise = undefined;
    }

    /**
     * `step`, and once more on a new connection when the one it was on is lost
     * under it. WebKit loses it with its database process, which it stops
     * while an app is in the background, and answers with an `UnknownError`.
     */
    private async onceMore<T>(step: () => Promise<T>): Promise<T> {
        try {
            return await step();
        } catch (error) {
            const lost = this.connection;
            if (!isNamed(error, "UnknownError") || !lost) throw error;
            lost.close();
            this.forget(lost);
            return step();
        }
    }

    private async store(db: IDBDatabase, name: string, mode: IDBTransactionMode): Promise<IDBObjectStore> {
        try {
            return db.transaction(name, mode).objectStore(name);
        } catch (error) {
            // The connection is closed, and its `close` event has yet to say so.
            if (!isNamed(error, "InvalidStateError")) throw error;
            this.forget(db);
            return (await this.open()).transaction(name, mode).objectStore(name);
        }
    }

    async getCache(key: string): Promise<OfflineCacheEntry | undefined> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.getCache(key);
        const store = await this.store(db, CACHE_STORE, "readonly");
        const entry = await requestToPromise(store.get(key));
        return entry as OfflineCacheEntry | undefined;
    }

    async setCache(key: string, entry: OfflineCacheEntry): Promise<void> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.setCache(key, entry);
        const store = await this.store(db, CACHE_STORE, "readwrite");
        await requestToPromise(store.put(entry, key));
    }

    async setCacheMany(entries: { key: string; entry: OfflineCacheEntry }[]): Promise<void> {
        if (entries.length === 0) return;
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.setCacheMany(entries);
        const store = await this.store(db, CACHE_STORE, "readwrite");
        for (const { key, entry } of entries) store.put(entry, key);
        // One commit for the whole batch: a `find` writing 200 rows must not
        // be 200 round-trips through the transaction queue.
        await transactionDone(store.transaction);
    }

    async deleteCache(keys: string[]): Promise<void> {
        if (keys.length === 0) return;
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.deleteCache(keys);
        const store = await this.store(db, CACHE_STORE, "readwrite");
        for (const key of keys) store.delete(key);
        await transactionDone(store.transaction);
    }

    async listCache(prefix: string): Promise<{ key: string; cachedAt: number }[]> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.listCache(prefix);
        const store = await this.store(db, CACHE_STORE, "readonly");
        const [keys, entries] = await Promise.all([
            requestToPromise(store.getAllKeys(prefixRange(prefix))),
            requestToPromise(store.getAll(prefixRange(prefix)))
        ]);
        return keys.map((key, i) => ({
            key: String(key),
            cachedAt: (entries[i] as OfflineCacheEntry)?.cachedAt ?? 0
        }));
    }

    async listCacheEntries(prefix: string): Promise<OfflineCacheRecord[]> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.listCacheEntries(prefix);
        const store = await this.store(db, CACHE_STORE, "readonly");
        const [keys, entries] = await Promise.all([
            requestToPromise(store.getAllKeys(prefixRange(prefix))),
            requestToPromise(store.getAll(prefixRange(prefix)))
        ]);
        return keys.map((key, i) => {
            const entry = entries[i] as OfflineCacheEntry | undefined;
            return { key: String(key), value: entry?.value, cachedAt: entry?.cachedAt ?? 0 };
        });
    }

    async enqueue(key: string, mutation: PendingMutation): Promise<void> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.enqueue(key, mutation);
        const store = await this.store(db, QUEUE_STORE, "readwrite");
        await requestToPromise(store.put(mutation, key));
    }

    async dequeue(key: string): Promise<void> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.dequeue(key);
        const store = await this.store(db, QUEUE_STORE, "readwrite");
        await requestToPromise(store.delete(key));
    }

    listQueue(prefix: string): Promise<PendingMutation[]> {
        return this.onceMore(async () => {
            const db = await this.backend();
            if (db instanceof MemoryOfflineStore) return db.listQueue(prefix);
            const store = await this.store(db, QUEUE_STORE, "readonly");
            // getAll on a key range returns values in key order, which is the
            // FIFO guarantee this interface promises.
            const entries = await requestToPromise(store.getAll(prefixRange(prefix)));
            return entries as PendingMutation[];
        });
    }

    /** One readwrite transaction, which IndexedDB runs apart from every other tab's. */
    changeQueue<T>(
        prefix: string,
        keys: readonly string[] | undefined,
        decide: (entries: PendingMutation[]) => QueueChange<T>,
        known?: (key: string) => PendingMutation | undefined
    ): Promise<T> {
        // Decided once: a change whose connection is lost may have been made
        // all the same, and decided again on that it would add a second write.
        let decided: QueueChange<T> | undefined;
        return this.onceMore(() => this.changeQueueOnce(prefix, keys, (entries) => decided ??= decide(entries), known));
    }

    private async changeQueueOnce<T>(
        prefix: string,
        keys: readonly string[] | undefined,
        decide: (entries: PendingMutation[]) => QueueChange<T>,
        known?: (key: string) => PendingMutation | undefined
    ): Promise<T> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.changeQueue(prefix, keys, decide, known);
        const store = await this.store(db, QUEUE_STORE, "readwrite");
        const done = transactionDone(store.transaction);
        let outcome: { result: T } | undefined;
        let failure: unknown;
        const change = (entries: PendingMutation[]) => {
            try {
                const { put = [], remove = [], result } = decide(entries);
                for (const { key, mutation } of put) store.put(mutation, key);
                for (const key of remove) store.delete(key);
                outcome = { result };
            } catch (error) {
                failure = error;
                store.transaction.abort();
            }
        };
        // In the last read's own callback: requests answer in the order they
        // were made, and the transaction ends once a callback asks nothing.
        const read = (reads: IDBRequest<PendingMutation[]>[], then: (entries: PendingMutation[]) => void) => {
            reads[reads.length - 1].onsuccess = () => then(reads.flatMap((request) => request.result));
        };
        if (keys) {
            read(keys.map((key) => store.getAll(key)), change);
        } else if (known) {
            const listing = store.getAllKeys(prefixRange(prefix));
            listing.onsuccess = () => {
                const held = listing.result.map((key, i) => i < listing.result.length - 1 ? known(String(key)) : undefined);
                const unread = listing.result.filter((_, i) => held[i] === undefined);
                if (unread.length === 0) return change([]);
                // Another tab's whole queue: one request, not one for each.
                if (unread.length > MAX_SINGLE_READS) return read([store.getAll(prefixRange(prefix))], change);
                read(unread.map((key) => store.getAll(key)), (entries) => {
                    let next = 0;
                    change(held.map((entry) => entry ?? entries[next++]));
                });
            };
        } else {
            read([store.getAll(prefixRange(prefix))], change);
        }
        await done.catch((error: unknown) => { throw failure ?? error; });
        if (!outcome) throw new Error("The offline queue was not read");
        return outcome.result;
    }

    async clear(prefix: string): Promise<void> {
        const db = await this.backend();
        if (db instanceof MemoryOfflineStore) return db.clear(prefix);
        const cache = await this.store(db, CACHE_STORE, "readwrite");
        await requestToPromise(cache.delete(prefixRange(prefix)));
        const queue = await this.store(db, QUEUE_STORE, "readwrite");
        await requestToPromise(queue.delete(prefixRange(prefix)));
    }
}
