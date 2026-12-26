import { WebSocket } from "ws";
import { EventEmitter } from "events";
import { createHash, randomUUID } from "crypto";
import { isDeepStrictEqual } from "util";
import { DataService } from "./dataService";

import { ANONYMOUS_USER_ID, FetchCollectionProps, ListenCollectionProps, ListenOneProps, DataDriver, CollectionUpdateMessage, CollectionUpdateMeta, IncludeSpec, SingleUpdateMessage, CollectionPatchMessage, WebSocketMessage, FilterValues, LogicalCondition, OrderByTuple, TableHookContext, resolveClientListLimit, ListLimitError } from "@corabase/types";
import { Pool } from "pg";
import { sql as drizzleSql } from "drizzle-orm";
import { RealtimeProvider, CollectionSubscriptionConfig, SingleSubscriptionConfig, DrizzleClient, type PgSqlDatabase } from "../interfaces";
import { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import { deserializeFilter, joinCompositeId, joinDataPath, normalizeDriverOrderBy, normalizeInclude, OrderBySpecError, parseOrderBySpecStrict, splitCompositeId, UnknownFilterOperatorError } from "@corabase/common";
import { SNAPSHOT_COLUMN, applyAuthContext, authContextStatement, snapshotOf } from "../security/rls-enforcement";
import { readingAs } from "./read-scope";
import { pipelineTarget, runPipelinedTransaction } from "../pipelined-transaction";
import type { ServedClient } from "../leave-with-client";
import { pooledTransactionSettings, transactionSettingsConfig, VALUE_FORMATS_LOCAL } from "../connection";
import type { RequestIdentity } from "../security/rls-settings";
import { withFieldViewer } from "./field-viewer";
import { buildJunctionLinkMap, type JunctionLink } from "./cdc/junction-tables";
import { tableKeyColumns } from "./cdc/identity-columns";
import { ApiError, logger, rawQueryLoggingEnabled, rowETag } from "@corabase/server";
import { assertReadRequestReadable } from "./read-field-access";
import { windowOffset } from "./read-window";
import { sanitizeErrorForClient } from "../utils/pg-error-utils";
import { RefetchQueue, isFinalRefetchFailure, type QueuedRefetch, type RefetchOutcome } from "./realtime-refetch-queue";
import { CdcListener, type CdcChangeEvent, type CdcSource } from "./cdc/CdcListener";
import { CommitVisibility } from "./cdc/commit-visibility";
import { WalCdcListener } from "./cdc/WalCdcListener";
import { CDC_PUBLICATION } from "./cdc/wal-cdc";
import type { CdcTableRef } from "./cdc/trigger-cdc";
import {
    LEGACY_REALTIME_LISTENER_APPLICATION_PREFIX,
    REALTIME_LISTENER_APPLICATION_PREFIX,
    realtimeListenerApplicationName
} from "./cdc/capture-consumers";
import { DUAL_SENT_FIELD, PgNotifyListener, isDualSentCopy } from "./pg-notify-listener";
import { terminateIfBacklogged } from "./socket-liveness";
import { noteServerClose, socketStats } from "./socket-stats";
import { deriveRowAddress, getPrimaryKeys, type PrimaryKeyInfo } from "./collection-helpers";
import type { RuntimeTable } from "../model/runtime-table";
import { isNestedPath, splitPathSegments } from "./nested-path";
import { afterReadApplies, afterReadOnRows, hasAfterRead, resolveTableHooks } from "./table-hooks";
import { canonicalValue, changeMayReach, compileListPrefilter, imageIndexKey, MAX_IMAGE_VALUE_LENGTH, type ListPrefilter, type RowChangeImage } from "./realtime-prefilter";
import { ChannelHistoryStore, type ResolvedRetention } from "./channel-history";
import { ChannelPresenceStore } from "./channel-presence";
import { CHANNEL_BUS_NOTIFY_CHANNEL, LEGACY_CHANNEL_BUS_NOTIFY_CHANNEL, ChannelBus, ChannelBusFrame, MemoryChannelBus, PostgresChannelBus, frameByteLength } from "./channel-bus";
import type { ChannelHistoryEntry, ChannelRetentionRule, RealtimeCounts, RealtimeListenerHealth, User } from "@corabase/types";
import { unref } from "@corabase/utils";
import { stopIndexBuilds } from "../schema/deferred-index-build";

/** Channel name used for Postgres LISTEN/NOTIFY cross-instance realtime. */
export const PG_NOTIFY_CHANNEL = "cora_entity_changes";

/**
 * The channel before the rename to Corabase. Nothing announces on it any more;
 * it is still listened on, so a 0.42 instance mid-rollout (which announces on
 * both, marked {@link DUAL_SENT_FIELD}) is heard. Read through 1.x.
 */
export const LEGACY_PG_NOTIFY_CHANNEL = "rebase_entity_changes";

/**
 * The id of a change that names no row — a `TRUNCATE`, a key too large to
 * notify, a table with no key. Every list on the path refetches, and so does
 * every single-row subscription on it: the change may be to any row.
 */
const ANY_ROW = "*";

/**
 * Auth context stored per-subscription so real-time refetches respect RLS.
 * Mirrors the session variables set by PostgresBackendDriver.withAuth().
 */
export interface SubscriptionAuthContext {
    uid: string;
    roles: string[];
    /**
     * Whether this session is a guest — anonymous sign-in rather than an
     * account. Carried so a refetch's policies see the same principal the
     * initial fetch did; without it a rule that excludes guests would filter on
     * the REST read and not on the frames that follow, which is the shape that
     * makes a realtime leak invisible from the surface people test.
     */
    isAnonymous?: boolean;
    /**
     * The custom claims on the socket's token, for the same reason
     * `isAnonymous` is here: a refetch has to evaluate the same policies
     * against the same principal the initial fetch did. A tenancy policy reads
     * a claim, so a subscription that carried none would answer every frame
     * from the tenant of nobody — which is no rows, silently, on a collection
     * whose first page loaded fine.
     */
    claims?: Record<string, unknown>;
}

/**
 * A driver that can build a callback context inside a transaction it did not
 * open. `PostgresBackendDriver.callContextWithin` is the one implementation.
 */
interface CallContextMinter {
    callContextWithin(tx: DrizzleClient, user: User): TableHookContext;
}

function mintsCallContexts(driver: DataDriver | undefined): driver is DataDriver & CallContextMinter {
    return driver !== undefined && "callContextWithin" in driver && typeof driver.callContextWithin === "function";
}

/**
 * The context a subscription frame's `afterRead` hooks run with.
 *
 * It used to be assembled here by hand — `{ user, driver, data }` cast to
 * `CorabaseCallContext` — and the cast hid two faults. `data` was the realtime
 * service's own driver, the base one on the owner connection, outside the
 * transaction this frame's rows were read in: a hook enriching rows through
 * `context.data` bypassed RLS on every frame, while the REST read of the same
 * rows, whose hooks run on the caller's transaction, did not. And `client` and
 * `storageSource`, which the type declares required, were missing, so a hook
 * that signs a URL or invokes a function worked over REST and failed every
 * `.listen()`. The driver now builds it, bound to `tx`, the way the REST path
 * builds it.
 *
 * Refuses rather than falling back: the fallback IS the unscoped context.
 */
function callbackContextWithin(driver: DataDriver | undefined, tx: DrizzleClient, auth: SubscriptionAuthContext): TableHookContext {
    if (!mintsCallContexts(driver)) {
        throw new Error("This driver cannot run afterRead hooks inside the subscriber's transaction.");
    }
    return driver.callContextWithin(tx, {
        uid: auth.uid,
        roles: auth.roles,
        isAnonymous: auth.isAnonymous === true,
        // What a socket does not carry, stated rather than invented.
        displayName: null,
        email: null,
        photoURL: null,
        providerId: "realtime",
        ...(auth.claims ? { claims: auth.claims } : {})
    });
}

/** What a channel frame is asking to do. */
export type ChannelAction = "join" | "broadcast" | "presence" | "history";

/** Everything an authorizer is told about the frame it is asked to allow. */
export interface ChannelAuthorizationRequest {
    /** The channel the frame names, exactly as the client wrote it. */
    channel: string;
    action: ChannelAction;
    /** The socket, not the principal — one user may hold several. */
    clientId: string;
    /** The socket's authenticated principal, or the anonymous one. */
    user?: SubscriptionAuthContext;
}

/**
 * The extension point for channel access rules.
 *
 * **This is deliberately not a product API yet.** The rule *language* — a
 * config key, a per-pattern DSL, how it composes with `securityRules` — is an
 * open design question (see `docs/channel-authorization.md`), and
 * inventing one here would be inventing the answer. What exists is the single
 * place every channel frame passes through, so that whatever shape the rules
 * eventually take has exactly one seam to plug into and no arm of the switch
 * can be forgotten.
 *
 * Returning `false` — or throwing — refuses the frame. It is consulted *after*
 * the membership floor below, so an authorizer can only ever narrow access,
 * never widen it.
 */
export type ChannelAuthorizer = (request: ChannelAuthorizationRequest) => boolean | Promise<boolean>;

interface DataDriverWithData extends DataDriver {
    data: unknown;
}

type RealTimeListenCollectionProps = ListenCollectionProps & {
    subscriptionId: string
};

/**
 * The narrowing a collection subscription was created with, kept so that every
 * refetch answers the same query the initial fetch did.
 *
 * Named once because it used to be written out inline in five places, and a
 * field missing from one of them is accepted over the wire and then silently
 * ignored: `offset` was declared on the incoming props and never stored, so a
 * live list on page three served page one, and `logical` was never stored
 * either, so an `or(...)` subscription was pushed every row in the table.
 */
type StoredCollectionRequest = {
    filter?: Record<string, unknown>;
    logical?: LogicalCondition;
    orderBy?: string | OrderByTuple[];
    order?: "desc" | "asc";
    limit?: number;
    offset?: number;
    startAfter?: Record<string, unknown>;
    databaseId?: string;
    searchString?: string;
    /** Ask each row which declared search field matched — populates `_matches`. */
    searchExplain?: boolean;
    /**
     * Relations to load, exactly as a REST list would.
     *
     * A subscription could not name any, and the refetch loaded **every**
     * relation because it passed none — so `find()` returned a row with a
     * foreign key and `listen()` returned the same row with a nested object
     * where that key was. Same query, two shapes, and a client rendering both
     * saw the row change the moment a write landed.
     */
    include?: IncludeSpec;
    /** Columns to return — the same projection `?fields=` asks for. */
    fields?: string[];
    /** `SELECT DISTINCT` over the projection. */
    distinct?: boolean;
    /**
     * A subscription to the count alone (`listenCount`): no rows are read,
     * and each frame carries `rows: []` and the `meta` with the total. A
     * server that predates it reads the rows it was asked for (the SDK asks
     * for one) and counts them as usual, so the same frame answers it.
     */
    countOnly?: boolean;
};

type RealTimeListenEntityProps = ListenOneProps & {
    subscriptionId: string;
    /**
     * Ask for the row's `ETag` on every `single_update` frame. Opt-in, so a
     * client that does not read it costs nothing, and a server that predates
     * it ignores it — the client then gets frames without a tag, as before.
     */
    etag?: boolean;
};

/**
 * What an in-process listener asks for: the read, and who it reads as.
 * See {@link RealtimeService.startDataDriverSubscription}.
 */
export type DataDriverSubscriptionRequest = {
    path: string;
    /** The subscriber. Absent reads as the anonymous user. */
    authContext?: SubscriptionAuthContext;
    onError?: (error: unknown) => void;
} & (
    | { type: "collection"; collectionRequest: StoredCollectionRequest }
    | { type: "single"; id: string | number; include?: IncludeSpec }
);

/**
 * A registered subscription, plus the two counters that order its deliveries.
 *
 * Every update a subscription delivers is a full re-fetch, and more than one
 * thing starts one for the same subscription without coordinating: the initial
 * fetch at subscribe time, and a debounced refetch per notification (app
 * mutation, cross-instance NOTIFY, or CDC). A fetch that started earlier can
 * finish later, and the delivery replaces everything the subscriber has — so
 * the subscriber goes back to the state before the change and stays there,
 * silently, until the next write to that collection.
 *
 * The debounce is not a fix for this. It collapses a burst into one refetch and
 * does nothing about two refetches that overlap: notification A fires its timer
 * and starts fetch A, notification B arrives while A is still in flight, and B's
 * timer fires and starts fetch B regardless. See class 44 in
 * `docs/bug-classes.md`.
 *
 * `started` is taken before the work, `delivered` after it — which makes the
 * last delivery *started* the last one *delivered*.
 */
type Subscription = {
    /** The id the client named it by — what every frame for it carries. */
    subscriptionId: string;
    clientId: string;
    /** The {@link SubscriptionGroup} whose refetch answers it. */
    groupKey: string;
    type: "collection" | "single";
    path: string;
    id?: string | number;
    // Store full collection request parameters for proper refetching
    collectionRequest?: StoredCollectionRequest;
    /**
     * The relations a single-row subscription loads into every frame — the
     * `include` a `findById` takes. A list keeps its own in `collectionRequest`.
     */
    include?: IncludeSpec;
    /** A single-row subscriber that asked for the row's `ETag` on every frame. */
    etag?: boolean;
    // Auth context for RLS — when set, refetches run in a transaction
    // with set_config('app.uid', ...) / set_config('app.user_roles', ...)
    authContext?: SubscriptionAuthContext;
    /**
     * An in-process listener's error callback, called when a refetch fails.
     * Kept on the subscription so it goes wherever the subscription goes: a
     * replaced or cancelled one takes its listener with it.
     */
    onError?: (error: unknown) => void;
    /**
     * The failure the subscriber was told of and has had no rows since: a read
     * that is tried again tells it once, however often it fails, and once more
     * if the refusal turns out to be final.
     */
    toldFailure?: "retrying" | "final";
    /** How many deliveries have been started for this subscription. */
    started: number;
    /** The highest started-sequence that has already reached the subscriber. */
    delivered: number;
    /**
     * A socket subscriber's last data frame, as {@link frameDigest} of what
     * follows its subscription id; unset before the first and after an error
     * frame. A refetch that reads the same rows sends it nothing — see
     * {@link sendDataFrame}.
     */
    lastFrame?: string;
};

/**
 * What `beginDelivery` returns. Called, it claims the slot for a delivery;
 * `mayReportFailure()` asks whether this delivery's failure may be reported,
 * and `isMoot()` whether a newer delivery, or none, has taken its place.
 */
type DeliveryCheck = (() => boolean) & { mayReportFailure: () => boolean; isMoot: () => boolean };

/**
 * Subscriptions one read answers: the same path, the same request, read as the
 * same principal.
 *
 * Every delivery is a refetch under the subscriber's own scope, which is what
 * keeps a frame from carrying a row its reader may not see. It used to be one
 * refetch — and, for a list, one count — per subscription, so a write to a
 * list a thousand people had open cost two thousand transactions, queued on the
 * pool every REST request shares. Subscriptions whose refetch would run the
 * same query as the same principal get the same rows, so they share one: the
 * group's. A frame is still built from a read under the reader's own identity;
 * only who else asked the identical question changes.
 *
 * An in-process listener is a group of one — its callback receives the rows
 * themselves, and two listeners must not share an array either may mutate.
 */
type SubscriptionGroup = QueuedRefetch & {
    key: string;
    path: string;
    type: "collection" | "single";
    /** The row a single-row group reads, as a string. */
    id?: string;
    collectionRequest?: StoredCollectionRequest;
    /** The relations a single-row group's read loads. See {@link Subscription.include}. */
    include?: IncludeSpec;
    /**
     * A list group's last total and when it was counted, reused while
     * {@link RealtimeService.recountIntervalMs} allows. See `collectionMeta`.
     */
    lastCount?: { total: number; at: number };
    /**
     * The refetch that counts the list again once its reused total expires.
     * A frame that reused a total may be the last one for a while: a
     * count-only frame is nothing but that total, so the next equals it and is
     * not sent, and without this the total stayed wrong until the next write.
     */
    recountTimer?: ReturnType<typeof setTimeout>;
    /** Whether the group's frames carry the row's `ETag`. See {@link Subscription.etag}. */
    etag?: boolean;
    authContext?: SubscriptionAuthContext;
    /** The subscriptions in the group, by internal key. */
    members: Set<string>;
    /**
     * Who the next refetch is for: `"all"` after a change on the path, or the
     * members that asked on their own — a re-scoped subscription, say.
     */
    pending: Set<string> | "all";
    /** When the last change arrived; the refetch waits for a quiet debounce window. */
    lastChangeAt: number;
    /**
     * When the oldest change the next refetch answers arrived, or `undefined`
     * with nothing pending. Bounds the debounce: see `REFETCH_MAX_WAIT_MS`.
     */
    firstPendingAt?: number;
    timer?: ReturnType<typeof setTimeout>;
    /**
     * Which row changes can reach this list, when that can be told from the
     * change — see `realtime-prefilter.ts`. Absent, every change on the path
     * schedules the group.
     */
    prefilter?: ListPrefilter;
    /** The rows a nested path goes through, as {@link RealtimeService.groupsUnderRow} is keyed. */
    under?: [slug: string, id: string][];
    /** A first read that has not begun, which a subscriber arriving now can share — see `firstFrame`. */
    opening?: Promise<FirstFrame>;
    /** Aborted when the last member leaves while {@link opening} waits for a connection: nobody is left to read for. */
    abandoned?: AbortController;
};

/** What a subscription's first read answers, serialised once for everyone it answers. */
type FirstFrame = { body: string; digest: string; partial?: boolean };

/** A first read: told when it has begun, and for whom it waits for a connection. */
type FirstRead = { begun: () => void; served?: ServedClient };

/** The pre-filtered list groups on one path, by the field each is indexed by, then by value. */
type PrefilterIndex = Map<string, { kind: ListPrefilter["index"]["kind"]; buckets: Map<string, Set<SubscriptionGroup>> }>;

/**
 * An app write whose capture echo is still expected.
 *
 * `judged` when the write said what it did to the row, so that only the lists
 * its versions can be in were asked to refetch; `after` is then the row it
 * left. A change taken for the echo may be another writer's, and the lists
 * the write did not ask are the ones that would never hear of it.
 */
type AppEmit = { expiry: number; judged: boolean; after?: RowChangeImage["after"] };

/**
 * How many group refetches may run at once: a quarter of the connection pool
 * the service shares with every REST request, and never fewer than two.
 *
 * One write to a list watched by many different principals arms a refetch
 * per principal, and they all came due in the same tick. Started together,
 * 200 of them were 200 transactions queued on a 20-connection pool, and an
 * unrelated request arriving meanwhile waited behind every one (measured: a
 * `SELECT 1` took 521 ms). Capped, the refetches queue here instead, and
 * three quarters of the pool stays free for the requests. A pool this cannot
 * read (a test double, a client that is not a `pg` pool) is taken to be the
 * default 20-connection one.
 */
export function refetchConcurrencyFor(db: object): number {
    const pool = "$client" in db && db.$client instanceof Pool ? db.$client : undefined;
    // `pg`'s own default when a pool is built without a `max`.
    const poolMax = pool ? (pool.options.max ?? 10) : 20;
    return Math.max(2, Math.floor(poolMax / 4));
}

/**
 * Exactly what a refetch binds of its subscriber — `applyAuthContext` writes
 * these GUCs and the JWT claims from them, and the field viewer reads the
 * roles — and nothing else. Roles keep their order: `app.user_roles` is
 * written in it. A subscription with no identity reads as the anonymous user.
 */
function principalOf(authContext: SubscriptionAuthContext | undefined): Record<string, unknown> {
    const auth = authContext ?? { uid: ANONYMOUS_USER_ID, roles: ["anon"] };
    return {
        uid: auth.uid,
        roles: auth.roles ?? [],
        isAnonymous: auth.isAnonymous === true,
        claims: auth.claims
    };
}

/** `JSON.stringify` with object keys sorted, so equal requests have one spelling. */
function canonicalJson(value: unknown): string {
    return JSON.stringify(value, (_key, nested: unknown) => {
        if (!nested || typeof nested !== "object" || Array.isArray(nested)) return nested;
        return Object.fromEntries(Object.entries(nested).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
    });
}

/**
 * The default ceiling on subscriptions one socket may hold.
 *
 * Each collection subscription is a refetch on every write to its collection;
 * without a ceiling one socket could open tens of thousands and turn every
 * write anyone made into as many transactions. The SDK shares identical
 * subscriptions on a socket, so a real page holds one per distinct list or
 * record on screen — the admin panel's tables, forms and reference previews
 * stay well under this. See `REALTIME_MAX_SUBSCRIPTIONS_PER_SOCKET`.
 */
export const DEFAULT_MAX_SUBSCRIPTIONS_PER_SOCKET = 1000;

/**
 * Read a subscription ceiling, refusing anything that is not a positive whole
 * number. A typo here does not fall back to a default: the ceiling is a limit
 * someone chose, and silently running with another one is how it stops
 * meaning anything.
 */
export function parseMaxSubscriptionsPerSocket(value: unknown, source: string): number {
    const parsed = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : value;
    if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
        throw new Error(
            `${source} must be a positive whole number of subscriptions per socket — got ${JSON.stringify(value)}.`
        );
    }
    return parsed;
}

/** See `RealtimeService.REFETCH_MAX_WAIT_MS`; `REALTIME_REFETCH_MAX_WAIT_MS` moves it. */
const DEFAULT_REFETCH_MAX_WAIT_MS = 1000;

/**
 * The smallest last total at which a group's count is reused under
 * `REALTIME_RECOUNT_INTERVAL_MS`, unless `REALTIME_RECOUNT_MIN_ROWS` says
 * otherwise. Below it a count is cheap, and stays exact.
 */
export const DEFAULT_RECOUNT_MIN_ROWS = 100_000;

/**
 * Read one of the realtime tuning numbers (`REALTIME_REFETCH_MAX_WAIT_MS`,
 * `REALTIME_RECOUNT_INTERVAL_MS`, `REALTIME_RECOUNT_MIN_ROWS` and their
 * `realtime.*` options). A value someone set and mistyped stops the boot
 * rather than quietly becoming the default.
 */
export function parseRealtimeTuning(value: unknown, source: string, unit: string): number {
    const parsed = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : value;
    if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
        throw new Error(`${source} must be a positive whole number of ${unit} — got ${JSON.stringify(value)}.`);
    }
    return parsed;
}

/**
 * Read `REALTIME_MAX_SOCKETS_PER_USER` / `realtime.maxSocketsPerUser`. Like the
 * subscription ceiling, a value someone set and mistyped stops the boot rather
 * than quietly becoming no ceiling.
 */
export function parseMaxSocketsPerUser(value: unknown, source: string): number {
    const parsed = typeof value === "string" && value.trim() !== "" ? Number(value.trim()) : value;
    if (typeof parsed !== "number" || !Number.isInteger(parsed) || parsed < 1) {
        throw new Error(
            `${source} must be a positive whole number of sockets per user — got ${JSON.stringify(value)}. ` +
            "Leave it unset for no ceiling."
        );
    }
    return parsed;
}

/**
 * How long a client gets to answer the close frame at shutdown before its
 * socket is dropped. `ws` would otherwise wait its own 30s close timeout, which
 * is longer than the whole shutdown budget.
 */
const WEBSOCKET_CLOSE_GRACE_MS = 1_000;

/**
 * What the service uses of a client socket: its state, sending a frame, the
 * close and error events, and the two ways of ending it. `ws`'s `WebSocket`
 * satisfies it; so does any socket-shaped stand-in a caller hands over.
 */
export interface RealtimeClientSocket {
    readonly readyState: number;
    /** Bytes sent and not yet read: see `terminateIfBacklogged`. */
    readonly bufferedAmount: number;
    send(data: string): void;
    on(event: "close", listener: () => void): unknown;
    on(event: "error", listener: (error: Error) => void): unknown;
    close(code?: number, reason?: string): void;
    terminate(): void;
}

/**
 * Close each socket with 1001, and terminate the ones still open after
 * `graceMs`. Nothing here waits: the HTTP server's close() is what waits for
 * the sockets to end.
 */
function closeWebSockets(sockets: RealtimeClientSocket[], graceMs: number): void {
    for (const ws of sockets) {
        noteServerClose(ws, "shutdown");
        if (ws.readyState === WebSocket.OPEN) ws.close(1001, "server shutting down");
        // A no-op on a socket that has closed by the time it fires.
        if (ws.readyState !== WebSocket.CLOSED) unref(setTimeout(() => ws.terminate(), graceMs));
    }
}

/**
 * PostgreSQL-specific realtime service.
 * Handles WebSocket connections and subscriptions for real-time row updates.
 *
 * Implements the RealtimeProvider interface for database abstraction.
 */
export class RealtimeService extends EventEmitter implements RealtimeProvider {
    /**
     * Declares to the multi-engine router that channel frames can be handled
     * here. Read by `createRoutedRealtimeService`, which otherwise would have to
     * guess — and guessed "the default provider", whichever engine that is.
     */
    public readonly supportsChannels = true;

    private clients = new Map<string, RealtimeClientSocket>();
    /** What each socket opted into when it opened — see `socket-opt-ins.ts`. */
    private clientOptIns = new Map<string, ReadonlySet<string>>();
    /**
     * The sockets whose SDK reads the 1.0 error frames (0.43 or later, as its
     * `AUTHENTICATE` said). See {@link setClientWireShapes}.
     */
    private newWireShapeClients = new Set<string>();

    // Broadcast channels: channel name → set of client IDs
    private channels = new Map<string, Set<string>>();

    // Presence: channel → Map<clientId, { state, lastSeen }>
    private presence = new Map<string, Map<string, { state: Record<string, unknown>; lastSeen: number }>>();

    /**
     * The reverse of {@link channels} and {@link presence}: the channels each
     * client is a member of, and those it has a presence entry in. Kept in
     * step wherever either map gains or loses a client, so a disconnect visits
     * what the client was in. It used to walk every channel on the instance:
     * with a channel per document, 5.4 ms per disconnect at 50k channels.
     */
    private channelsByClient = new Map<string, Set<string>>();
    private presenceByClient = new Map<string, Set<string>>();

    /**
     * Ordered, replayable history for channels that opt into it.
     *
     * Undefined until {@link configureChannelHistory} is called, and inert even
     * then unless retention rules were supplied — so presence and ephemeral
     * notification channels never touch it. See `channel-history.ts`.
     */
    private channelHistory?: ChannelHistoryStore;

    /**
     * One promise chain per retained channel, so that assigning a sequence
     * number and fanning the message out happen in the same order for every
     * message on that channel.
     *
     * Without it, two concurrent broadcasts can be numbered 4 and 5 by the
     * database and still reach subscribers as 5 then 4 — live order and replay
     * order would disagree, which is exactly the divergence sequence numbers
     * are supposed to rule out. Keyed by channel, so unrelated channels never
     * wait on each other.
     */
    private channelSendQueues = new Map<string, Promise<void>>();
    /** The receiving half of the same ordering: retained bus frames per channel, one at a time. */
    private channelReceiveQueues = new Map<string, Promise<void>>();
    /**
     * How far each retained channel with members here has got, over the
     * Postgres bus: the last sequence number handed to them, or — not
     * `delivered` — where the channel stood when its first member joined.
     * Numbers are dense and arrive in order there, so a jump is a message that
     * was missed. See {@link replayMissed}.
     */
    private channelReached = new Map<string, { seq: number; delivered: boolean }>();
    /**
     * Presence changes delivered while {@link withRoster} reads a channel's
     * roster, which may have been read before them; one map for each read.
     * `null`: the client left.
     */
    private presenceDuringRead = new Map<string, Set<Map<string, Record<string, unknown> | null>>>();
    /**
     * Presence changes nobody was told of, for want of another instance that
     * serves the channel. One that says so a moment later may have read a
     * roster older than they are. The last of each client in each channel,
     * oldest first. See {@link publishPresenceDiff}.
     */
    private unpublishedPresence = new Map<string, {
        at: number;
        channel: string;
        clientId: string;
        change: "joins" | "leaves";
        state: Record<string, unknown>;
    }>();
    /** The latest {@link resyncChannels}; an older one still running stops. */
    private channelResync?: symbol;

    /**
     * Cross-instance transport for channel frames and presence.
     *
     * Defaults to the memory bus, which publishes nowhere — so a single-instance
     * deployment runs the same fan-out it always did, with one resolved promise
     * per broadcast for company. See `channel-bus/ChannelBus.ts`.
     */
    private bus: ChannelBus = new MemoryChannelBus();
    /**
     * The other instances on an on-demand bus, and the channels each serves
     * (`null`: it hasn't said, so assume all of them). See {@link hasRemoteMembers}.
     */
    private busPeers = new Map<string, { heardAt: number; channels: Set<string> | null; incoming?: Set<string> }>();
    /** Frames the bus took, by kind. See {@link counts}. */
    private busFramesPublished = new Map<string, number>();
    /** Frames not sent because no other instance had members. See {@link counts}. */
    private busFramesSkipped = 0;
    /** Frames and bytes pushed to each socket, for the line its close logs. */
    private readonly trafficByClient = new Map<string, { frames: number; bytes: number }>();
    private busStartedAt = 0;
    private busGossipInterval?: ReturnType<typeof setInterval>;

    /**
     * The shared presence roster, present only when a real bus is active.
     *
     * Fan-out alone is not enough for presence: `presence_state` has to answer
     * with everyone in the channel, and per-process maps can only answer for
     * this replica's clients. See `channel-presence.ts`.
     */
    private presenceStore?: ChannelPresenceStore;

    /** Sweeps roster rows left behind by instances that stopped heartbeating. */
    private presenceSweepInterval?: ReturnType<typeof setInterval>;
    /** The next try at a roster table the database did not answer about. */
    private presenceRetry?: ReturnType<typeof setTimeout>;
    /** The next try at the tables of the retained channels, likewise. */
    private channelHistoryRetry?: ReturnType<typeof setTimeout>;

    /**
     * The clients that have tracked presence through this instance — the only
     * ones with roster rows to delete when their socket closes. Most sockets
     * never track presence, and each of their closes was a `DELETE` too.
     */
    private presenceTrackers = new Set<string>();

    /** Each client's roster writes still running, chained in order — see {@link presenceStoreOp}. */
    private presenceStoreQueues = new Map<string, Promise<void>>();

    /**
     * Channels whose oversized ephemeral broadcasts have already been reported,
     * so a hot channel logs the problem once rather than once per message.
     * Forgotten with the channel, so it holds live channels only — not every
     * name a client ever broadcast on.
     */
    private oversizedBroadcastWarned = new Set<string>();

    /**
     * Optional narrowing on top of the membership floor — see
     * {@link ChannelAuthorizer}. Unset by default, which leaves membership as
     * the whole of the rule.
     */
    private channelAuthorizer?: ChannelAuthorizer;

    /**
     * Whether a notification from another instance has ever arrived.
     *
     * The entity LISTEN handler sees a foreign `sid` on every cross-instance
     * change, which is proof that this deployment runs more than one pod — the
     * one fact needed to tell "the memory bus is fine here" from "broadcast and
     * presence silently reach a fraction of your users".
     */
    private foreignInstanceSeen = false;

    /** So the multi-pod memory-bus warning is emitted once, not once per join. */
    private memoryBusWarned = false;
    /** When the database was last asked whether another instance listens — see {@link warnIfMemoryBusOnMultiplePods}. */
    private otherInstancesCheckedAt?: number;
    /** The check in flight, so a burst of joins asks once. Awaited by tests. */
    private otherInstancesCheck?: Promise<void>;
    private static readonly OTHER_INSTANCES_CHECK_INTERVAL_MS = 5 * 60_000;

    private presenceInterval?: ReturnType<typeof setInterval>;
    private static readonly PRESENCE_TIMEOUT_MS = 30000; // 30s
    /** How often stale roster rows from other instances are reaped. */
    private static readonly PRESENCE_SWEEP_INTERVAL_MS = 10000; // 10s
    private static readonly UNANSWERED_RETRY_MS = 5000; // 5s
    private dataService: DataService;
    /**
     * Every subscription, by {@link subscriptionKey} — the client's own id
     * qualified by the client that chose it.
     *
     * Keyed by the bare id, this was one namespace for every socket: two raw
     * clients that both counted from `"sub-1"` replaced each other's
     * subscription without a word, and either one's `unsubscribe` ended the
     * other's.
     */
    private _subscriptions = new Map<string, Subscription>();

    /** In-process listeners' callbacks, by subscription key. */
    private subscriptionCallbacks = new Map<string, (data: Record<string, unknown>[] | Record<string, unknown> | null) => void>();

    /** Each client's subscriptions, by key — for its ceiling and its disconnect. */
    private subscriptionsByClient = new Map<string, Set<string>>();

    /**
     * The in-process subscriptions — started by `startDataDriverSubscription`,
     * `subscribeToCollection` or `subscribeToOne` — by the id their caller
     * gave them, for {@link unsubscribe}, which has nothing else to go on. It
     * used to walk every subscription on the server, sockets' included.
     */
    private inProcessKeysById = new Map<string, Set<string>>();

    /** Subscriptions one refetch answers — see {@link SubscriptionGroup}. */
    private groups = new Map<string, SubscriptionGroup>();
    /**
     * Groups whose refetch is due and waiting for a slot, and those whose last
     * one failed and is tried again. A group is in it at most once; changes
     * that arrive while it waits join the read it is waiting for, which starts
     * after them.
     */
    private refetchQueue = new RefetchQueue<SubscriptionGroup>(
        () => this.maxConcurrentRefetches,
        (group) => this.runInScope(() => this.refetchGroup(group))
    );
    /**
     * What a group refetch runs inside — see {@link setScopeRunner}. A refetch
     * runs on a timer armed by whatever announced the change; one armed by a
     * change-capture notification inherits the LISTEN connection's context,
     * which is no backend's, so a hook the read reached saw the process
     * default as `corabase`.
     */
    private runInScope: <T>(fn: () => T) => T = (fn) => fn();
    /** See {@link refetchConcurrencyFor}. */
    public maxConcurrentRefetches: number;
    /**
     * The collection groups on each path, and the single-row groups at each
     * `path` + id: what a change looks up, instead of walking every
     * subscription on the server once per changed row.
     */
    private collectionGroupsByPath = new Map<string, Set<SubscriptionGroup>>();
    private singleGroupsByAddress = new Map<string, Set<SubscriptionGroup>>();
    /** The single-row groups on each path, for a change that names no row ({@link ANY_ROW}). */
    private singleGroupsByPath = new Map<string, Set<SubscriptionGroup>>();
    /**
     * When something on each path a list group reads last changed: the
     * debounce clock those groups share, moved once per changed row instead
     * of once per row per group. See {@link notifyPathUpdate}.
     */
    private listPathChangedAt = new Map<string, number>();
    /**
     * The list groups on each path that a change still has to schedule: new
     * ones, and those whose last refetch has started. The rest already have a
     * refetch for every member pending, which the next change only has to
     * keep waiting — the clock above does that.
     */
    private unscheduledListGroups = new Map<string, Set<SubscriptionGroup>>();
    /**
     * The subset of {@link unscheduledListGroups} with no pre-filter: what a
     * change that can be judged still schedules wholesale.
     */
    private unscheduledPlainListGroups = new Map<string, Set<SubscriptionGroup>>();
    /** The pre-filtered list groups on each path. See {@link groupsReachedBy}. */
    private prefilterIndex = new Map<string, PrefilterIndex>();
    /**
     * Every path a subscription holds, with the collection it lands on and how
     * many hold it — the candidates `aliasPaths` considers, resolved once.
     */
    private subscribedPaths = new Map<string, { slug?: string; count: number }>();
    /**
     * The groups whose path goes through a row, by the row's collection, then
     * its id: `posts/1/comments/7/replies` is under post 1 and under comment 7.
     * What such a path shows depends on that row, which changes without any
     * write to the rows shown.
     */
    private groupsUnderRow = new Map<string, Map<string, Set<SubscriptionGroup>>>();

    /**
     * How many subscriptions one socket may hold; set from config at boot. See
     * {@link DEFAULT_MAX_SUBSCRIPTIONS_PER_SOCKET}.
     */
    public maxSubscriptionsPerSocket = DEFAULT_MAX_SUBSCRIPTIONS_PER_SOCKET;

    /**
     * The longest a change waits for its refetch, in ms; set from config at
     * boot (`REALTIME_REFETCH_MAX_WAIT_MS`). See {@link REFETCH_MAX_WAIT_MS},
     * the default.
     */
    public refetchMaxWaitMs = DEFAULT_REFETCH_MAX_WAIT_MS;

    /**
     * How long a list's total may be reused before it is counted again, in ms
     * (`REALTIME_RECOUNT_INTERVAL_MS`). Unset, the default, counts with every
     * frame. Only for a group whose last total was at least
     * {@link recountMinRows}: a count is cheap on a small set, and exact there.
     */
    public recountIntervalMs: number | undefined = undefined;

    /** See {@link recountIntervalMs} (`REALTIME_RECOUNT_MIN_ROWS`). */
    public recountMinRows = DEFAULT_RECOUNT_MIN_ROWS;

    private driver?: DataDriver;

    // ── Cross-instance LISTEN/NOTIFY ──
    /** Unique identifier for this process instance, used to skip own notifications. */
    private readonly instanceId = `inst_${randomUUID().slice(0, 8)}`;
    /**
     * The name this instance's realtime connections report in
     * `pg_stat_activity` (`application_name`), each followed by what the
     * connection is for — see {@link realtimeListenerApplicationName}. Other
     * instances count these, and a WAL-streaming one reads them to tell
     * whether anybody still LISTENs on the capture triggers.
     */
    readonly listenerInstanceName = `${REALTIME_LISTENER_APPLICATION_PREFIX}${this.instanceId}`;
    /** While the capture triggers are kept for another instance, the timer that retires them once it is gone. */
    private triggerRetirementTimer?: ReturnType<typeof setInterval>;
    /** The LISTEN connection on {@link PG_NOTIFY_CHANNEL}, outside the Drizzle pool. */
    private crossInstanceListener?: PgNotifyListener;
    /** Whether cross-instance broadcasting is active. */
    private broadcasting = false;
    /**
     * Changes waiting to be announced on {@link PG_NOTIFY_CHANNEL}, and the
     * send that will announce them — see {@link broadcastChange}.
     */
    private pendingBroadcasts = new Map<string, { p: string; eid: string; db: string | null }>();
    private broadcastFlush?: Promise<void>;
    /** Debounce window (ms) for coalescing rapid row updates into a single correctness refetch. */
    private static readonly REFETCH_DEBOUNCE_MS = 300;
    /**
     * The longest a change waits for its refetch, quiet window or not.
     *
     * A pure debounce waits for 300 ms without a change, and a collection
     * written more often than that — an orders, events or chat table at a few
     * writes a second — never went quiet: its subscribers received nothing for
     * as long as the writes continued. Under a steady stream a group now
     * refetches once per this interval, which is the whole cost.
     */
    private static readonly REFETCH_MAX_WAIT_MS = DEFAULT_REFETCH_MAX_WAIT_MS;

    // ── Database-level Change Data Capture (CDC) ──
    /** Where DB-level change events come from — capture triggers or the WAL (undefined unless CDC is enabled). */
    private cdcListener?: CdcSource;
    /** Whether database-level CDC is the active cross-instance change source. */
    private cdcActive = false;
    /** Junction table → the child lists its rows belong to, built when first asked for. */
    private junctionLinkMap?: Map<string, JunctionLink[]>;

    /** Changes waiting for a turn of the event loop — see {@link handleCdcEvents}. */
    private cdcBacklog: CdcChangeEvent[][] = [];
    /**
     * Commits the WAL stream announced that a read here may be too early for.
     * One that was is announced again once it can be seen, as a change to the
     * whole table: its rows were routed the first time and are not kept.
     */
    private commitVisibility = new CommitVisibility(
        async () => snapshotOf(await this.db.execute(drizzleSql.raw(`SELECT ${SNAPSHOT_COLUMN}`))),
        (tables) => {
            if (this.cdcActive) this.handleCdcEvents(tables.map((table) => ({ ...table, op: "TRUNCATE", row: {} })));
        },
        async () => (await this.db.execute<{ xid: string }>(drizzleSql`SELECT pg_current_xact_id()::text AS xid`)).rows[0]?.xid
    );
    /** Changes handled in the current turn. */
    private cdcTurnRows = 0;
    /** How many changed rows one turn of the event loop routes: ~5–10 ms of work. */
    private static readonly CDC_ROWS_PER_TURN = 5000;

    /** Reverse lookup: `schema.table` (and bare `table`) → served table, built when CDC starts. */
    private cdcTableMap?: Map<string, RuntimeTable>;
    /**
     * Short-lived record of `path/id` keys this instance just fanned out via the
     * app path (a Corabase-API mutation). When CDC echoes the same committed change
     * back to *this* instance, we suppress the duplicate — the change was already
     * delivered locally. Other instances have no such record, so they still
     * deliver the CDC event. External writes (psql, cron, SQL editor) never match
     * and always flow through — or, arriving in the echo's place, reach the
     * groups the mutation did not schedule.
     */
    private recentAppEmits = new Map<string, AppEmit>();
    /**
     * Captured changes delivered with no mark to pair them with, by the same
     * key, until when. A commit's echo can arrive before the app announces the
     * write (the hooks after a save run first); marking the write then left a
     * mark no echo was coming for, to swallow someone else's change instead.
     * At most {@link UNPAIRED_CDC_MAX}: past it, {@link unpairedCdcOverflowUntil}.
     */
    private unpairedCdc = new Map<string, number>();
    /** Until when too many unpaired changes are arriving to remember each: no write is marked meanwhile. */
    private unpairedCdcOverflowUntil = 0;
    private static readonly UNPAIRED_CDC_MAX = 1000;
    /**
     * How long an app-emit key suppresses its own CDC echo: the refetch
     * debounce, and no longer.
     *
     * The mark cannot tell an echo from another writer's change to the same
     * row (see {@link AppEmit} for what it does about that), and a save that
     * touches no row of the table (a to-many relation only, an empty payload)
     * is announced with no echo ever coming to consume it. Held for seconds, it swallowed the next change psql, a cron or
     * another instance made to that row. Inside the debounce nothing is lost:
     * the refetch the app emit scheduled has not started yet — its timer fires
     * no earlier than this — and it reads after any commit whose NOTIFY has
     * already arrived. An echo later than that costs one more refetch.
     */
    private static readonly CDC_DEDUP_WINDOW_MS = RealtimeService.REFETCH_DEBOUNCE_MS;

    constructor(private db: PgSqlDatabase<any>, private registry: PostgresTableRegistry) {
        super();
        this.maxConcurrentRefetches = refetchConcurrencyFor(db);
        // No call-context provider, deliberately. This service is the
        // *no-driver* fallback — the branches below that cannot apply a database
        // auth context either — and without a driver there is no context to
        // build a `beforeQuery` hook from. So a hooked collection's read here
        // refuses rather than being served unnarrowed, which is the direction a
        // fallback has to fail in: the fallbacks above it are already written
        // around not handing out *more* than the path they stand in for.
        this.dataService = new DataService(db, registry);
    }

    /**
     * Restricted role that auth-scoped refetches run as (via `SET LOCAL ROLE`)
     * so RLS `select` policies bind. Set by the bootstrapper alongside
     * `PostgresBackendDriver.rlsUserRole`; undefined when the connection
     * is already subject to RLS natively. Without this, realtime refetches
     * would leak rows the initial (isolated) fetch correctly hid.
     */
    public rlsUserRole?: string;
    /** How a request picks its role and identity settings (`rls`), set with {@link rlsUserRole}. */
    public rlsRequest?: RequestIdentity;

    /**
     * Verbose subscription tracing.
     *
     * Through the logger at `debug`, behind the same switch that lifts the
     * `Failed query:` redaction: these lines quote paths, filters and refetch
     * SQL, and a `console.debug` gated on `NODE_ENV` alone wrote them to stdout
     * whatever `LOG_LEVEL` said, without passing through the one function where
     * redaction lives.
     */
    private debugLog(...args: unknown[]) {
        if (!this.debugEnabled()) return;
        logger.debug(args.map(a => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));
    }

    /**
     * {@link rawQueryLoggingEnabled}, read at most once a second.
     *
     * It reads two environment variables, and `process.env` is a getenv per
     * read: called three or four times per changed row, it was the largest
     * cost of a change notification here — 1.4 µs of every ~3.5 µs per row,
     * so ~1.4 s of event loop for a 1M-row statement. A switch flipped at run
     * time is honoured within a second.
     */
    private debugEnabled(): boolean {
        const now = Date.now();
        if (now - this.debugCheckedAt >= 1000) {
            this.debugFlag = rawQueryLoggingEnabled();
            this.debugCheckedAt = now;
        }
        return this.debugFlag;
    }
    private debugFlag = false;
    private debugCheckedAt = -Infinity;

    setDataDriver(driver: DataDriver) {
        this.driver = driver;
    }

    /**
     * The live subscriptions by the id their client gave them — for tests and
     * diagnostics. Two clients may use one id; this view shows the last.
     */
    get subscriptions(): ReadonlyMap<string, Subscription> {
        return new Map([...this._subscriptions.values()].map((subscription) => [subscription.subscriptionId, subscription]));
    }

    // =============================================================================
    // Subscription registry and refetch groups
    // =============================================================================

    /** The internal key of `subscriptionId` as `clientId` named it. */
    private subscriptionKey(clientId: string, subscriptionId: string): string {
        return `${clientId}\u0000${subscriptionId}`;
    }

    /**
     * The group a subscription's refetch belongs to. Socket subscriptions that
     * would run the same read as the same principal share one; an in-process
     * listener is always alone — see {@link SubscriptionGroup}.
     */
    private groupKeyFor(
        key: string,
        shared: boolean,
        target: { type: "collection" | "single"; path: string; id?: string | number; collectionRequest?: StoredCollectionRequest; include?: IncludeSpec; etag?: boolean; authContext?: SubscriptionAuthContext }
    ): string {
        if (!shared) return `listener\u0000${key}`;
        return canonicalJson({
            type: target.type,
            path: target.path,
            id: target.type === "single" ? String(target.id) : undefined,
            // Two readers of one row asking for different relations are two
            // reads: one frame cannot answer both.
            include: target.type === "single" ? target.include : undefined,
            // A frame with a tag and one without are two frames. Left out
            // when not asked, so those groups keep the key they always had.
            etag: target.type === "single" && target.etag === true ? true : undefined,
            request: target.type === "collection" ? (target.collectionRequest ?? {}) : undefined,
            principal: principalOf(target.authContext)
        });
    }

    /**
     * Register (or replace) a subscription under `key`, in its group and in
     * every index that finds it.
     */
    private registerSubscription(key: string, subscription: Subscription): void {
        const previous = this._subscriptions.get(key);
        if (previous) this.leaveGroup(key, previous);
        this._subscriptions.set(key, subscription);

        let owned = this.subscriptionsByClient.get(subscription.clientId);
        if (!owned) this.subscriptionsByClient.set(subscription.clientId, owned = new Set());
        owned.add(key);

        let group = this.groups.get(subscription.groupKey);
        if (!group) {
            group = {
                key: subscription.groupKey,
                path: subscription.path,
                table: this.collectionSlugAt(subscription.path) ?? subscription.path,
                failures: 0,
                type: subscription.type,
                ...(subscription.type === "single" ? { id: String(subscription.id), include: subscription.include, etag: subscription.etag } : {}),
                collectionRequest: subscription.collectionRequest,
                authContext: subscription.authContext,
                members: new Set(),
                pending: new Set(),
                lastChangeAt: 0
            };
            this.groups.set(group.key, group);
            if (group.type === "collection") this.indexPrefilter(group);
            const [index, address] = group.type === "collection"
                ? [this.collectionGroupsByPath, group.path]
                : [this.singleGroupsByAddress, `${group.path}\u0000${group.id}`];
            let bucket = index.get(address);
            if (!bucket) index.set(address, bucket = new Set());
            bucket.add(group);
            if (group.type === "collection") {
                this.markListGroupUnscheduled(group);
            } else {
                let onPath = this.singleGroupsByPath.get(group.path);
                if (!onPath) this.singleGroupsByPath.set(group.path, onPath = new Set());
                onPath.add(group);
            }
            this.indexUnderRows(group);
        }
        group.members.add(key);

        // Counted once per registration; `leaveGroup` above took the replaced
        // one's count back.
        const held = this.subscribedPaths.get(subscription.path);
        if (held) held.count++;
        else this.subscribedPaths.set(subscription.path, { slug: this.collectionSlugAt(subscription.path), count: 1 });
    }

    /** Remember an in-process subscription by its caller's id — see {@link inProcessKeysById}. */
    private indexInProcess(subscriptionId: string, key: string): void {
        let keys = this.inProcessKeysById.get(subscriptionId);
        if (!keys) this.inProcessKeysById.set(subscriptionId, keys = new Set());
        keys.add(key);
    }

    /** Remove the subscription under `key` from everything that holds it. */
    private dropSubscription(key: string): void {
        const subscription = this._subscriptions.get(key);
        this.subscriptionCallbacks.delete(key);
        if (!subscription) return;
        this._subscriptions.delete(key);
        const inProcess = this.inProcessKeysById.get(subscription.subscriptionId);
        if (inProcess?.delete(key) && inProcess.size === 0) this.inProcessKeysById.delete(subscription.subscriptionId);
        this.leaveGroup(key, subscription);
        const owned = this.subscriptionsByClient.get(subscription.clientId);
        owned?.delete(key);
        if (owned?.size === 0) this.subscriptionsByClient.delete(subscription.clientId);
    }

    /** Take `subscription` out of its group and path count; a group left empty goes, timer and all. */
    private leaveGroup(key: string, subscription: Subscription): void {
        const held = this.subscribedPaths.get(subscription.path);
        if (held && --held.count <= 0) this.subscribedPaths.delete(subscription.path);

        const group = this.groups.get(subscription.groupKey);
        if (!group) return;
        group.members.delete(key);
        if (group.pending !== "all") group.pending.delete(key);
        if (group.members.size > 0) return;
        if (group.timer) clearTimeout(group.timer);
        if (group.recountTimer) clearTimeout(group.recountTimer);
        this.refetchQueue.delete(group);
        group.abandoned?.abort();
        this.groups.delete(group.key);
        this.unindexUnderRows(group);
        const [index, address] = group.type === "collection"
            ? [this.collectionGroupsByPath, group.path]
            : [this.singleGroupsByAddress, `${group.path}\u0000${group.id}`];
        const bucket = index.get(address);
        bucket?.delete(group);
        if (bucket?.size === 0) index.delete(address);
        if (group.type === "single") {
            const onPath = this.singleGroupsByPath.get(group.path);
            onPath?.delete(group);
            if (onPath?.size === 0) this.singleGroupsByPath.delete(group.path);
        }
        if (group.type === "collection") {
            this.unscheduledListGroups.get(group.path)?.delete(group);
            this.unscheduledPlainListGroups.get(group.path)?.delete(group);
            this.unindexPrefilter(group);
            if (!this.collectionGroupsByPath.has(group.path)) {
                this.unscheduledListGroups.delete(group.path);
                this.unscheduledPlainListGroups.delete(group.path);
                this.listPathChangedAt.delete(group.path);
            }
        }
    }

    private indexUnderRows(group: SubscriptionGroup): void {
        group.under = undefined;
        if (!isNestedPath(group.path)) return;
        const segments = splitPathSegments(group.path);
        const under: [string, string][] = [];
        for (let i = 1; i < segments.length - 1; i += 2) {
            const path = joinDataPath(segments.slice(0, i));
            const slug = this.collectionSlugAt(path);
            if (slug) under.push([slug, this.storedId(path, segments[i])]);
        }
        group.under = under;
        for (const [slug, id] of under) {
            let rows = this.groupsUnderRow.get(slug);
            if (!rows) this.groupsUnderRow.set(slug, rows = new Map());
            let groups = rows.get(id);
            if (!groups) rows.set(id, groups = new Set());
            groups.add(group);
        }
    }

    private unindexUnderRows(group: SubscriptionGroup): void {
        for (const [slug, id] of group.under ?? []) {
            const rows = this.groupsUnderRow.get(slug);
            const groups = rows?.get(id);
            groups?.delete(group);
            if (groups?.size === 0) rows?.delete(id);
            if (rows?.size === 0) this.groupsUnderRow.delete(slug);
        }
    }

    /**
     * Compile `group`'s pre-filter and index it under its narrowest
     * condition. Only for a list on a table's own path: a nested list's rows
     * are chosen by its parent, which a change to the row does not describe.
     */
    private indexPrefilter(group: SubscriptionGroup): void {
        group.prefilter = undefined;
        if (isNestedPath(group.path)) return;
        let table: RuntimeTable | undefined;
        try {
            table = this.registry.tableAt(group.path);
        } catch {
            return;
        }
        if (!table) return;
        const prefilter = compileListPrefilter(
            table,
            group.collectionRequest ?? {},
            // The table's own alone: a related table's runs on the rows an
            // `include` attaches, and a list with one has no pre-filter.
            hasAfterRead(resolveTableHooks(this.registry, group.path))
        );
        if (!prefilter) return;
        group.prefilter = prefilter;
        let index = this.prefilterIndex.get(group.path);
        if (!index) this.prefilterIndex.set(group.path, index = new Map());
        let entry = index.get(prefilter.index.field);
        if (!entry) index.set(prefilter.index.field, entry = { kind: prefilter.index.kind, buckets: new Map() });
        for (const value of prefilter.index.accepts) {
            let bucket = entry.buckets.get(value);
            if (!bucket) entry.buckets.set(value, bucket = new Set());
            bucket.add(group);
        }
    }

    private unindexPrefilter(group: SubscriptionGroup): void {
        const prefilter = group.prefilter;
        if (!prefilter) return;
        const index = this.prefilterIndex.get(group.path);
        const entry = index?.get(prefilter.index.field);
        if (!index || !entry) return;
        for (const value of prefilter.index.accepts) {
            const bucket = entry.buckets.get(value);
            bucket?.delete(group);
            if (bucket?.size === 0) entry.buckets.delete(value);
        }
        if (entry.buckets.size === 0) index.delete(prefilter.index.field);
        if (index.size === 0) this.prefilterIndex.delete(group.path);
    }

    /**
     * Whether a list open here on `path` is asked only about the rows its
     * filter admits. A write then says which row it replaced: without the old
     * values every such list looks again. Of this instance alone, as a write's
     * image is: the others are told the row's address.
     *
     * @outsidePromise Between the driver's own parts.
     */
    narrowsListsOn(path: string): boolean {
        return this.prefilterIndex.has(isNestedPath(path) ? this.collectionSlugAt(path) ?? path : path);
    }

    /**
     * The columns the filters of those lists compare, or `undefined` with none
     * open: all that a write of many rows keeps of each row it replaces.
     *
     * @outsidePromise Between the driver's own parts.
     */
    listFilterFields(path: string): string[] | undefined {
        const index = this.prefilterIndex.get(path);
        if (!index) return undefined;
        const fields = new Set<string>();
        for (const { buckets } of index.values()) {
            for (const groups of buckets.values()) {
                for (const { prefilter } of groups) {
                    for (const { field } of prefilter?.conjuncts ?? []) fields.add(field);
                }
            }
        }
        return [...fields];
    }

    /**
     * The pre-filtered list groups on `path` that `image` may reach, or
     * `undefined` when the change cannot say which value it had in a field
     * groups are indexed by — then every group on the path is asked, as for
     * a change with no image at all.
     */
    private groupsReachedBy(index: PrefilterIndex, image: RowChangeImage): Set<SubscriptionGroup> | undefined {
        const reached = new Set<SubscriptionGroup>();
        for (const [field, entry] of index) {
            const keys: string[] = [];
            for (const version of [image.before, image.after]) {
                if (version === null) continue;
                if (version === undefined) return undefined;
                const key = imageIndexKey(version, field, entry.kind);
                if (key === undefined) return undefined;
                keys.push(key);
            }
            for (const key of keys) {
                for (const group of entry.buckets.get(key) ?? []) {
                    if (group.prefilter && changeMayReach(group.prefilter, image)) reached.add(group);
                }
            }
        }
        return reached;
    }

    /** See {@link unscheduledListGroups}. */
    private markListGroupUnscheduled(group: SubscriptionGroup): void {
        let unscheduled = this.unscheduledListGroups.get(group.path);
        if (!unscheduled) this.unscheduledListGroups.set(group.path, unscheduled = new Set());
        unscheduled.add(group);
        if (group.prefilter) return;
        let plain = this.unscheduledPlainListGroups.get(group.path);
        if (!plain) this.unscheduledPlainListGroups.set(group.path, plain = new Set());
        plain.add(group);
    }

    /**
     * Ask for a refetch of `group` once changes have been quiet for the
     * debounce window — for every member, or only for `member` — and in any
     * case no later than {@link REFETCH_MAX_WAIT_MS} after the first of them.
     *
     * The window is measured from the last change, as a debounce is, but the
     * timer is not re-armed per change: a 10k-row statement is 10k changes,
     * and re-arming a timer per change per group was work in proportion to
     * both. A change only moves the timestamp; the timer, when it fires early,
     * waits out the rest.
     */
    private scheduleGroupRefetch(group: SubscriptionGroup, member?: string): void {
        if (member === undefined) group.pending = "all";
        else if (group.pending !== "all") group.pending.add(member);
        const now = Date.now();
        group.lastChangeAt = now;
        group.firstPendingAt ??= now;
        // A group already waiting for a slot needs no timer: its read starts
        // after this change, and answers it.
        if (!group.timer && !this.refetchQueue.has(group)) this.armGroupTimer(group, RealtimeService.REFETCH_DEBOUNCE_MS);
    }

    private armGroupTimer(group: SubscriptionGroup, delayMs: number): void {
        group.timer = setTimeout(() => {
            group.timer = undefined;
            if (this.groups.get(group.key) !== group) return;
            const now = Date.now();
            // A pre-filtered group's clock is its own: it is scheduled by the
            // changes that reach it, not by every change on the path.
            const lastChangeAt = group.type === "collection" && !group.prefilter
                ? Math.max(group.lastChangeAt, this.listPathChangedAt.get(group.path) ?? 0)
                : group.lastChangeAt;
            const quietFor = now - lastChangeAt;
            const waitedFor = now - (group.firstPendingAt ?? now);
            if (quietFor < RealtimeService.REFETCH_DEBOUNCE_MS && waitedFor < this.refetchMaxWaitMs) {
                this.armGroupTimer(group, Math.min(
                    RealtimeService.REFETCH_DEBOUNCE_MS - quietFor,
                    this.refetchMaxWaitMs - waitedFor
                ));
                return;
            }
            this.refetchQueue.add(group);
        }, delayMs);
    }

    /**
     * Whether a read of `path` that ended in `error` is given up — see
     * {@link isFinalRefetchFailure} — or the path leads to no table, as one
     * through a relation that does not exist.
     */
    private isFinalFailure(error: unknown, path: string, group: SubscriptionGroup | undefined): boolean {
        return isFinalRefetchFailure(error, group?.failures ?? 0) || this.collectionSlugAt(path) === undefined;
    }

    /**
     * Read `group` again for `keys`, whose read failed for a reason that may
     * pass, unless they have left. Nothing else would: a change asks once.
     */
    private noteFailedRead(group: SubscriptionGroup | undefined, keys: string[]): boolean {
        if (!group || this.groups.get(group.key) !== group) return false;
        const waiting = keys.filter((key) => group.members.has(key));
        if (waiting.length === 0) return false;
        group.failures++;
        if (group.pending !== "all") for (const key of waiting) group.pending.add(key);
        return true;
    }

    /** The first read of the subscription under `key` failed: read it again, unless it would only fail again. */
    private retryFirstRead(key: string, subscription: Subscription, canDeliver: DeliveryCheck, final: boolean): void {
        if (final || canDeliver.isMoot()) return;
        const group = this.groups.get(subscription.groupKey);
        if (group && this.noteFailedRead(group, [key])) this.refetchQueue.retry(group);
    }

    /**
     * One read for the group, delivered to each member it is for.
     *
     * Each member still claims its own delivery slot before the read and
     * checks it after (see {@link beginDelivery}), so a member that left, was
     * replaced or was overtaken while the read ran is skipped exactly as it
     * was when it had a read of its own. A socket frame is serialised once and
     * only its subscription id differs per member.
     *
     * A read that failed leaves those members waiting for the next, and they
     * are told so once: see {@link RefetchQueue}.
     */
    private async refetchGroup(group: SubscriptionGroup): Promise<RefetchOutcome> {
        const keys = group.pending === "all" ? [...group.members] : [...group.pending];
        group.pending = new Set();
        group.firstPendingAt = undefined;
        // A change from here on is one this read may not have seen.
        if (group.type === "collection" && this.groups.get(group.key) === group) this.markListGroupUnscheduled(group);

        const targets: Array<{ key: string; subscription: Subscription; canDeliver: DeliveryCheck; callback?: (data: Record<string, unknown>[] | Record<string, unknown> | null) => void }> = [];
        for (const key of keys) {
            const subscription = this._subscriptions.get(key);
            if (!subscription || subscription.groupKey !== group.key) continue;
            if (subscription.clientId === "driver") {
                const callback = this.subscriptionCallbacks.get(key);
                if (!callback) continue;
                targets.push({ key, subscription, canDeliver: this.beginDelivery(key, subscription), callback });
            } else if (this.clients.has(subscription.clientId)) {
                targets.push({ key, subscription, canDeliver: this.beginDelivery(key, subscription) });
            }
        }
        if (targets.length === 0) return "none";

        // Past the read, a failure is the frame's or the listener's own.
        let delivering = false;
        try {
            if (group.type === "collection") {
                const request = group.collectionRequest ?? {};
                const toSockets = targets.some((target) => !target.callback);
                const { rows, meta } = await this.fetchCollectionWithAuth(group.path, request, group.authContext, { meta: toSockets, group });
                delivering = true;
                let frame: { body: string; digest: string } | undefined;
                for (const target of targets) {
                    if (!target.canDeliver()) continue;
                    if (target.callback) {
                        target.subscription.toldFailure = undefined;
                        target.callback(rows);
                        continue;
                    }
                    frame ??= this.dataFrame(this.collectionFrameTail(rows, group.path, meta));
                    this.sendDataFrame(target.subscription, "collection_update", frame);
                }
                // A count is all such a frame has to say, and it could not be taken.
                if (request.countOnly && meta?.partial) return this.noteFailedRead(group, targets.map((target) => target.key)) ? "failed" : "none";
            } else {
                const { row, etag } = await this.fetchEntityFrame(group.path, group.id!, group.authContext, group.include, group.etag === true);
                delivering = true;
                let frame: { body: string; digest: string } | undefined;
                for (const target of targets) {
                    if (!target.canDeliver()) continue;
                    if (target.callback) {
                        target.subscription.toldFailure = undefined;
                        target.callback(row);
                        continue;
                    }
                    frame ??= this.dataFrame(this.singleFrameTail(row, etag));
                    this.sendDataFrame(target.subscription, "single_update", frame);
                }
            }
            group.failures = 0;
            return "answered";
        } catch (error) {
            const final = delivering || this.isFinalFailure(error, group.path, group);
            const waiting = targets.filter((target) => !target.canDeliver.isMoot()).map((target) => target.key);
            for (const target of targets) {
                if (target.callback) {
                    this.reportDriverFetchFailure(target.subscription, target.canDeliver, error, final);
                } else {
                    this.reportSocketFetchFailure(target.subscription.clientId, target.subscription.subscriptionId, group.path, error, target.canDeliver, target.subscription, final);
                }
            }
            if (!final && this.noteFailedRead(group, waiting)) return "failed";
            group.failures = 0;
            return "none";
        }
    }

    /**
     * The first frame of `subscription`, from a read shared with the members
     * of its group that subscribe while it still waits for a connection.
     *
     * After a deploy every open page subscribes again at once, and each asked
     * the question its group shares. Only a read that has not begun is
     * joined: one that has may not see a row this subscriber wrote just before
     * subscribing. So nobody is shown older rows than their own read would
     * have found, nor waits longer for them.
     */
    private firstFrame(subscription: Subscription, read: (first: FirstRead) => Promise<FirstFrame>): Promise<FirstFrame> {
        const group = this.groups.get(subscription.groupKey);
        if (!group) return read({ begun: () => undefined });
        if (group.opening) return group.opening;
        let begun = false;
        const close = () => {
            begun = true;
            group.opening = undefined;
            group.abandoned = undefined;
        };
        const abandoned = group.abandoned = new AbortController();
        // Nothing else opens one while this is set, so `close` clears its own.
        const reading = read({
            begun: () => { if (!begun) close(); },
            served: { signal: () => abandoned.signal, writing: false }
        }).finally(() => { if (!begun) close(); });
        if (!begun) group.opening = reading;
        return reading;
    }

    /**
     * Claim a delivery slot for a subscription, before doing the work.
     *
     * Returns the check to run immediately before delivering. It refuses in
     * three cases, all of which used to deliver:
     *
     * - **Out of order.** A newer refetch has already delivered, so this one is
     *   stale — the subscriber would go back to the state before the change.
     * - **Unsubscribed.** The subscription was cancelled while the fetch was in
     *   flight. The `has(subscriptionId)` check the debounced refetches ran
     *   *before* the await cannot answer this; only a check after it can.
     * - **Replaced.** The same id can name a *different* subscription by the
     *   time a fetch lands — a re-subscribe overwrites the map entry, and the
     *   old filter's rows would be delivered to the new subscriber.
     *
     * The last two are identity, not presence: the map has to still hold *this
     * exact object*, not merely something under this id.
     *
     * A failure goes through the same slot, by `mayReportFailure()`: an error
     * frame from a stale, cancelled or replaced fetch would mark a view that
     * already shows newer rows as failed, or fail another subscription's view.
     * It also answers yes to the delivery that already claimed the slot, since
     * that is the send itself failing (a row that will not serialise) after the
     * check passed and before anything reached the subscriber.
     */
    private beginDelivery(key: string, subscription: Subscription): DeliveryCheck {
        const seq = ++subscription.started;
        const canDeliver = () => {
            if (this._subscriptions.get(key) !== subscription) return false;
            if (seq <= subscription.delivered) return false;
            subscription.delivered = seq;
            return true;
        };
        const mayReportFailure = () =>
            canDeliver() || (this._subscriptions.get(key) === subscription && subscription.delivered === seq);
        const isMoot = () => this._subscriptions.get(key) !== subscription || subscription.delivered > seq;
        return Object.assign(canDeliver, { mayReportFailure, isMoot });
    }

    /**
     * Start an in-process listener: register it, then deliver its first rows.
     *
     * The first fetch runs here, as the subscriber and through a delivery slot,
     * the way every refetch after it does. `PostgresBackendDriver.listen*` used
     * to run it themselves, outside this service, and got all three wrong: a
     * listener on `withAuth(user)` read its first rows on the owner connection,
     * so it was handed rows its policies deny; a slow first fetch landed over a
     * newer refetch, and after an unsubscribe; and a row listener never heard a
     * `null`. The subscriber's identity is part of the request because a
     * subscription registered first and stamped with it afterwards has a first
     * fetch that ran before the stamp.
     *
     * No `authContext` reads as the anonymous user, first fetch and refetches
     * alike — see {@link fetchCollectionWithAuth}.
     */
    startDataDriverSubscription(
        subscriptionId: string,
        request: DataDriverSubscriptionRequest,
        callback: (data: Record<string, unknown>[] | Record<string, unknown> | null) => void
    ): void {
        this.debugLog("📋 [RealtimeService] Starting DataDriver subscription:", subscriptionId, request.authContext ? "(with auth)" : "(no auth)");
        const key = this.subscriptionKey("driver", subscriptionId);
        const subscription: Subscription = {
            subscriptionId,
            clientId: "driver",
            groupKey: this.groupKeyFor(key, false, request),
            ...request,
            started: 0,
            delivered: 0
        };
        this.registerSubscription(key, subscription);
        this.indexInProcess(subscriptionId, key);
        this.subscriptionCallbacks.set(key, callback);
        void this.deliverFirstToDataDriver(key, subscription, callback);
    }

    private async deliverFirstToDataDriver(
        key: string,
        subscription: Subscription,
        callback: (data: Record<string, unknown>[] | Record<string, unknown> | null) => void
    ): Promise<void> {
        // Claimed before the fetch, as the socket's first fetch claims it: this
        // is the oldest read, so a refetch started while it runs outranks it.
        const canDeliver = this.beginDelivery(key, subscription);
        let delivering = false;
        try {
            const data = subscription.type === "collection"
                ? (await this.fetchCollectionWithAuth(subscription.path, subscription.collectionRequest ?? {}, subscription.authContext, { meta: false })).rows
                : (await this.fetchEntityWithAuth(subscription.path, String(subscription.id), subscription.authContext, subscription.include)) ?? null;
            delivering = true;
            if (canDeliver()) callback(data);
        } catch (error) {
            const final = delivering || this.isFinalFailure(error, subscription.path, this.groups.get(subscription.groupKey));
            this.reportDriverFetchFailure(subscription, canDeliver, error, final);
            this.retryFirstRead(key, subscription, canDeliver, final);
        }
    }

    // =============================================================================
    // RealtimeProvider Interface Methods
    // =============================================================================

    /**
     * Subscribe to collection changes (RealtimeProvider interface)
     */
    subscribeToCollection(
        subscriptionId: string,
        config: CollectionSubscriptionConfig,
        callback?: (rows: Record<string, unknown>[]) => void,
        onError?: (error: unknown) => void
    ): void {
        const key = this.subscriptionKey(config.clientId, subscriptionId);
        const target = {
            type: "collection" as const,
            path: config.path,
            collectionRequest: {
                filter: config.filter as Record<string, unknown> | undefined,
                orderBy: config.orderBy,
                order: config.order,
                limit: config.limit,
                startAfter: config.startAfter as Record<string, unknown> | undefined,
                databaseId: config.databaseId,
                searchString: config.searchString,
                searchExplain: config.searchExplain
            }
        };
        this.registerSubscription(key, {
            subscriptionId,
            clientId: config.clientId,
            groupKey: this.groupKeyFor(key, false, target),
            ...target,
            onError,
            started: 0,
            delivered: 0
        });
        this.indexInProcess(subscriptionId, key);

        if (callback) {
            this.subscriptionCallbacks.set(key, callback as (data: Record<string, unknown>[] | Record<string, unknown> | null) => void);
        }
    }

    /**
     * Subscribe to single row changes (RealtimeProvider interface)
     */
    subscribeToOne(
        subscriptionId: string,
        config: SingleSubscriptionConfig,
        callback?: (row: Record<string, unknown> | null) => void,
        onError?: (error: unknown) => void
    ): void {
        const key = this.subscriptionKey(config.clientId, subscriptionId);
        const target = { type: "single" as const, path: config.path, id: this.storedId(config.path, config.id) };
        this.registerSubscription(key, {
            subscriptionId,
            clientId: config.clientId,
            groupKey: this.groupKeyFor(key, false, target),
            ...target,
            onError,
            started: 0,
            delivered: 0
        });
        this.indexInProcess(subscriptionId, key);

        if (callback) {
            this.subscriptionCallbacks.set(key, callback as (data: Record<string, unknown>[] | Record<string, unknown> | null) => void);
        }
    }

    /**
     * Unsubscribe an in-process subscription (RealtimeProvider interface).
     *
     * By id alone, because the in-process callers hold nothing else — so a
     * socket's subscription under the same id is not this one, and is left
     * alone. A socket ends its own through the `unsubscribe` frame.
     */
    unsubscribe(subscriptionId: string): void {
        for (const key of [...(this.inProcessKeysById.get(subscriptionId) ?? [])]) {
            const subscription = this._subscriptions.get(key);
            if (!subscription || this.clients.has(subscription.clientId)) continue;
            this.dropSubscription(key);
        }
    }

    // =============================================================================
    // WebSocket Client Management
    // =============================================================================

    addClient(clientId: string, ws: RealtimeClientSocket) {
        this.clients.set(clientId, ws);

        ws.on("close", () => {
            this.removeClient(clientId);
        });

        ws.on("error", (error) => {
            logger.error("WebSocket error for client", { detail: clientId, error });
            this.removeClient(clientId);
        });
    }

    // Public method to handle messages from external sources (like main WebSocket handler)
    async handleClientMessage(clientId: string, message: WebSocketMessage, authContext?: SubscriptionAuthContext) {
        await this.handleMessage(clientId, message, authContext);
    }

    /** Record what a socket opted into when it opened. See `socket-opt-ins.ts`. */
    setClientOptIns(clientId: string, optIns: ReadonlySet<string>): void {
        this.clientOptIns.set(clientId, optIns);
    }

    /**
     * Record whether this socket's SDK reads the 1.0 error frames, as its
     * `AUTHENTICATE` named it (`client: "js/<version>"`; see
     * `clientReadsNewWireShapes` in `@corabase/server`). Until then — and for
     * a socket that never signs in — it is sent the frames it always was.
     */
    setClientWireShapes(clientId: string, newShapes: boolean): void {
        if (newShapes) this.newWireShapeClients.add(clientId);
        else this.newWireShapeClients.delete(clientId);
    }

    async removeClient(clientId: string) {
        this.clients.delete(clientId);
        this.clientOptIns.delete(clientId);
        this.newWireShapeClients.delete(clientId);
        this.trafficByClient.delete(clientId);

        // Remove all subscriptions and callbacks for this client; a group it
        // was the last member of goes with its pending refetch.
        for (const key of [...(this.subscriptionsByClient.get(clientId) ?? [])]) {
            this.dropSubscription(key);
        }

        // The shared rows go before the announcement, not after it. Every
        // `removePresence` below publishes a departure — to local members and
        // over the bus — while `sendPresenceState` answers a *newly arriving*
        // subscriber from this table. Announcing first leaves a window where the
        // table still lists someone who has left: a client hydrating inside it is
        // handed the ghost, and the diff that would have corrected it was
        // broadcast before that client existed, so it holds the ghost until the
        // TTL sweep rather than for the length of one statement.
        //
        // One statement for every channel the client was in, rather than one per
        // channel below — a disconnect is the common case, not a rare one. The
        // subscription and timer cleanup above stays synchronous on purpose: it
        // is what leaks if the database is slow, and it owes nothing to the
        // shared table. With no bus configured this is a no-op that never awaits
        // a query, and so is it for a client that never tracked presence here:
        // it has no rows.
        if (this.presenceTrackers.delete(clientId)) {
            await this.presenceStoreOp(clientId, (store) => store.removeClient(clientId), "client removal");
        }

        // Remove from the broadcast channels it joined
        for (const channel of [...(this.channelsByClient.get(clientId) ?? [])]) {
            const members = this.channels.get(channel);
            if (members?.has(clientId)) {
                members.delete(clientId);
                this.removePresence(clientId, channel, { skipStore: true });
                if (members.size === 0) this.forgetChannel(channel);
            }
        }
        this.channelsByClient.delete(clientId);

        // And from every presence it still holds
        for (const channel of [...(this.presenceByClient.get(clientId) ?? [])]) {
            this.removePresence(clientId, channel, { skipStore: true });
        }
        this.presenceByClient.delete(clientId);
    }

    /** Record that `clientId` is in `channel`, in a reverse index — see {@link channelsByClient}. */
    private indexClientChannel(index: Map<string, Set<string>>, clientId: string, channel: string): void {
        let channels = index.get(clientId);
        if (!channels) index.set(clientId, channels = new Set());
        channels.add(channel);
    }

    private unindexClientChannel(index: Map<string, Set<string>>, clientId: string, channel: string): void {
        const channels = index.get(clientId);
        if (!channels) return;
        channels.delete(channel);
        if (channels.size === 0) index.delete(clientId);
    }

    private async handleMessage(clientId: string, message: WebSocketMessage, authContext?: SubscriptionAuthContext) {
        const payload = message.payload as Record<string, unknown> | undefined;
        switch (message.type) {
            case "subscribe_collection":
                await this.handleCollectionSubscription(clientId, message.payload as RealTimeListenCollectionProps, authContext);
                break;
            case "subscribe_one":
                await this.handleEntitySubscription(clientId, message.payload as RealTimeListenEntityProps, authContext);
                break;
            case "unsubscribe":
                await this.handleUnsubscribe(clientId, message.subscriptionId!);
                break;

            // ── Broadcast Channels & Presence ──
            //
            // One arm for all of them, because every one has to pass the same
            // gate and a switch with seven arms is a place to forget it once.
            // See `handleChannelMessage`.
            case "join_channel":
            case "leave_channel":
            case "broadcast":
            case "channel_history":
            case "presence_track":
            case "presence_untrack":
            case "presence_state":
                await this.handleChannelMessage(clientId, message.type, payload, authContext);
                break;

            default:
                this.sendError(clientId, "Unknown message type " + message.type, message.subscriptionId, undefined, undefined, "UNKNOWN_MESSAGE_TYPE");
        }
    }

    /**
     * Whether `clientId` is a socket this service still holds.
     *
     * A frame reaches this service after the socket door has awaited — the
     * identity recheck, the data rate limiter — and a channel frame may await
     * again for its authorizer. A client that closed inside one of those awaits
     * was already removed by `removeClient`, which runs on `close`, so whatever
     * its frame registers now is never cleaned up: a subscription that keeps
     * its group and its refetches for the life of the process, or a membership
     * that keeps a channel alive with nobody in it. Checked synchronously
     * before the registration, so nothing can close the socket in between.
     */
    private socketIsOpen(clientId: string): boolean {
        return this.clients.has(clientId);
    }

    /**
     * Refuse a new subscription past the socket's ceiling, and say so.
     *
     * Every collection subscription is a refetch on every write to its
     * collection, so a socket allowed to open them without limit could turn
     * each write anyone makes into tens of thousands of transactions. Replacing
     * a subscription the socket already holds — the same id again — is not a
     * new one and always passes. Returns whether the subscription may go ahead.
     */
    private admitSubscription(clientId: string, subscriptionId: string): boolean {
        const held = this.subscriptionsByClient.get(clientId);
        if (!held || held.size < this.maxSubscriptionsPerSocket) return true;
        if (held.has(this.subscriptionKey(clientId, subscriptionId))) return true;
        const message =
            `This connection already holds ${held.size} subscriptions, the most one connection may hold ` +
            `(REALTIME_MAX_SUBSCRIPTIONS_PER_SOCKET, or realtime.maxSubscriptionsPerSocket). Unsubscribe from one first.`;
        logger.warn(`[RealtimeService] Refused a subscription for ${clientId}: ${held.size} held, ceiling ${this.maxSubscriptionsPerSocket}`);
        this.sendError(clientId, message, subscriptionId, "TOO_MANY_SUBSCRIPTIONS");
        return false;
    }

    private async handleCollectionSubscription(clientId: string, request: RealTimeListenCollectionProps, authContext?: SubscriptionAuthContext) {
        const subscriptionId = request.subscriptionId;
        const key = this.subscriptionKey(clientId, subscriptionId);
        // Out here so the `catch` can check it. It is claimed before the fetch
        // starts, so a failed fetch always has one.
        let canDeliver: DeliveryCheck | undefined;
        let registered: Subscription | undefined;
        let delivering = false;

        if (!this.socketIsOpen(clientId)) return;

        try {
            // Early validation: ensure the requested collection exists in the registry
            const served = this.registry.tableAt(request.path);
            if (!served) {
                // The tables there are go to the log only: the caller may be
                // anonymous, and no other door tells them.
                const registered = this.registry.tables().map(table => table.slug).join(", ");
                const msg = `Table not found: '${request.path}'.`;
                logger.error(`[RealtimeService] ${msg} Registered: [${registered}]`);
                this.sendError(clientId, msg, subscriptionId, undefined, undefined, "TABLE_NOT_FOUND");
                return;
            }

            if (!this.admitSubscription(clientId, subscriptionId)) return;

            // A vector search cannot be served here, and the parameter used to
            // be read for one thing only — the limit default below — and then
            // dropped: the stored request carries no `vectorSearch` and the
            // refetch has no branch for one. So `.vectorSearch(…).listen()`
            // delivered an ordinary `id DESC` listing, with no `_distance` and
            // no error, forever. Refusing says what the silence did not.
            if (request.vectorSearch) {
                const msg =
                    "Realtime subscriptions do not support vector search: a subscription is re-run on every " +
                    "matching write, and nothing here computes distances. Use `.vectorSearch(...).find()` for " +
                    "the query, and subscribe without it if you need live updates.";
                logger.warn(`[RealtimeService] ${msg}`);
                this.sendError(clientId, msg, subscriptionId, "VECTOR_SEARCH_NOT_LIVE");
                return;
            }

            // Bound the client-supplied limit with the SAME guarantee the REST
            // ingress applies (`resolveClientListLimit`): default an absent
            // limit by mode, refuse one above the ceiling. A subscription is
            // re-fetched on every matching write, so an unbounded one is a DoS
            // amplified per write — resolve it once and reuse for the stored
            // request and the initial fetch.
            //
            // Refusing matters more here than on the REST route: a
            // `collection_update` frame carries rows and nothing else — no
            // `total`, no `hasMore` — so a subscriber handed a quietly smaller
            // page has no way at all to learn it is not seeing the collection.
            let boundedLimit: number;
            try {
                boundedLimit = resolveClientListLimit(request.limit);
            } catch (e) {
                if (!(e instanceof ListLimitError)) throw e;
                logger.warn(`[RealtimeService] Refused subscription to '${request.path}': ${e.message}`);
                this.sendError(clientId, e.message, subscriptionId, "INVALID_LIMIT");
                return;
            }

            // The sort arrives as whatever JSON the client put in the frame, so
            // its *shape* is checked here the way the REST ingress checks the
            // query parameter. Unchecked, a malformed entry reads as a field
            // name that resolves to no column, and under lenient unknown-field
            // handling the subscription then streams rows in no order at all
            // while reporting nothing wrong.
            let orderBy: OrderByTuple[] | undefined;
            try {
                orderBy = parseOrderBySpecStrict(request.orderBy, request.order);
            } catch (e) {
                if (!(e instanceof OrderBySpecError)) throw e;
                logger.warn(`[RealtimeService] Refused subscription to '${request.path}': ${e.message}`);
                this.sendError(clientId, e.message, subscriptionId, e.code);
                return;
            }

            // The filter, read by the codec every other door uses — REST,
            // MCP, the socket's request frames, the in-process SDK — so a
            // two-element value array is an implicit `in` here too, and an
            // operator-shaped typo is refused by name rather than compiled.
            let filter: FilterValues<string> | undefined;
            try {
                filter = request.filter ? deserializeFilter(request.filter) : undefined;
            } catch (e) {
                if (!(e instanceof UnknownFilterOperatorError)) throw e;
                logger.warn(`[RealtimeService] Refused subscription to '${request.path}': ${e.message}`);
                this.sendError(clientId, e.message, subscriptionId, e.code);
                return;
            }

            // No filter, sort or projection over a field the subscriber may not
            // read — the rule `GET` and the socket's request frames apply. The
            // strip keeps the value out of every frame; a subscription filtered
            // on it would still answer, row by row, whether it matches. Judged
            // against the subscriber's roles, and `anon` for a socket that never
            // signed in: an absent viewer is the trusted server plane. The
            // request itself, with the sort as parsed above — not a re-listed
            // copy of some of its keys, which is how the stored `include`
            // went unchecked while every refetch applied it.
            try {
                // `page` sits beside the offset it was resolved to; see below.
                windowOffset({ offset: request.offset }, boundedLimit);
                assertReadRequestReadable(
                    { ...request, filter, orderBy },
                    served,
                    { roles: authContext?.roles ?? ["anon"] },
                    this.registry
                );
            } catch (e) {
                if (!(e instanceof ApiError)) throw e;
                logger.warn(`[RealtimeService] Refused subscription to '${request.path}': ${e.message}`);
                this.sendError(clientId, e.message, subscriptionId, e.code);
                return;
            }

            // Store subscription with full request parameters and auth context for RLS
            const collectionRequest: StoredCollectionRequest = {
                filter,
                logical: request.logical,
                orderBy,
                order: request.order,
                limit: boundedLimit,
                // The SDK's `listen()` sends `page` beside the `offset` it
                // resolved from it, so the two agree and `page` decides here.
                // A caller's own `page` + `offset` never gets this far: the
                // SDK refuses the pair (`PAGE_WITH_OFFSET`) before sending, as
                // the REST parser does — one window, one rule.
                offset: request.page != null && request.page > 0
                    ? (request.page - 1) * boundedLimit
                    : request.offset,
                startAfter: request.startAfter as Record<string, unknown> | undefined,
                searchString: request.searchString,
                searchExplain: request.searchExplain,
                // Stored, so every refetch answers the same query the
                // initial fetch did. A field declared on the incoming props
                // and not stored here is accepted over the wire and then
                // silently ignored — which is what `offset` and `logical`
                // both were.
                include: request.include,
                fields: request.fields,
                distinct: request.distinct,
                ...(request.countOnly === true && { countOnly: true })
            };
            const target = { type: "collection" as const, path: request.path, collectionRequest, authContext };
            registered = {
                subscriptionId,
                clientId,
                groupKey: this.groupKeyFor(key, true, target),
                ...target,
                started: 0,
                delivered: 0
            };
            const subscription = registered;
            this.registerSubscription(key, subscription);

            // The subscription is registered before this fetch runs, so a write
            // arriving in that window starts a refetch of its own — with nothing
            // ordering the two. Claim a slot first: this fetch is the oldest, so
            // if the refetch answers first, this one no longer delivers.
            canDeliver = this.beginDelivery(key, subscription);

            // Send initial data. Built from the request the subscription just
            // stored, so the first answer and every refetch after it cannot
            // describe different queries.
            const frame = await this.firstFrame(subscription, async (first) => {
                const { rows, meta } = await this.fetchCollectionWithAuth(
                    request.path,
                    subscription.collectionRequest!,
                    authContext,
                    { meta: true, first }
                );
                return { ...this.dataFrame(this.collectionFrameTail(rows, request.path, meta)), partial: meta?.partial };
            });

            delivering = true;
            if (canDeliver()) this.sendDataFrame(subscription, "collection_update", frame);
            if (collectionRequest.countOnly && frame.partial) this.retryFirstRead(key, subscription, canDeliver, false);

        } catch (error) {
            const final = delivering || this.isFinalFailure(error, request.path, registered && this.groups.get(registered.groupKey));
            this.reportSocketFetchFailure(clientId, subscriptionId, request.path, error, canDeliver, registered ?? this._subscriptions.get(key), final);
            if (registered && canDeliver) this.retryFirstRead(key, registered, canDeliver, final);
        }
    }

    private async handleEntitySubscription(clientId: string, request: RealTimeListenEntityProps, authContext?: SubscriptionAuthContext) {
        const subscriptionId = request.subscriptionId;
        const key = this.subscriptionKey(clientId, subscriptionId);
        // As in the collection case: claimed before the fetch, checked in the `catch`.
        let canDeliver: DeliveryCheck | undefined;
        let registered: Subscription | undefined;
        let delivering = false;

        if (!this.socketIsOpen(clientId)) return;

        try {
            // Early validation: ensure the requested collection exists in the registry
            const served = this.registry.tableAt(request.path);
            if (!served) {
                // The tables there are go to the log only: the caller may be
                // anonymous, and no other door tells them.
                const registered = this.registry.tables().map(table => table.slug).join(", ");
                const msg = `Table not found: '${request.path}'.`;
                logger.error(`[RealtimeService] ${msg} Registered: [${registered}]`);
                this.sendError(clientId, msg, subscriptionId, undefined, undefined, "TABLE_NOT_FOUND");
                return;
            }

            if (!this.admitSubscription(clientId, subscriptionId)) return;

            // The relations it asks for are read as the subscriber, under the
            // check a list subscription's `include` passes (and `GET /:id`'s).
            try {
                assertReadRequestReadable(
                    { include: request.include },
                    served,
                    { roles: authContext?.roles ?? ["anon"] },
                    this.registry
                );
            } catch (e) {
                if (!(e instanceof ApiError)) throw e;
                logger.warn(`[RealtimeService] Refused subscription to '${request.path}': ${e.message}`);
                this.sendError(clientId, e.message, subscriptionId, e.code);
                return;
            }

            // Store subscription in memory with auth context for RLS. The
            // `include` is stored with it, so every refetch reads what the
            // first frame did: without one, a row's frames carried no to-many
            // relation at all, and the record form opened by URL showed a
            // many-to-many field empty — saving it then unlinked every row.
            const target = {
                type: "single" as const,
                path: request.path,
                id: this.storedId(request.path, request.id),
                include: request.include,
                ...(request.etag === true && { etag: true }),
                authContext
            };
            registered = {
                subscriptionId,
                clientId,
                groupKey: this.groupKeyFor(key, true, target),
                ...target,
                started: 0,
                delivered: 0
            };
            const subscription = registered;
            this.registerSubscription(key, subscription);

            // Same race as the collection case: a write landing between the
            // registration above and this fetch starts a refetch that can answer
            // first, and this one must not overwrite it afterwards.
            canDeliver = this.beginDelivery(key, subscription);

            // Send initial data
            const frame = await this.firstFrame(subscription, async (first) => {
                const { row, etag } = await this.fetchEntityFrame(
                    request.path,
                    String(request.id),
                    authContext,
                    request.include,
                    subscription.etag === true,
                    first
                );
                return this.dataFrame(this.singleFrameTail(row, etag));
            });

            delivering = true;
            if (canDeliver()) this.sendDataFrame(subscription, "single_update", frame);

        } catch (error) {
            const final = delivering || this.isFinalFailure(error, request.path, registered && this.groups.get(registered.groupKey));
            this.reportSocketFetchFailure(clientId, subscriptionId, request.path, error, canDeliver, registered ?? this._subscriptions.get(key), final);
            if (registered && canDeliver) this.retryFirstRead(key, registered, canDeliver, final);
        }
    }

    /**
     * Answer a subscriber's failed fetch with an error frame, through the slot
     * its rows would have used.
     *
     * The error is always logged (`sanitizeErrorForClient` does that), but the
     * frame goes out only while this fetch holds the newest slot. A failed
     * straggler used to send one regardless. The client routes errors by
     * `subscriptionId`, so it called `onError` for a view already showing newer
     * rows, or for the subscription that replaced this one under the same id.
     *
     * A read that is tried again says so once: the subscriber is told when its
     * rows stop being current, and the next rows end it.
     *
     * With no slot, the subscribe failed before its fetch began. That part runs
     * synchronously, so nothing else can have answered the request yet.
     */
    private reportSocketFetchFailure(
        clientId: string,
        subscriptionId: string,
        path: string,
        error: unknown,
        canDeliver: DeliveryCheck | undefined,
        subscription: Subscription | undefined,
        final: boolean
    ) {
        if (subscription && canDeliver && this.knowsOfFailure(subscription, final)) return;
        const sanitized = sanitizeErrorForClient(error, path);
        if (canDeliver && !canDeliver.mayReportFailure()) return;
        this.sendError(clientId, sanitized.message, subscriptionId, sanitized.code);
        // The subscriber now shows an error: the rows it last had are news again.
        if (subscription && subscription.subscriptionId === subscriptionId && subscription.clientId === clientId) {
            subscription.lastFrame = undefined;
            if (canDeliver) subscription.toldFailure = final ? "final" : "retrying";
        }
    }

    /** Whether the subscriber has already heard this failure, and has had no rows since. */
    private knowsOfFailure(subscription: Subscription, final: boolean): boolean {
        return subscription.toldFailure !== undefined && (!final || subscription.toldFailure === "final");
    }

    /**
     * End a subscription that reads a column `authContext` may not read, and
     * say so.
     *
     * Everything the subscribe frame was judged on, judged again: a list's
     * filter, sort, projection and `include`, and a row's `include`. An
     * `include` that filters or sorts its target on a field the roles may not
     * read still answers that predicate in every frame — which related rows
     * come back is the answer.
     */
    private async endIfUnreadable(
        clientId: string, subscription: Subscription, authContext: SubscriptionAuthContext | undefined
    ): Promise<boolean> {
        const request = subscription.type === "collection" ? subscription.collectionRequest : undefined;
        const judged = request
            ? {
                // Stored from the subscription's own request, which carried it as one.
                filter: request.filter as FilterValues<string>,
                logical: request.logical,
                orderBy: request.orderBy,
                fields: request.fields,
                include: request.include
            }
            : subscription.type === "single" ? { include: subscription.include } : undefined;
        const served = judged && this.registry.tableAt(subscription.path);
        if (!served) return false;
        try {
            assertReadRequestReadable(judged, served, { roles: authContext?.roles ?? ["anon"] }, this.registry);
            return false;
        } catch (e) {
            if (!(e instanceof ApiError)) throw e;
            await this.handleUnsubscribe(clientId, subscription.subscriptionId);
            this.sendError(clientId, e.message, subscription.subscriptionId, e.code);
            return true;
        }
    }

    /**
     * Re-judge everything a socket holds open as the identity it has now.
     *
     * A socket re-authenticates on every session refresh, and when a role is
     * taken away, a tenant claim removed or a different account signs in, the
     * next token says so. Requests read as the new identity at once; the
     * subscriptions kept refetching as the one they were opened with, so a
     * demoted user went on receiving editor-only or another tenant's rows for
     * as long as the view stayed mounted.
     *
     * Each of this client's subscriptions is replaced by one carrying the new
     * identity — a replacement, so a refetch already running as the old one
     * cannot deliver — and refetched, so the view narrows now rather than at
     * the next write. A subscription whose filter, sort or projection names a
     * field the new roles may not read is ended with the refusal a new
     * subscription would get. Channel memberships are put to the authorizer
     * again, when one is installed, and left when it refuses.
     *
     * `refuse` is the scope check of a credential that narrows its session: a
     * subscription or channel whose opening frame it would refuse now is ended
     * with that refusal. All of them before anything here waits, so no row is
     * delivered on one after its scope was seen to be gone.
     */
    async rescopeClient(
        clientId: string,
        authContext: SubscriptionAuthContext,
        refuse?: (type: string, payload: Record<string, unknown>) => { code?: string; message: string } | undefined
    ): Promise<void> {
        if (refuse) this.endRefusedByScope(clientId, refuse);
        const principal = canonicalJson(principalOf(authContext));
        for (const key of [...(this.subscriptionsByClient.get(clientId) ?? [])]) {
            const subscription = this._subscriptions.get(key);
            if (!subscription) continue;
            if (await this.endIfUnreadable(clientId, subscription, authContext)) continue;

            // The same principal — a token refresh, which the SDK sends about
            // hourly — reads the same rows: the subscription stays as it is,
            // in its group, with nothing to refetch. Everything a refetch
            // binds is in the comparison, so this decides only whether to
            // look again, never what is shown. The readability check above
            // still ran: the collection's rules may have changed since.
            if (canonicalJson(principalOf(subscription.authContext)) === principal) continue;

            // A new identity is a new group: the read it shares is now the one
            // its new principal's subscriptions run.
            const rescoped: Subscription = {
                ...subscription,
                authContext,
                groupKey: this.groupKeyFor(key, true, { ...subscription, authContext }),
                started: 0,
                delivered: 0
            };
            this.registerSubscription(key, rescoped);
            const group = this.groups.get(rescoped.groupKey);
            if (group) this.scheduleGroupRefetch(group, key);
        }

        const authorizer = this.channelAuthorizer;
        if (!authorizer) return;
        for (const channel of [...(this.channelsByClient.get(clientId) ?? [])]) {
            if (!this.channels.get(channel)?.has(clientId)) continue;
            let allowed: boolean;
            try {
                allowed = await authorizer({ channel, action: "join", clientId, user: authContext });
            } catch (error) {
                logger.error(`❌ [Channels] Authorizer threw re-checking "${channel}" after a sign-in — leaving it`, { error });
                allowed = false;
            }
            if (!allowed) {
                this.leaveChannel(clientId, channel);
                this.denyChannelAction(clientId, channel, "join", "refused by the channel authorizer for the identity this socket signed in as");
            }
        }
    }

    /** End each subscription and channel membership of `clientId` whose opening frame `refuse` turns away. */
    private endRefusedByScope(
        clientId: string,
        refuse: (type: string, payload: Record<string, unknown>) => { code?: string; message: string } | undefined
    ): void {
        for (const key of [...(this.subscriptionsByClient.get(clientId) ?? [])]) {
            const subscription = this._subscriptions.get(key);
            if (!subscription) continue;
            const refused = subscription.type === "collection"
                ? refuse("subscribe_collection", { ...subscription.collectionRequest, path: subscription.path })
                : refuse("subscribe_one", { path: subscription.path, include: subscription.include });
            if (!refused) continue;
            this.dropSubscription(key);
            this.sendError(clientId, refused.message, subscription.subscriptionId, refused.code);
        }
        for (const channel of [...(this.channelsByClient.get(clientId) ?? [])]) {
            const refused = refuse("join_channel", { channel });
            if (!refused) continue;
            this.leaveChannel(clientId, channel);
            this.sendError(clientId, refused.message, undefined, refused.code, channel);
        }
    }

    /**
     * End a socket's own subscription. Only its own: the id is the client's,
     * so another socket's subscription under the same id is a different one.
     */
    private async handleUnsubscribe(clientId: string, subscriptionId: string) {
        this.dropSubscription(this.subscriptionKey(clientId, subscriptionId));
    }

    /**
     * Enhanced notification method that handles nested relation updates.
     * @param broadcast When true (default), also sends a pg_notify so other instances
     *                  pick up the change. Set to false when handling an incoming
     *                  cross-instance notification to avoid infinite loops.
     * @param origin `"app"` (default) — a Corabase-API mutation on this instance;
     *               `"cdc"` — a database-level change observed via CDC (any writer,
     *               any instance). The origin drives de-duplication: an app emit
     *               records the change so this instance can suppress the matching
     *               CDC echo, while an unmatched CDC event is delivered normally.
     */
    /**
     * @param image What the change is known to have done to the row, by column
     *   key — see `realtime-prefilter.ts`. It narrows which list groups on
     *   `path` refetch, never what any of them receives. Absent, all of them do.
     */
    async notifyUpdate(path: string, id: string, row: Record<string, unknown> | null, databaseId?: string, broadcast = true, origin: "app" | "cdc" = "app", image?: RowChangeImage) {
        this.debugLog("🔔 [RealtimeService] notifyUpdate called for path:", path, "id:", id, "isDelete:", row === null, "origin:", origin);

        // De-duplicate against database-level CDC. The app path (a mutation made
        // through the Corabase API) fans out locally AND, once CDC is active, the
        // same committed change is echoed back to this instance via the WAL /
        // trigger stream. Record app emits so we can drop that echo here; deliver
        // any CDC event we did not originate (external writes, other instances).
        // The same row under the other paths a subscriber can address it by —
        // see `aliasPaths`.
        const aliases = this.aliasPaths(path);
        // A captured change carries the id the database wrote; a write made
        // through the API may carry the one its caller typed.
        if (origin !== "cdc") id = this.storedId(path, id);

        let echoOf: AppEmit | undefined;
        if (this.cdcActive) {
            const key = this.dedupKey(path, id, databaseId);
            if (origin === "cdc") {
                echoOf = this.consumeAppEmit(key);
                if (echoOf) this.debugLog("🔁 [RealtimeService] CDC echo of a local app mutation: only lists it did not ask look again:", key);
                else this.noteUnpairedCdc(key);
            } else if (this.expectsEcho(key, image)) {
                this.markAppEmit(key, image);
                // CDC reports the change under the table's own collection, so a
                // write through a nested path echoes back under the root one.
                // The aliases below have already delivered it there.
                if (isNestedPath(path)) {
                    const root = aliases.find(alias => !isNestedPath(alias));
                    if (root) this.markAppEmit(this.dedupKey(root, id, databaseId), image);
                }
            }
        }

        // Get all paths that need to be notified - the direct path plus any parent paths
        const pathsToNotify = [path];

        // If this is a nested relation path (like "posts/70/tags"), also notify parent paths
        if (path.includes("/") && path.split("/").length > 1) {
            const parentPaths = this.getParentPaths(path);
            pathsToNotify.push(...parentPaths);
            this.debugLog(`🔗 [RealtimeService] Nested path detected. Will notify paths: ${pathsToNotify.join(", ")}`);
        }

        // Process each path that needs notification
        for (const notifyPath of pathsToNotify) {
            this.notifyPathUpdate(notifyPath, path, id, notifyPath === path && !isNestedPath(path) ? image : undefined, echoOf);
        }

        // Each alias is an address of this very row, so its single-row
        // subscribers match by id exactly as the written path's do.
        for (const alias of aliases) {
            this.notifyPathUpdate(alias, alias, id, image, echoOf);
        }
        this.notifyUnderRow(path, id, echoOf);
        // Change capture reports a link written at the junction table's own
        // address like any other. Without it this is the only word of one, and
        // an instance told of the write knows its address alone.
        if (!this.cdcActive) await this.notifyListsLinkedAt(path);

        // Broadcast to other instances via pg_notify (only for local mutations).
        // When CDC is active it IS the cross-instance channel — every instance
        // observes every commit through the change stream — so the legacy
        // per-mutation broadcast is redundant (and would double-deliver). Skip it.
        //
        // Not awaited: the changes of one burst — a bulk save announces each
        // row after commit, one `notifyUpdate` at a time — go out together, a
        // few notifications instead of one round trip per row ahead of the
        // response.
        if (broadcast && this.broadcasting && !this.cdcActive) {
            this.broadcastChange(path, id, databaseId).catch((err) => {
                logger.error("❌ [RealtimeService] Failed to broadcast change via pg_notify", { error: err });
            });
        }

        this.debugLog("🔔 [RealtimeService] notifyUpdate completed for path:", path);
    }

    /**
     * Notify subscriptions for a specific path.
     *
     * **A subscriber only ever receives rows re-read under its own scope.**
     * `row` is used to decide *that* something changed, never to say *what* —
     * every delivery below goes through a refetch that binds the subscription's
     * own auth context.
     *
     * It used to be conditional. The CDC path already did the right thing: it
     * discards the captured tuple and emits `{_corabase_invalidated: true}`, and
     * that marker selected the refetch branch. But the marker is produced in
     * exactly two places, and the *other* side of each branch here shipped the
     * row it was handed straight to the socket. Two of the three entry paths
     * took that side — every API mutation (`PostgresBackendDriver.save` passes
     * the row it just wrote, read under the **writer's** scope) and the legacy
     * cross-instance LISTEN handler (which re-reads on the owner connection,
     * bypassing RLS altogether). Path matching was the only filter applied: the
     * subscription's own `filter`/`logical` was never evaluated, and any
     * `afterRead` redaction was the writer's rather than the reader's.
     *
     * A single-row subscription was the sharpest case. `subscribe_one` on a row
     * RLS denies is accepted and answered `null`; the next update then pushed
     * the full row with no later correction. The collection variant was merely
     * papered over ~300 ms later by the debounced refetch — after the bytes had
     * already reached the browser.
     *
     * The same defect was found and fixed on another driver in `065e2b615`;
     * this is the Postgres half, stated as one rule rather than three patched
     * branches.
     *
     * The cost is the instant row-level patch that used to precede the refetch:
     * cross-tab feedback now waits for the debounce. That is the price of not
     * being able to know, without asking the database as this subscriber,
     * whether this subscriber may see the row at all.
     *
     * @param echoOf The app write this captured change is taken to be the echo
     *   of. A group whose refetch is still to start is left to it, clock and
     *   all: that read sees every commit captured so far, whoever made it.
     *   Only the groups the write never asked, or that have read since, are
     *   asked again.
     */
    private notifyPathUpdate(notifyPath: string, originalPath: string, id: string, image?: RowChangeImage, echoOf?: AppEmit) {
        this.debugLog(`📡 [RealtimeService] Notifying path: ${notifyPath} (original: ${originalPath})`);

        // Every list on the path may have changed — but every changed row of a
        // statement says so, and the lists' answer is one refetch each however
        // many rows asked. A row only moves the path's debounce clock and
        // schedules the groups that have no refetch pending yet; it used to
        // visit every group on the path, so a 100k-row UPDATE on a list open
        // as 1,000 principals was 100M visits, ~3.9 s of event loop no socket
        // or request on this instance got past.
        //
        // A change whose image says which rows it touched schedules the
        // pre-filtered groups it can reach and no other: a list of
        // `owner_id == A` is not asked to look again when B's row changes.
        // A change it cannot judge — no image, or one that leaves out a field
        // groups are indexed by — asks every group on the path, as before.
        if (this.collectionGroupsByPath.has(notifyPath)) {
            if (!echoOf) this.listPathChangedAt.set(notifyPath, Date.now());
            // The row as the app write left it is what a change after it
            // started from, when the capture does not say.
            const judged: RowChangeImage | undefined = image && image.before === undefined && echoOf?.judged
                ? { before: echoOf.after, after: image.after }
                : image;
            const index = judged ? this.prefilterIndex.get(notifyPath) : undefined;
            const reached = index && judged ? this.groupsReachedBy(index, judged) : undefined;
            // An echo that carries too little to judge (a capture trigger sends
            // the key alone) is taken at its word: the write asked the lists
            // it reaches, and asking all of them for each echo would undo
            // the pre-filter for every write made here.
            if (reached || echoOf?.judged) {
                const plain = this.unscheduledPlainListGroups.get(notifyPath);
                if (plain?.size) {
                    const unscheduled = this.unscheduledListGroups.get(notifyPath);
                    for (const group of plain) {
                        this.scheduleGroupRefetch(group);
                        unscheduled?.delete(group);
                    }
                    plain.clear();
                }
                for (const group of reached ?? []) {
                    if (!echoOf || !this.refetchIsDue(group)) this.scheduleGroupRefetch(group);
                }
            } else {
                const unscheduled = this.unscheduledListGroups.get(notifyPath);
                if (unscheduled?.size) {
                    for (const group of unscheduled) this.scheduleGroupRefetch(group);
                    unscheduled.clear();
                }
                this.unscheduledPlainListGroups.get(notifyPath)?.clear();
            }
        }
        // A single-row subscription is asked only at the written path, and
        // only for its own row: a parent path is a different record. Its
        // bucket is per row already.
        if (notifyPath !== originalPath) return;
        // A change that names no row may be to any of them.
        const singles = id === ANY_ROW
            ? this.singleGroupsByPath.get(notifyPath)
            : this.singleGroupsByAddress.get(`${notifyPath}\u0000${id}`);
        for (const group of singles ?? []) {
            if (!echoOf || !this.refetchIsDue(group)) this.scheduleGroupRefetch(group);
        }
    }

    /**
     * Ask what is open under a changed row to look again. A row that is
     * deleted, that a policy no longer shows a subscriber, or that moved to
     * another parent takes everything under it along, and one that comes back
     * brings it back. Nobody whose rows stay the same is sent anything.
     */
    private notifyUnderRow(path: string, id: string, echoOf?: AppEmit): void {
        if (this.groupsUnderRow.size === 0) return;
        const rows = this.groupsUnderRow.get(this.collectionSlugAt(path) ?? "");
        if (!rows) return;
        // A change that names no row may be to any of them.
        const changed = id === ANY_ROW ? [...rows.values()] : [rows.get(id) ?? []];
        for (const groups of changed) {
            for (const group of groups) {
                if (!echoOf || !this.refetchIsDue(group)) this.scheduleGroupRefetch(group);
            }
        }
    }

    /** Whether every member of `group` is waiting for a read that has not started. */
    private refetchIsDue(group: SubscriptionGroup): boolean {
        return group.pending === "all" && group.firstPendingAt !== undefined;
    }

    /**
     * Tell an in-process listener its refetch failed, through the slot the
     * rows would have used.
     *
     * The two driver-refetch `catch` blocks used to log and stop, so the
     * listener heard nothing and kept its last rows as if they were current.
     * The error goes to it as thrown: this is trusted server code, and the
     * masking on the socket path is for clients. The slot keeps a failed
     * straggler from reporting over newer rows, and keeps a failure away from
     * a subscription that was cancelled or replaced while it ran.
     */
    private reportDriverFetchFailure(
        subscription: Subscription,
        canDeliver: DeliveryCheck,
        error: unknown,
        final: boolean
    ) {
        if (this.knowsOfFailure(subscription, final)) return;
        logger.error(`❌ [RealtimeService] Error in a fetch for DataDriver subscription ${subscription.subscriptionId}`, { error });
        if (!canDeliver()) return;
        subscription.toldFailure = final ? "final" : "retrying";
        if (!subscription.onError) return;
        try {
            subscription.onError(error);
        } catch (listenerError) {
            // Contained: this runs in a timer, where a throw would be an
            // unhandled rejection.
            logger.error(`❌ [RealtimeService] onError threw for DataDriver subscription ${subscription.subscriptionId}`, { error: listenerError });
        }
    }

    /**
     * Run `work` in a read-only transaction as `auth`, opened as a request's
     * read is: on a pg pool the identity goes in front of each query, in the
     * same round trip, with no `BEGIN` or `COMMIT` of its own
     * (`pipelined-transaction.ts`). A write costs one such read for every list
     * it reaches, and each was five round trips on a connection the requests
     * share where one or two do. Any other handle opens it statement by statement.
     *
     * `first.begun` is called with the connection in hand and nothing read yet:
     * whatever was committed before it, the read sees.
     */
    private readTransaction<T>(auth: SubscriptionAuthContext, work: (tx: DrizzleClient) => Promise<T>, first?: FirstRead): Promise<T> {
        const identity = {
            uid: auth.uid,
            roles: auth.roles,
            isAnonymous: auth.isAnonymous === true,
            // A refetch is a read under the same identity, and a
            // tenancy policy reads a claim — without these a
            // subscriber would receive rows the initial GET hid.
            claims: auth.claims
        };
        const role = this.rlsRequest ?? this.rlsUserRole;
        const target = pipelineTarget(this.db);
        if (!target) {
            return this.db.transaction(async (tx) => {
                first?.begun();
                const checkCommits = this.commitVisibility.beginRead();
                const snapshot = await applyAuthContext(tx, identity, role, { snapshot: checkCommits !== undefined });
                if (snapshot !== undefined) checkCommits?.(snapshot);
                return await work(tx);
            }, { accessMode: "read only" });
        }
        const settings = pooledTransactionSettings(target.pool);
        const formats = settings?.searchPath === false ? [{ text: VALUE_FORMATS_LOCAL }] : [];
        const opening = authContextStatement(identity, role, transactionSettingsConfig(settings));
        return runPipelinedTransaction(target.db, target.pool, [...formats, opening], { accessMode: "read only" }, async (tx) => {
            first?.begun();
            const checkCommits = this.commitVisibility.beginRead();
            if (checkCommits) {
                // What this snapshot sees, the queries after it see too.
                const snapshot = snapshotOf(await tx.execute(drizzleSql.raw(`SELECT ${SNAPSHOT_COLUMN}`)));
                if (snapshot !== undefined) checkCommits(snapshot);
            }
            return await work(tx);
        }, undefined, first?.served);
    }

    /**
     * Fetch a collection with optional RLS auth context, and with `meta: true`
     * the `meta` a socket frame carries beside the rows.
     *
     * When authContext is provided, the fetch runs inside a transaction
     * with set_config calls so PostgreSQL RLS policies are enforced. The count
     * behind `meta` runs in that same transaction — one pool acquisition and
     * one `applyAuthContext` per refetch, where it used to take a second
     * transaction of its own — see {@link collectionMeta}.
     */
    private async fetchCollectionWithAuth(
        notifyPath: string,
        collectionRequest: StoredCollectionRequest,
        authContext: SubscriptionAuthContext | undefined,
        options: { meta: boolean; group?: SubscriptionGroup; first?: FirstRead }
    ): Promise<{ rows: Record<string, unknown>[]; meta?: CollectionUpdateMeta }> {
        if (this.driver) {
            // Always wrap in a transaction with session vars, defaulting to anonymous context if missing.
            // Refetches are reads: apply the same GUCs + reader-role downgrade as the
            // driver's read path, so realtime cannot leak rows the initial fetch hid.
            // `READ ONLY` like that path too (here, in the count and in the row
            // refetch): an `afterRead` that writes is refused with 25006 on every
            // request read, and a frame must not be the one door where it commits
            // — once per row, per subscriber, on every change anyone makes.
            const activeAuth = authContext || { uid: ANONYMOUS_USER_ID,
roles: ["anon"] };
            // The subscriber this frame is for, so per-field `access.read` is
            // applied to it. A frame is a read like any other and reaches the
            // same row pipeline; without this the initial `GET` would withhold a
            // field and the first `.listen()` update would hand it over.
            return await withFieldViewer({ roles: activeAuth.roles ?? [] }, async () =>
                await this.readTransaction(activeAuth, async (tx) => {
                    // Bound to the subscriber's own transaction and identity, so
                    // a `beforeQuery` narrows a subscription frame exactly as it
                    // narrows the `find()` that asked the same question. Lazy and
                    // memoized: nothing is built for a collection with no hook.
                    let hookContext: TableHookContext | undefined;
                    const txEntityService = new DataService(
                        tx, this.registry,
                        readingAs(activeAuth, () => (hookContext ??= callbackContextWithin(this.driver, tx, activeAuth)))
                    );
                    // The REST pipeline, not the driver's own fetch — one
                    // query, one include loader, one place search is decided.
                    //
                    // These are the rows a subscriber receives, and a subscriber
                    // asked the same question a `find()` asks — so they are the
                    // same rows, in the same shape, for every consumer on this
                    // wire. The admin panel included: it builds the view model
                    // it renders (dates as `Date`, relations as refs) in the
                    // browser, from the collection config it already has — see
                    // `toViewModelValues` in `buildCorabaseData`. There is no
                    // second wire shape to keep in step with this one.
                    // A count subscription reads no rows: the count below is the frame.
                    const fetchedEntities = collectionRequest.countOnly ? [] : await txEntityService.fetchCollectionForRest(notifyPath, {
                        filter: collectionRequest.filter as FilterValues<string>,
                        // The subscription stored a group; the search branch used to
                        // drop it, so a filtered live search widened to every row
                        // matching the text.
                        logical: collectionRequest.logical,
                        orderBy: collectionRequest.orderBy,
                        order: collectionRequest.order,
                        limit: collectionRequest.limit,
                        offset: collectionRequest.offset,
                        startAfter: collectionRequest.startAfter,
                        searchString: collectionRequest.searchString,
                        searchExplain: collectionRequest.searchExplain,
                        databaseId: collectionRequest.databaseId,
                        fields: collectionRequest.fields,
                        distinct: collectionRequest.distinct
                    }, collectionRequest.include);

                    // `afterRead`, through the driver's one chain: global, the
                    // table's, its columns', and the TARGET table's on every
                    // included row — what the initial fetch of the same rows ran.
                    // Bound to THIS transaction — the subscriber's — see
                    // callbackContextWithin for what this used to be.
                    const rows = await afterReadOnRows(
                        this.registry,
                        resolveTableHooks(this.registry, notifyPath),
                        fetchedEntities,
                        notifyPath,
                        () => callbackContextWithin(this.driver, tx, activeAuth)
                    );

                    // Last, after every hook has had the transaction: a count
                    // that fails leaves it aborted, and its rows are already read.
                    return {
                        rows,
                        meta: options.meta ? await this.collectionMeta(txEntityService, notifyPath, collectionRequest, rows, options.group) : undefined
                    };
                }, options.first)
            );
        }

        // No driver — use dataService directly (no auth wrapping possible).
        // The `logical` group is carried here as well: this branch answers the
        // same subscription as the one above, and a fallback that drops a
        // condition returns *more* rows than the path it stands in for.
        //
        // The field viewer IS established, unlike the database's auth context:
        // the subscriber's roles are in hand either way, and leaving the scope
        // off would make this the one path where a role-restricted field is
        // served to everybody — a fallback that hands out *more* than the path
        // it stands in for, which is the defect the paragraph above describes
        // one clause at a time.
        this.refuseReadHooksWithoutDriver(notifyPath);
        options.first?.begun();
        return await withFieldViewer({ roles: authContext?.roles ?? [] }, async () => {
            const rows = collectionRequest.countOnly ? [] : await this.dataService.fetchCollectionForRest(notifyPath, {
                filter: collectionRequest.filter as FilterValues<string>,
                logical: collectionRequest.logical,
                orderBy: collectionRequest.orderBy,
                order: collectionRequest.order,
                limit: collectionRequest.limit,
                offset: collectionRequest.offset,
                startAfter: collectionRequest.startAfter,
                searchString: collectionRequest.searchString,
                searchExplain: collectionRequest.searchExplain,
                databaseId: collectionRequest.databaseId,
                fields: collectionRequest.fields,
                distinct: collectionRequest.distinct
            }, collectionRequest.include);
            return {
                rows,
                meta: options.meta ? await this.collectionMeta(this.dataService, notifyPath, collectionRequest, rows, options.group) : undefined
            };
        });
    }

    /**
     * Refetch `group` — and so count it again — at `at`, when the total its
     * last frame reused expires. One pending at a time per group.
     */
    private scheduleRecount(group: SubscriptionGroup, at: number): void {
        if (group.recountTimer) return;
        group.recountTimer = setTimeout(() => {
            group.recountTimer = undefined;
            if (this.groups.get(group.key) === group) this.scheduleGroupRefetch(group);
        }, Math.max(0, at - Date.now()) + 1);
    }

    /**
     * The `meta` a `collection_update` frame carries beside its rows, counted
     * through `service` — the subscriber's own transaction, read only, with
     * its auth context and `beforeQuery` narrowing already bound.
     *
     * Frames used to carry rows and primary keys and nothing else, so the
     * client issued a `GET /count` **per push** to fill in a total it needed to
     * render the same list it had just been handed — one extra round trip per
     * write, per subscriber, forever. The refetch already knows the query; it
     * counts once, here, under the same RLS transaction that read the rows, so
     * the total describes the same set they came from.
     *
     * A first page that came back short of its limit *is* the whole set — the
     * same filter, the same narrowing, read as the same principal — so its
     * length is the total and nothing is counted. Not for a later page, a
     * cursor page, a search (whose page and count are not the same query) or
     * a `distinct` read (whose count counts rows, not values): those count.
     */
    private async collectionMeta(
        service: DataService,
        notifyPath: string,
        collectionRequest: StoredCollectionRequest,
        rows: Record<string, unknown>[],
        group?: SubscriptionGroup
    ): Promise<CollectionUpdateMeta> {
        const limit = collectionRequest.limit ?? rows.length;
        const offset = collectionRequest.offset ?? 0;

        const wholeSet = collectionRequest.limit !== undefined && rows.length < collectionRequest.limit &&
            offset === 0 && !collectionRequest.startAfter && !collectionRequest.searchString && !collectionRequest.distinct &&
            // No rows were read, so their number says nothing.
            !collectionRequest.countOnly;

        let total: number;
        // When a big group's total was counted recently enough, it is reused
        // and the frame says when it was taken (see `recountIntervalMs`).
        let totalAsOf: string | undefined;
        const reusable = group?.lastCount;
        if (wholeSet) {
            total = rows.length;
        } else if (reusable && this.recountIntervalMs !== undefined && reusable.total >= this.recountMinRows
            && Date.now() - reusable.at < this.recountIntervalMs) {
            total = reusable.total;
            totalAsOf = new Date(reusable.at).toISOString();
            if (group) this.scheduleRecount(group, reusable.at + this.recountIntervalMs);
        } else {
            try {
                total = await service.count(notifyPath, {
                    filter: collectionRequest.filter as FilterValues<string>,
                    logical: collectionRequest.logical,
                    searchString: collectionRequest.searchString,
                    databaseId: collectionRequest.databaseId
                });
            } catch (error) {
                // A count that failed says nothing about the size of the
                // collection, and a frame with no `meta` is one the client can fall
                // back on. Reporting `rows.length` would claim a page read at
                // offset 10 held two rows.
                // To a count subscription it is the whole answer, and one that
                // would only be refused again is an error, not a gap.
                if (collectionRequest.countOnly && isFinalRefetchFailure(error)) throw error;
                logger.warn(`[RealtimeService] Could not count '${notifyPath}' for a subscription frame`, { error });
                return { limit, offset, hasMore: false, partial: true };
            }
            if (group) group.lastCount = { total, at: Date.now() };
        }

        const last = rows[rows.length - 1];
        // A count reads no rows: there is no next page to it.
        const hasMore = !collectionRequest.countOnly && offset + rows.length < total;
        const nextCursor = (hasMore && last)
            ? this.dataService.cursorFor?.(
                notifyPath, last, normalizeDriverOrderBy(collectionRequest.orderBy, collectionRequest.order)
            )
            : undefined;

        return { total, limit, offset, hasMore, ...(nextCursor && { nextCursor }), ...(totalAsOf && { totalAsOf }) };
    }

    /**
     * A `single_update` frame's row, and — when the subscriber asked — the
     * `ETag` a `GET /:id` of the same row answers.
     *
     * The tag names the row, not the read: `GET` hashes the row as
     * `restFetchService.fetchOneForRest` serves it with no `include`, and a
     * write's `If-Match` is compared against that same rendering. A frame
     * whose relations are loaded therefore takes its tag from a second read
     * without them, read first — as `GET /:id?include=` does — so a write
     * landing between the two leaves the tag older than the body (a 412 the
     * client recovers from) and never newer, which would let an edit made
     * against the older body pass over a change it never saw.
     */
    private async fetchEntityFrame(
        path: string,
        id: string,
        authContext: SubscriptionAuthContext | undefined,
        include: IncludeSpec | undefined,
        withETag: boolean,
        first?: FirstRead
    ): Promise<{ row: Record<string, unknown> | null; etag?: string }> {
        if (!withETag) return { row: (await this.fetchEntityWithAuth(path, id, authContext, include, first)) ?? null };
        const loadsRelations = include !== undefined && !(Array.isArray(include) && include.length === 0);
        const tagged = loadsRelations ? await this.fetchEntityWithAuth(path, id, authContext, undefined, first) : undefined;
        const row = (await this.fetchEntityWithAuth(path, id, authContext, include, first)) ?? null;
        if (!row) return { row };
        let served: RuntimeTable | undefined;
        try {
            served = this.registry.tableAt(path);
        } catch {
            served = undefined;
        }
        const etag = await rowETag(loadsRelations ? tagged : row, served?.descriptor);
        return { row, ...(etag && { etag }) };
    }

    /**
     * Refuse a frame the fallback (no driver) would serve past `afterRead`.
     *
     * The hooks run with a context only the driver can build, so without one
     * they cannot run — and a frame that skips a masking `afterRead` hands out
     * what every other read of the same rows withholds. Refused, naming the
     * table, rather than served raw.
     */
    private refuseReadHooksWithoutDriver(path: string): void {
        if (!afterReadApplies(this.registry, resolveTableHooks(this.registry, path))) return;
        throw new Error(
            `The rows of "${path}" pass through \`afterRead\` hooks, and this realtime service was built without a ` +
            "driver to run them with, so the frame is refused rather than served unmasked. Construct it through the " +
            "Postgres driver (or hand it one with `setDataDriver`)."
        );
    }

    /**
     * Fetch a single row with optional RLS auth context.
     */
    private async fetchEntityWithAuth(
        notifyPath: string,
        id: string | number,
        authContext?: SubscriptionAuthContext,
        include?: IncludeSpec,
        first?: FirstRead
    ): Promise<Record<string, unknown> | undefined> {
        if (this.driver) {
            // Always wrap in a transaction with session vars, defaulting to anonymous context if missing.
            // Same read isolation as collection refetches: GUCs + reader-role downgrade.
            const activeAuth = authContext || { uid: ANONYMOUS_USER_ID,
roles: ["anon"] };
            // The subscriber this frame is for, so per-field `access.read` is
            // applied to it. A frame is a read like any other and reaches the
            // same row pipeline; without this the initial `GET` would withhold a
            // field and the first `.listen()` update would hand it over.
            return await withFieldViewer({ roles: activeAuth.roles ?? [] }, async () =>
                await this.readTransaction(activeAuth, async (tx) => {
                    // Bound to the subscriber's own transaction and identity, so
                    // a `beforeQuery` narrows a subscription frame exactly as it
                    // narrows the `find()` that asked the same question. Lazy and
                    // memoized: nothing is built for a collection with no hook.
                    let hookContext: TableHookContext | undefined;
                    const txEntityService = new DataService(
                        tx, this.registry,
                        () => (hookContext ??= callbackContextWithin(this.driver, tx, activeAuth))
                    );
                    // The one read walk, as the collection refetch reads:
                    // `listenById()` and `findById()` are the same read.
                    let processedEntity = await txEntityService.fetchOneForRest(
                        notifyPath, id, include
                    ) ?? undefined;

                    if (processedEntity) {
                        // The same chain as the collection refetch above.
                        [processedEntity] = await afterReadOnRows(
                            this.registry,
                            resolveTableHooks(this.registry, notifyPath),
                            [processedEntity],
                            notifyPath,
                            () => callbackContextWithin(this.driver, tx, activeAuth)
                        );
                    }

                    return processedEntity;
                }, first)
            );
        }

        // Same reasoning as the collection fallback above: no database auth
        // context is available here, but the subscriber's roles are.
        this.refuseReadHooksWithoutDriver(notifyPath);
        first?.begun();
        return await withFieldViewer(
            { roles: authContext?.roles ?? [] },
            async () => (await this.dataService.fetchOneForRest(notifyPath, id)) ?? undefined
        );
    }

    /**
     * Everything in a `collection_update` frame after its subscription id,
     * serialised once for every member of a group: the rows, the collection's
     * key columns, and the `meta` beside them (see {@link CollectionUpdateMeta}
     * for the round trip that removes). The order is the one
     * {@link CollectionUpdateMessage} declares.
     */
    private collectionFrameTail(rows: Record<string, unknown>[], path: string, meta?: CollectionUpdateMeta): string {
        const tail: Omit<CollectionUpdateMessage, "type" | "subscriptionId"> = {
            rows,
            pks: this.primaryKeysForPath(path),
            ...(meta && { meta })
        };
        return JSON.stringify(tail).slice(1);
    }

    /** Everything in a `single_update` frame after its subscription id. */
    private singleFrameTail(row: Record<string, unknown> | null, etag?: string): string {
        const tail: Omit<SingleUpdateMessage, "type" | "subscriptionId"> = { row, ...(row && etag && { etag }) };
        return JSON.stringify(tail).slice(1);
    }

    /** A frame tail with its {@link frameDigest}, computed once for every member it goes to. */
    private dataFrame(body: string): { body: string; digest: string } {
        return { body, digest: this.frameDigest(body) };
    }

    /**
     * What a subscriber was last sent, in 44 bytes: holding the frames
     * themselves would keep a page of rows per subscriber in memory.
     */
    private frameDigest(body: string): string {
        return createHash("sha256").update(body).digest("base64");
    }

    /**
     * Send a data frame to a socket subscriber — unless it is exactly the one
     * the subscriber was last sent.
     *
     * A write anywhere in a collection refetches every list of it, and the
     * first 50 rows of a 10k-row list come back the same for 99.5% of writes.
     * Each of those frames was sent anyway: ~30 KB per viewer per write,
     * parsed, merged and re-rendered by every client to change nothing. The
     * comparison is per subscriber, because the members of one group need not
     * have been sent the same frame last — one may have joined since.
     */
    private sendDataFrame(subscription: Subscription, type: "collection_update" | "single_update", frame: { body: string; digest: string }): void {
        subscription.toldFailure = undefined;
        if (subscription.lastFrame === frame.digest) return;
        subscription.lastFrame = frame.digest;
        this.sendRaw(
            subscription.clientId,
            `{"type":"${type}","subscriptionId":${JSON.stringify(subscription.subscriptionId)},${frame.body}`
        );
    }

    /**
     * Send a lightweight row-level patch to a collection subscriber.
     * The client can merge this into its cached data for instant feedback.
     *
     * The key columns ride along: the patch names a row by address, and the
     * client has to find that row among the ones it cached — which carry
     * columns and no address. The SDK holds no collection config to derive one
     * from, so this is the only place the mapping can come from.
     */
    /** The key columns of the table at `path`, if they can be resolved. */
    private primaryKeysForPath(path: string): PrimaryKeyInfo[] | undefined {
        try {
            const served = this.registry.tableAt(path);
            if (!served) return undefined;
            const keys = getPrimaryKeys(served, this.registry);
            return keys.length > 0 ? keys : undefined;
        } catch {
            // `tableAt` throws on a path it cannot walk — and this
            // is called for parent paths too, which include entity paths like
            // `posts/1` that name no collection. Telling the subscriber nothing
            // is right here; letting it throw would drop the notification.
            return undefined;
        }
    }

    /**
     * `channel` addresses the error to the channel frame it is about.
     *
     * Without it the client had nowhere to deliver a channel error: channel
     * frames are fire-and-forget, so there is no pending request to reject and
     * no subscription id to match, and `CHANNEL_FORBIDDEN`, `RATE_LIMITED` and
     * the two history failures fell through every branch of the client's
     * message handler into a console warning. The client already routes
     * channel-addressed frames by name — `onChannelMessage(channel, …)` — so
     * naming the channel is all that was missing.
     *
     * Additive on the wire: a client that does not read it behaves as before.
     */
    /**
     * The frame a socket whose SDK reads the 1.0 shapes is sent instead (see
     * {@link setClientWireShapes}): `payload.error` is always
     * `{ message, code }`, as in the `ERROR` and `AUTH_ERROR` frames and the
     * HTTP envelope, and the routing fields (`subscriptionId`, `channel`) are
     * said once, at the top. An older SDK is sent the frame above, whose
     * `payload.error` is a bare string when there is no code, with the text
     * repeated in a top-level `error`. `codeIfNone` is the code the 1.0 frame
     * carries where the older one carried none.
     */
    private sendError(clientId: string, error: string, subscriptionId?: string, code?: string, channel?: string, codeIfNone = "REALTIME_ERROR") {
        if (this.newWireShapeClients.has(clientId)) {
            const frame = {
                type: "error" as const,
                ...(subscriptionId !== undefined && { subscriptionId }),
                ...(channel !== undefined && { channel }),
                payload: { error: { message: error, code: code ?? codeIfNone } }
            };
            this.sendMessage(clientId, frame);
            return;
        }
        const message = {
            type: "error" as const,
            subscriptionId,
            ...(channel !== undefined && { channel }),
            payload: {
                error: code ? { message: error, code } : error,
                ...(channel !== undefined && { channel })
            },
            error
        };
        this.sendMessage(clientId, message);
    }

    private sendMessage(clientId: string, message: CollectionUpdateMessage | SingleUpdateMessage | CollectionPatchMessage | { type: string; subscriptionId?: string; error?: string; payload?: unknown }) {
        this.sendRaw(clientId, JSON.stringify(message));
    }

    /**
     * Send an already-serialised frame to a client, if it is still connected.
     *
     * Every frame to a socket goes through here, so this is where a client
     * that does not read what it is sent is let go of — see
     * {@link terminateIfBacklogged}. Terminated, it closes like any other
     * socket, and {@link removeClient} drops what it held.
     */
    private sendRaw(clientId: string, frame: string) {
        const client = this.clients.get(clientId);
        if (!client || client.readyState !== WebSocket.OPEN) return;
        if (terminateIfBacklogged(client, clientId)) return;
        client.send(frame);
        const bytes = Buffer.byteLength(frame, "utf8");
        socketStats.noteFrameOut(bytes);
        const traffic = this.trafficByClient.get(clientId);
        if (traffic) {
            traffic.frames++;
            traffic.bytes += bytes;
        } else {
            this.trafficByClient.set(clientId, { frames: 1, bytes });
        }
    }

    /**
     * What a socket is in and what it was pushed, for the line its close
     * logs. Read before the socket's own close handler forgets it.
     */
    describeClient(clientId: string): { channels: string[]; framesOut: number; bytesOut: number } {
        const traffic = this.trafficByClient.get(clientId);
        return {
            channels: [...(this.channelsByClient.get(clientId) ?? [])],
            framesOut: traffic?.frames ?? 0,
            bytesOut: traffic?.bytes ?? 0
        };
    }

    /**
     * Extract parent paths from a nested path like "posts/70/tags"
     * Returns ["posts", "posts/70"] for the example above
     */
    /**
     * The other paths a subscriber can address the row written at `path` by.
     *
     * `authors/1/posts` and `posts` are two addresses for the same rows, and
     * subscriptions were matched by the written path's exact string. So a post
     * saved through `authors/1/posts` never reached a subscriber of `posts` or
     * of `posts/43`, and one saved through `posts` never reached a subscriber
     * of `authors/1/posts`, whose list it may just have joined or left.
     *
     * The aliases are the target collection's root path, and every nested path
     * a live subscription holds that lands on the same collection. Each still
     * refetches under its own scope and its own parent, so naming a path here
     * decides only who is asked to look again — never what they are shown.
     */
    private aliasPaths(path: string): string[] {
        const slug = this.collectionSlugAt(path);
        if (!slug) return [];
        const aliases = new Set<string>();
        if (slug !== path) aliases.add(slug);
        // The paths subscriptions hold, each resolved once when it was first
        // subscribed — not every subscription on the server, once per change.
        for (const [subscribed, held] of this.subscribedPaths) {
            if (subscribed === path || aliases.has(subscribed) || !isNestedPath(subscribed)) continue;
            if (held.slug === slug) aliases.add(subscribed);
        }
        return [...aliases];
    }

    /**
     * A row's id as the database spells it. Postgres reads a uuid in any case,
     * and an integer with leading zeros, as the same key; a change reports the
     * stored spelling, and subscriptions are matched to it by text. A part with
     * no one spelling known here (an instant, a decimal) is left as it is.
     */
    private storedId<T extends string | number>(path: string, id: T): T | string {
        if (typeof id === "number" || id === ANY_ROW) return id;
        let served: RuntimeTable | undefined;
        try {
            served = this.registry.tableAt(path);
        } catch {
            return id; // as in `collectionSlugAt`
        }
        const keys = served ? getPrimaryKeys(served, this.registry) : [];
        if (!keys.length) return id;
        const stored = <P extends string>(part: P, i: number): P | string => {
            const kind = served?.columnsByKey.get(keys[i].fieldName)?.type.kind;
            const spelled = kind && canonicalValue(kind, part);
            if (spelled === undefined || kind === "boolean") return part;
            return kind === "uuid" ? spelled.replace(/^(.{8})(.{4})(.{4})(.{4})/, "$1-$2-$3-$4-") : spelled;
        };
        if (keys.length === 1) return stored(id, 0);
        const parts = splitCompositeId(id, keys.length);
        return parts ? joinCompositeId(parts.map(stored)) : id;
    }

    /** The slug of the collection a path lands on, or `undefined` for one that names none. */
    private collectionSlugAt(path: string): string | undefined {
        try {
            return this.registry.tableAt(path)?.slug;
        } catch {
            // A malformed or stale path names no collection, and a
            // notification is not the place to refuse it.
            return undefined;
        }
    }

    private getParentPaths(path: string): string[] {
        const segments = path.split("/").filter(s => s.length > 0);
        const parentPaths: string[] = [];

        // Build parent paths progressively
        for (let i = 1; i < segments.length; i += 2) {
            const parentPath = segments.slice(0, i).join("/");
            if (parentPath) {
                parentPaths.push(parentPath);
            }

            // If there's an row ID, add the path including the row
            if (i + 1 < segments.length) {
                const pathWithEntity = segments.slice(0, i + 1).join("/");
                parentPaths.push(pathWithEntity);
            }
        }

        return parentPaths;
    }

    // =============================================================================
    // Broadcast Channels
    // =============================================================================

    /**
     * Install a channel authorizer — see {@link ChannelAuthorizer}.
     *
     * Nothing in the framework calls this yet: it is the seam a rules API will
     * be built on, kept deliberately separate from the membership floor so the
     * floor holds whether or not anyone uses it.
     */
    setChannelAuthorizer(authorizer: ChannelAuthorizer | undefined): void {
        this.channelAuthorizer = authorizer;
    }

    /** What fits, beside a sequence number or a client's id, in the 2,704 bytes a btree index takes of a row. */
    private static readonly MAX_RETAINED_CHANNEL_NAME_BYTES = 2_600;

    /** Which action each channel frame is asking to perform. */
    private static readonly CHANNEL_ACTIONS: Record<string, ChannelAction> = {
        join_channel: "join",
        broadcast: "broadcast",
        channel_history: "history",
        presence_track: "join",
        presence_state: "presence"
    };

    /**
     * The one door every channel frame comes through.
     *
     * Returns synchronously — and so dispatches synchronously — unless an
     * authorizer is installed. That matters: a client sends `join_channel`,
     * `presence_state` and `channel_history` back to back on connect, and the
     * socket's message handler processes each frame up to its first `await`,
     * so a gate that always yielded would let the reads overtake the join that
     * is about to authorize them.
     */
    private handleChannelMessage(
        clientId: string,
        type: string,
        payload: Record<string, unknown> | undefined,
        authContext?: SubscriptionAuthContext
    ): void | Promise<void> {
        // A channel is named by a non-empty string. Anything else is refused
        // before membership or the authorizer see it: a number `1` is another
        // key in memory than `"1"` but the same rows in the shared presence
        // and history tables, so the authorizer would be asked about one
        // channel and the rows of another read; and a prefix retention rule
        // calls string methods on the name.
        const channel = payload?.channel;
        if (typeof channel !== "string" || channel === "") {
            this.sendError(clientId, "A channel frame needs `channel`, a non-empty string.", undefined, "INVALID_CHANNEL");
            return;
        }
        // Retained messages and the shared presences are stored under the
        // name. One Postgres cannot store used to be joined, and then every
        // broadcast to it refused.
        const unstorable = channel.includes("\u0000")
            ? "A channel's name cannot hold a NUL character."
            : Buffer.byteLength(channel, "utf8") > RealtimeService.MAX_RETAINED_CHANNEL_NAME_BYTES && this.channelHistory?.retentionFor(channel)
                ? `The name of a channel whose messages are kept can take ${RealtimeService.MAX_RETAINED_CHANNEL_NAME_BYTES} bytes at most.`
                : undefined;
        if (unstorable) {
            this.sendError(clientId, unstorable, undefined, "INVALID_CHANNEL", channel);
            return;
        }

        // Leaving and untracking only ever remove the caller's own state, so
        // they need no permission — refusing them could only strand a client.
        if (type === "leave_channel") {
            this.leaveChannel(clientId, channel);
            return;
        }
        if (type === "presence_untrack") {
            this.removePresence(clientId, channel);
            return;
        }

        const action = RealtimeService.CHANNEL_ACTIONS[type];
        const allowed = this.authorizeChannelAction(clientId, channel, action, authContext);
        if (allowed === false) return;
        if (allowed === true) return this.dispatchChannelMessage(clientId, type, channel, payload);
        return allowed.then((ok) => {
            if (ok) return this.dispatchChannelMessage(clientId, type, channel, payload);
        });
    }

    /** Perform an already-authorized channel frame. */
    private dispatchChannelMessage(
        clientId: string,
        type: string,
        channel: string,
        payload: Record<string, unknown> | undefined
    ): void | Promise<void> {
        // An authorizer that answers asynchronously can answer after the
        // socket closed — see `socketIsOpen`.
        if (!this.socketIsOpen(clientId)) return;
        switch (type) {
            case "join_channel":
                this.joinChannel(clientId, channel);
                return;
            case "broadcast":
                this.broadcastToChannel(clientId, channel, payload?.event as string, payload?.payload);
                return;
            case "channel_history":
                return this.handleChannelHistoryRequest(
                    clientId,
                    channel,
                    payload?.sinceSeq as number | undefined,
                    payload?.limit as number | undefined
                );
            case "presence_track":
                // Auto-join the channel so presence works without a separate join
                this.joinChannel(clientId, channel);
                this.trackPresence(clientId, channel, payload?.state as Record<string, unknown> ?? {});
                return;
            case "presence_state":
                this.sendPresenceState(clientId, channel);
                return;
        }
    }

    /**
     * Decide whether a client may perform an action on a channel.
     *
     * **Membership is the floor.** Reading a channel's presence roster, replaying
     * its retained history and broadcasting into it all require that this client
     * has joined it. That is a low bar — joining is open to anyone who can name
     * the channel — but it is not the bar that was there before, which was none
     * at all: `channel_history` and `presence_state` answered any socket about
     * any channel, and a broadcast fanned out to members the sender had never
     * joined. Two internal tables (`cora.channel_presence`,
     * `cora.channel_messages`) are held outside RLS on the strength of this
     * check, so it fails closed: an authorizer that throws refuses the frame.
     *
     * Anything richer than membership belongs in a {@link ChannelAuthorizer};
     * this method is where it is consulted, and the only place.
     */
    private authorizeChannelAction(
        clientId: string,
        channel: string,
        action: ChannelAction,
        authContext?: SubscriptionAuthContext
    ): boolean | Promise<boolean> {
        // Joining is what establishes membership, so it cannot require it.
        if (action !== "join" && !this.channels.get(channel)?.has(clientId)) {
            this.denyChannelAction(clientId, channel, action, "not a member of the channel");
            return false;
        }

        const authorizer = this.channelAuthorizer;
        if (!authorizer) return true;

        let verdict: boolean | Promise<boolean>;
        try {
            verdict = authorizer({ channel, action, clientId, user: authContext });
        } catch (error) {
            logger.error(`❌ [Channels] Authorizer threw for ${action} on "${channel}" — refusing`, { error });
            this.denyChannelAction(clientId, channel, action, "channel authorization failed");
            return false;
        }

        if (typeof verdict === "boolean") {
            if (!verdict) this.denyChannelAction(clientId, channel, action, "refused by the channel authorizer");
            return verdict;
        }

        return verdict.then(
            (ok) => {
                if (!ok) this.denyChannelAction(clientId, channel, action, "refused by the channel authorizer");
                return ok;
            },
            (error) => {
                logger.error(`❌ [Channels] Authorizer rejected for ${action} on "${channel}" — refusing`, { error });
                this.denyChannelAction(clientId, channel, action, "channel authorization failed");
                return false;
            }
        );
    }

    /** Tell the client why its channel frame went nowhere, and say so in the log. */
    private denyChannelAction(clientId: string, channel: string, action: ChannelAction, reason: string): void {
        this.debugLog(`🚫 [Channels] Refused ${action} on "${channel}" for ${clientId}: ${reason}`);
        socketStats.noteRefused("CHANNEL_FORBIDDEN");
        this.sendError(
            clientId,
            `Refused ${action} on channel "${channel}": ${reason}`,
            undefined,
            "CHANNEL_FORBIDDEN",
            channel
        );
    }

    /** Join a broadcast channel */
    joinChannel(clientId: string, channel: string): void {
        if (!this.channels.has(channel)) {
            const members = new Set<string>();
            this.channels.set(channel, members);
            this.announceChannel(channel);
            void this.noteWhereChannelStands(channel, members);
        }
        this.channels.get(channel)!.add(clientId);
        this.indexClientChannel(this.channelsByClient, clientId, channel);
        this.warnIfMemoryBusOnMultiplePods();
        this.debugLog(`📡 [Broadcast] Client ${clientId} joined channel: ${channel}`);
    }

    /**
     * Say something the first time channels are used on a deployment that is
     * demonstrably multi-pod while the bus is still the in-memory default.
     *
     * Every other warning in this subsystem covers a *configured* bus failing —
     * the case where the operator already knew a bus mattered. The common
     * misconfiguration is the opposite one: scaled to two replicas, never
     * touched `realtime.bus`, and broadcast and presence quietly serve a
     * fraction of the room. The evidence is already in the process, so use it.
     */
    private warnIfMemoryBusOnMultiplePods(): void {
        if (this.memoryBusWarned) return;
        if (this.bus.kind !== "memory") return;
        if (!this.foreignInstanceSeen) {
            this.checkForOtherInstances();
            return;
        }
        this.memoryBusWarned = true;
        logger.warn(
            "⚠️ [ChannelBus] Channels are in use with the in-memory bus, but notifications from another " +
            "instance have been seen — this deployment runs more than one process. Broadcast and presence " +
            "reach only the clients connected to this one. Set `realtime.bus` (or REALTIME_CHANNEL_BUS=postgres) " +
            "to make channels cross-instance."
        );
    }

    /**
     * Ask the database whether another process holds a realtime LISTEN
     * connection on it, at most once per {@link OTHER_INSTANCES_CHECK_INTERVAL_MS}.
     *
     * The legacy entity channel proves a second instance with every foreign
     * `sid`, but under change capture — the default — nothing crosses that
     * channel, so the warning above could never fire on exactly the
     * deployments it was written for. Every LISTEN connection names itself
     * (`application_name`, which `pg_stat_activity` shows to any role), so
     * the count is one cheap query. Only a process that listens is asked: a
     * single process with no LISTEN connection has nothing to compare with.
     */
    private checkForOtherInstances(): void {
        if (this.otherInstancesCheck) return;
        if (!this.cdcListener && !this.crossInstanceListener) return;
        const now = Date.now();
        if (this.otherInstancesCheckedAt !== undefined &&
            now - this.otherInstancesCheckedAt < RealtimeService.OTHER_INSTANCES_CHECK_INTERVAL_MS) return;
        this.otherInstancesCheckedAt = now;
        this.otherInstancesCheck = (async () => {
            try {
                const result = await this.db.execute(drizzleSql`
                    SELECT count(*)::int AS n FROM pg_stat_activity
                    WHERE datname = current_database()
                      AND (starts_with(application_name, ${REALTIME_LISTENER_APPLICATION_PREFIX})
                           OR starts_with(application_name, ${LEGACY_REALTIME_LISTENER_APPLICATION_PREFIX}))
                      AND NOT starts_with(application_name, ${this.listenerInstanceName})`);
                const n = Number((result.rows?.[0] as { n?: unknown } | undefined)?.n ?? 0);
                if (n > 0) {
                    this.foreignInstanceSeen = true;
                    this.warnIfMemoryBusOnMultiplePods();
                }
            } catch (error) {
                this.debugLog("[ChannelBus] Could not count other realtime instances", error);
            } finally {
                this.otherInstancesCheck = undefined;
            }
        })();
    }

    /** Drop a channel its last local member left, and what was kept per channel for it. */
    private forgetChannel(channel: string): void {
        this.channels.delete(channel);
        this.channelReached.delete(channel);
        this.oversizedBroadcastWarned.delete(channel);
    }

    /** Leave a broadcast channel */
    leaveChannel(clientId: string, channel: string): void {
        const members = this.channels.get(channel);
        if (members) {
            members.delete(clientId);
            if (members.size === 0) this.forgetChannel(channel);
        }
        this.unindexClientChannel(this.channelsByClient, clientId, channel);
        // Also remove presence
        this.removePresence(clientId, channel);
    }

    /**
     * Broadcast a message to all clients in a channel except the sender.
     *
     * On a channel with no retention rule this is what it always was: a
     * synchronous fan-out to whoever is connected, with no sequence number, no
     * SQL and no await — the body below runs to completion before returning.
     *
     * On a retained channel the message is durably numbered first and only then
     * delivered, through a per-channel queue so that delivery order matches
     * sequence order. That ordering is the whole point: a client that catches up
     * with `sinceSeq` has to arrive at the same state as one that never
     * disconnected.
     */
    broadcastToChannel(clientId: string, channel: string, event: string, payload: unknown): void {
        const retention = this.channelHistory?.retentionFor(channel);
        if (!retention) {
            this.fanOutBroadcast(clientId, channel, event, payload);
            // Other instances get the same frame, but never before the clients
            // on this one: the local fan-out above is synchronous and the
            // publish is not, which is also what keeps the ephemeral path free
            // of any await for a single-instance deployment.
            this.publishBroadcast(clientId, channel, event, payload);
            return;
        }

        const previous = this.channelSendQueues.get(channel) ?? Promise.resolve();
        const next = previous
            // A failed predecessor must not poison the chain — the next message
            // on this channel is independent and still deserves to be sent.
            .catch(() => { /* already reported below */ })
            .then(() => this.persistAndFanOut(clientId, channel, event, payload, retention));

        this.channelSendQueues.set(channel, next);
        void next.finally(() => {
            // Only clear if nothing has queued behind us in the meantime.
            if (this.channelSendQueues.get(channel) === next) this.channelSendQueues.delete(channel);
        });
    }

    /**
     * Number a broadcast, store it, then deliver it.
     *
     * A message that cannot be stored is **not** delivered. Delivering it would
     * put it in front of live subscribers while leaving it absent from every
     * future replay — the two views of the channel would disagree permanently,
     * and no later message could repair the gap. Failing loudly to the sender
     * instead lets it retry, which for an operation stream is the only outcome
     * that keeps clients convergent.
     */
    private async persistAndFanOut(
        clientId: string,
        channel: string,
        event: string,
        payload: unknown,
        retention: ResolvedRetention
    ): Promise<void> {
        // Over the Postgres bus the message is announced by the statement that
        // numbers it, and every instance — this one too — delivers it when the
        // announcement arrives: in commit order, which is sequence order. Fanned
        // out here first, a reader on this instance got this instance's N+1
        // before another's N, and a client that keeps a watermark dropped N for
        // good. The announcement is a pointer, whatever the message's size: any
        // database login can LISTEN, so the body stays in the history table and
        // each instance reads it back. See `ChannelHistoryStore.append`.
        const ordered = this.bus instanceof PostgresChannelBus;
        let seq: number;
        try {
            ({ seq } = await this.channelHistory!.append(channel, event, payload, clientId, ordered ? {
                notifyChannel: CHANNEL_BUS_NOTIFY_CHANNEL,
                legacyNotifyChannel: LEGACY_CHANNEL_BUS_NOTIFY_CHANNEL,
                sid: this.instanceId
            } : undefined));
        } catch (error) {
            logger.error(`❌ [ChannelHistory] Could not persist broadcast on "${channel}" — message dropped`, { error });
            this.sendError(
                clientId,
                `Could not persist broadcast on retained channel "${channel}"`,
                undefined,
                "CHANNEL_HISTORY_WRITE_FAILED",
                channel
            );
            return;
        }

        if (!ordered) {
            this.fanOutBroadcast(clientId, channel, event, payload, seq);
            this.publishBroadcast(clientId, channel, event, payload, seq);
        }

        try {
            await this.channelHistory!.prune(channel, retention);
        } catch (error) {
            // Retention is a housekeeping concern; the message is already
            // delivered and durable, so a failed prune must not surface as a
            // broadcast failure. It will be retried on the next message.
            logger.warn(`⚠️ [ChannelHistory] Prune failed for "${channel}"`, { error });
        }
    }

    /** Deliver a broadcast frame to every member of a channel but the sender. */
    private fanOutBroadcast(clientId: string, channel: string, event: string, payload: unknown, seq?: number): void {
        const members = this.channels.get(channel);
        if (!members) return;

        const message = JSON.stringify({
            type: "broadcast",
            channel,
            event,
            payload,
            ...(seq !== undefined ? { seq } : {})
        });

        for (const memberId of members) {
            if (memberId === clientId) {
                // Never echoed back to the sender. A sender that watches the
                // sequence (`channel_seq`) is told the number its message
                // took instead, so its own message leaves no hole in it: a
                // retained channel's numbers reach every member, one way or
                // the other, and a hole is always a message that was missed.
                if (seq !== undefined && this.clientOptIns.get(memberId)?.has("channel_seq")) {
                    this.sendRaw(memberId, JSON.stringify({ type: "broadcast_ack", channel, seq }));
                }
                continue;
            }
            this.sendRaw(memberId, message);
        }
    }

    // =============================================================================
    // Cross-Instance Channel Bus
    // =============================================================================

    /**
     * Install the transport that carries channel frames between instances.
     *
     * Called once at boot. A bus that cannot start is reported and replaced with
     * the memory bus: losing cross-instance fan-out degrades collaboration to
     * what it was before this existed, whereas refusing to boot takes the whole
     * backend down for it.
     */
    async configureChannelBus(bus: ChannelBus, options: { provision?: boolean } = {}): Promise<void> {
        if (bus.kind === "memory") {
            this.bus = bus;
            return;
        }

        try {
            const handler = (frame: ChannelBusFrame) => this.handleBusFrame(frame);
            await (bus instanceof PostgresChannelBus ? bus.start(handler, () => this.resyncChannels()) : bus.start(handler));
        } catch (error) {
            logger.warn(
                `⚠️ [ChannelBus] Could not start the "${bus.kind}" channel bus — channel broadcast and presence ` +
                "stay per-instance. Clients served by different replicas will not see each other.",
                { error }
            );
            await bus.stop().catch(() => { /* best effort */ });
            this.bus = new MemoryChannelBus();
            return;
        }

        this.bus = bus;
        this.startBusGossip();

        // Presence needs shared *state*, not just shared fan-out — see
        // `channel-presence.ts`. It comes up with the bus and only with it.
        try {
            await this.openPresenceStore(new ChannelPresenceStore(this.db, this.instanceId), options);
        } catch (error) {
            logger.warn(
                "⚠️ [ChannelBus] Could not create the shared presence table — presence rosters will only list " +
                "clients connected to this instance (broadcast is unaffected).",
                { error }
            );
            this.presenceStore = undefined;
        }

        logger.info(
            `📡 [ChannelBus] Cross-instance channels active via ${bus.kind} (instanceId: ${this.instanceId}).`
        );
    }

    /**
     * Share this instance's roster through `store`'s table. A database that did
     * not answer has not said that there is none, so it is asked again until
     * it answers, and rosters are this instance's own meanwhile.
     */
    private async openPresenceStore(store: ChannelPresenceStore, options: { provision?: boolean }): Promise<void> {
        const retry = this.presenceRetry;
        const ready = await store.ensureTables({ provision: options.provision });
        // Stopped meanwhile.
        if (this.presenceRetry !== retry) return;
        this.presenceRetry = undefined;
        if (!ready && store.unanswered) {
            if (!retry) {
                logger.warn(
                    "⚠️ [ChannelBus] The database did not answer about the shared presence table — presence rosters " +
                    "only list clients connected to this instance until it does."
                );
            }
            this.presenceRetry = setTimeout(() => {
                this.openPresenceStore(store, options).then(() => this.shareLocalPresence()).catch((error: unknown) => {
                    logger.warn("⚠️ [ChannelBus] Presence rosters only list clients connected to this instance", { error });
                });
            }, RealtimeService.UNANSWERED_RETRY_MS);
            unref(this.presenceRetry);
            return;
        }
        if (!ready && options.provision === false) {
            throw new Error(
                "cora.channel_presence does not exist, and this backend changes nothing in its database. " +
                "A provisioning run with the same channel bus configured creates it."
            );
        }
        this.presenceStore = store;
        this.ensurePresenceSweep();
    }

    /** Put who came while there was no shared roster in it, and send the members here the whole of it. */
    private async shareLocalPresence(): Promise<void> {
        if (!this.presenceStore) return;
        for (const [channel, clients] of this.presence) {
            for (const [clientId, { state }] of clients) {
                void this.presenceStoreOp(clientId, async store => { await store.track(channel, clientId, state); }, "track");
            }
        }
        for (const [channel, members] of [...this.channels]) await this.resendRoster(channel, members);
    }

    /** Which transport is in use — `"memory"` means per-instance only. */
    public getChannelBusKind(): ChannelBus["kind"] {
        return this.bus.kind;
    }

    /**
     * Send a broadcast to the other instances.
     *
     * Fire-and-forget by design: the clients on this instance have already been
     * served, and a bus that is briefly unreachable must not turn a broadcast
     * into an error for the sender.
     */
    private publishBroadcast(clientId: string, channel: string, event: string, payload: unknown, seq?: number): void {
        if (this.bus.kind === "memory") return;
        // A retained message always travels: its own instance's clients get it this way.
        if (seq === undefined && !this.hasRemoteMembers(channel)) {
            this.busFramesSkipped++;
            return;
        }

        const frame: ChannelBusFrame = {
            kind: "broadcast",
            sid: this.instanceId,
            channel,
            event,
            from: clientId,
            ...(seq !== undefined ? { seq } : {}),
            payload
        };

        // Postgres caps a NOTIFY payload at 8 KB. A retained message is already
        // durable and addressable, so it travels as a pointer and each receiver
        // reads the body back — the same shape as the entity path, which
        // notifies an address and refetches the row.
        if (frameByteLength(frame) > this.bus.maxFrameBytes) {
            if (seq === undefined) {
                this.reportOversizedBroadcast(clientId, channel);
                return;
            }
            void this.publishFrame({
                kind: "broadcast_ref",
                sid: this.instanceId,
                channel,
                from: clientId,
                seq
            });
            return;
        }

        void this.publishFrame(frame);
    }

    private async publishFrame(frame: ChannelBusFrame): Promise<void> {
        try {
            await this.bus.publish(frame);
            this.busFramesPublished.set(frame.kind, (this.busFramesPublished.get(frame.kind) ?? 0) + 1);
        } catch (error) {
            logger.error("❌ [ChannelBus] Failed to publish frame — other instances did not receive it", {
                detail: `${frame.kind} on "${frame.channel}"`,
                error
            });
        }
    }

    /**
     * Tell the sender that a message was delivered locally but nowhere else.
     *
     * Staying quiet here would be the worst option available: on one instance
     * the app works, on two it works for half the users, and nothing in the
     * logs connects the two. The fix is a one-liner in config — give the
     * channel a retention rule and the message travels as a pointer instead —
     * so the message says exactly that.
     */
    private reportOversizedBroadcast(clientId: string, channel: string): void {
        socketStats.noteRefused("CHANNEL_BUS_PAYLOAD_TOO_LARGE");
        const remedy =
            `Add a retention rule for "${channel}" (realtime.channels) — retained messages travel by reference ` +
            "and have no size limit.";

        if (!this.oversizedBroadcastWarned.has(channel)) {
            this.oversizedBroadcastWarned.add(channel);
            logger.warn(
                `⚠️ [ChannelBus] A broadcast on ephemeral channel "${channel}" exceeds the ` +
                `${this.bus.maxFrameBytes}-byte limit of the ${this.bus.kind} bus and reached only this instance. ` +
                remedy
            );
        }
        this.sendError(
            clientId,
            `Broadcast on "${channel}" was too large to reach other instances. ${remedy}`,
            undefined,
            "CHANNEL_BUS_PAYLOAD_TOO_LARGE",
            channel
        );
    }

    /**
     * Deliver a frame published by another instance to this one's clients.
     *
     * Frames we published ourselves are dropped on arrival — the local fan-out
     * happened before the publish — exactly as the entity-change handler skips
     * its own `sid`.
     */
    private async handleBusFrame(frame: ChannelBusFrame): Promise<void> {
        if (frame.sid !== this.instanceId) this.notePeer(frame.sid);
        if (frame.kind === "channels") {
            if (frame.sid !== this.instanceId) this.readPeerChannels(frame);
            return;
        }
        const retained = (frame.kind === "broadcast" || frame.kind === "broadcast_ref") && frame.seq !== undefined;
        // Our own frames were fanned out before they were published — except a
        // retained one over the Postgres bus, which reaches this instance's
        // clients only this way. See `persistAndFanOut`.
        if (frame.sid === this.instanceId && !(retained && this.bus instanceof PostgresChannelBus)) return;
        if (!retained) return this.deliverBusFrame(frame);

        // In the order they arrived, per channel: a pointer is read back from
        // the history table, and the frame after it must not overtake it.
        return this.queueReceive(frame.channel, () => this.bus instanceof PostgresChannelBus
            ? this.deliverInSequence(frame, frame.seq)
            : this.deliverBusFrame(frame));
    }

    /** Run `deliver` after what is already being delivered on a retained channel. */
    private queueReceive(channel: string, deliver: () => Promise<void>): Promise<void> {
        const previous = this.channelReceiveQueues.get(channel) ?? Promise.resolve();
        const next = previous.catch(() => { /* reported where it failed */ }).then(deliver);
        this.channelReceiveQueues.set(channel, next);
        void next.finally(() => {
            if (this.channelReceiveQueues.get(channel) === next) this.channelReceiveQueues.delete(channel);
        }).catch(() => { /* reported where it failed */ });
        return next;
    }

    /** Deliver a retained frame, after whatever was missed before it and unless a replay already did. */
    private async deliverInSequence(frame: ChannelBusFrame, seq: number | undefined): Promise<void> {
        const members = this.channels.get(frame.channel);
        if (!members?.size || seq === undefined) return;

        const before = this.channelReached.get(frame.channel);
        if (before && seq > before.seq + 1) await this.replayMissed(frame.channel, members);
        const reached = this.channelReached.get(frame.channel);
        if (reached?.delivered && seq <= reached.seq) return;

        await this.deliverBusFrame(frame);
        if (this.channels.get(frame.channel) === members && (!reached || seq >= reached.seq)) {
            this.channelReached.set(frame.channel, { seq, delivered: true });
        }
    }

    /**
     * Read back and deliver what a retained channel's members have not been
     * sent, oldest first: exactly what they would have got live. What
     * retention has dropped meanwhile stays missing, and the SDK sees that hole
     * in the numbers.
     */
    private async replayMissed(channel: string, members: Set<string>): Promise<void> {
        const page = 200;
        for (;;) {
            const reached = this.channelReached.get(channel);
            if (!reached || !this.channelHistory) return;
            const { messages } = await this.channelHistory.replay(channel, reached.seq, page);
            // Everyone who was waiting for these has left.
            if (this.channels.get(channel) !== members) return;
            for (const { senderId, event, payload, seq } of messages) {
                this.fanOutBroadcast(senderId ?? "", channel, event, payload, seq);
                this.channelReached.set(channel, { seq, delivered: true });
            }
            if (messages.length < page) return;
        }
    }

    /** Where a retained channel stands as its first member joins, so that a first message can be missed too. */
    private async noteWhereChannelStands(channel: string, members: Set<string>): Promise<void> {
        if (!(this.bus instanceof PostgresChannelBus) || !this.channelHistory?.retentionFor(channel)) return;
        try {
            const { latestSeq } = await this.channelHistory.replay(channel, Number.MAX_SAFE_INTEGER, 1);
            if (this.channels.get(channel) !== members || this.channelReached.has(channel)) return;
            this.channelReached.set(channel, { seq: latestSeq, delivered: false });
        } catch (error) {
            this.debugLog(`[ChannelHistory] Could not read where "${channel}" stands`, error);
        }
    }

    /**
     * Catch every channel up once the bus is listening again.
     *
     * Postgres keeps no notification for a connection that is not listening:
     * the retained messages sent meanwhile were delivered to nobody here, and
     * a client that left stayed in the roster of everyone here. One channel at
     * a time, so an instance with many does not take the pool to itself.
     */
    private resyncChannels(): void {
        // Which channels the others serve was missed as well: ask again, and
        // publish everything until they have answered.
        this.busPeers.clear();
        this.introduceToBus();

        const run = Symbol("channel resync");
        this.channelResync = run;
        void (async () => {
            for (const [channel, members] of [...this.channels]) {
                if (this.channelResync !== run) return;
                try {
                    if (this.channelHistory?.retentionFor(channel)) {
                        await this.queueReceive(channel, () => this.replayMissed(channel, members));
                    }
                    await this.resendRoster(channel, members);
                } catch (error) {
                    logger.warn(`⚠️ [ChannelBus] Could not catch "${channel}" up after the bus reconnected`, { error });
                }
            }
        })();
    }

    /** Send a channel's members here its whole roster. */
    private async resendRoster(channel: string, members: Set<string>): Promise<void> {
        if (!this.presenceStore || this.channels.get(channel) !== members) return;
        await this.withRoster(channel, (presences) => {
            if (this.channels.get(channel) !== members) return;
            for (const memberId of members) this.sendPresenceStateMessage(memberId, channel, presences);
        });
    }

    /**
     * Read a channel's roster and hand it to `send`, as it is by then: with
     * what was delivered during the read, which members have been told and an
     * older roster would undo. `send` runs in the same turn, before any later
     * change is delivered.
     *
     * This instance's own clients are never asked of the table, where they may
     * still be on their way in or out.
     *
     * @param unread Called when the others cannot be read; `send` then gets who
     *   is known without them. Not given, the failure is the caller's.
     */
    private async withRoster(
        channel: string,
        send: (presences: Record<string, Record<string, unknown>>) => void,
        unread?: (error: unknown) => void
    ): Promise<void> {
        if (!this.presenceStore) {
            send(this.localPresences(channel));
            return;
        }
        const meanwhile = new Map<string, Record<string, unknown> | null>();
        const reads = this.presenceDuringRead.get(channel) ?? new Set();
        this.presenceDuringRead.set(channel, reads.add(meanwhile));
        let presences: Record<string, Record<string, unknown>> = {};
        try {
            presences = await this.presenceStore.roster(channel, { elsewhere: true });
        } catch (error) {
            if (!unread) throw error;
            unread(error);
        } finally {
            reads.delete(meanwhile);
            if (reads.size === 0) this.presenceDuringRead.delete(channel);
        }
        for (const [clientId, state] of meanwhile) {
            if (state) presences[clientId] = state;
            else delete presences[clientId];
        }
        send(Object.assign(presences, this.localPresences(channel)));
    }

    private async deliverBusFrame(frame: ChannelBusFrame): Promise<void> {
        switch (frame.kind) {
            case "broadcast":
                this.fanOutBroadcast(frame.from ?? "", frame.channel, frame.event, frame.payload, frame.seq);
                return;

            case "broadcast_ref": {
                // Nothing to read back for: skip the query rather than pay for
                // a message no client here is waiting for.
                if (!this.channels.get(frame.channel)?.size) return;

                const entry = await this.channelHistory?.getBySeq(frame.channel, frame.seq);
                if (!entry) {
                    logger.warn(
                        `⚠️ [ChannelBus] Message ${frame.seq} on "${frame.channel}" is no longer retained — ` +
                        "clients on this instance will need to replay (channel_history) to catch up."
                    );
                    return;
                }
                // The ordered path's pointer leaves the sender out — the stored
                // row names it, and the sender is not echoed its own message.
                this.fanOutBroadcast(frame.from ?? entry.senderId ?? "", frame.channel, entry.event, entry.payload, entry.seq);
                return;
            }

            case "presence_diff": {
                const leaves = this.withoutOwn(frame.channel, frame.leaves);
                if (Object.keys(frame.joins).length + Object.keys(leaves).length > 0) this.deliverPresenceDiff(frame.channel, frame.joins, leaves);
                return;
            }
        }
    }

    // =============================================================================
    // Channel History
    // =============================================================================

    /**
     * Install retention rules and create the tables they need.
     *
     * Safe to call with no rules (and safe not to call at all): the store stays
     * inert, no schema is created, and broadcast keeps its original
     * fire-and-forget path.
     */
    async configureChannelHistory(
        rules: ChannelRetentionRule[] | undefined,
        options?: { provision?: boolean }
    ): Promise<void> {
        // The store is built in every process, whether or not this one creates
        // the tables: retaining a message is what a process does when it
        // *publishes* to a retained channel, and a function handler publishes as
        // readily as a websocket client does. Only the DDL is owned.
        this.channelHistory = new ChannelHistoryStore(this.db, rules ?? []);
        clearTimeout(this.channelHistoryRetry);
        this.channelHistoryRetry = undefined;
        if (!this.channelHistory.enabled) return;
        if (options?.provision === false) return;
        await this.openChannelHistory(this.channelHistory);
    }

    /** Make `store`'s tables, asking a database that did not answer again until it does. */
    private async openChannelHistory(store: ChannelHistoryStore): Promise<void> {
        const retry = this.channelHistoryRetry;
        await store.ensureTables();
        // Stopped, or configured anew, meanwhile.
        if (this.channelHistoryRetry !== retry || this.channelHistory !== store) return;
        this.channelHistoryRetry = undefined;
        if (!store.unanswered) return;
        if (!retry) {
            logger.warn(
                "⚠️ [ChannelHistory] The database did not answer about the tables of the retained channels. " +
                "If they are still to be made, broadcasts on those channels fail until it does."
            );
        }
        this.channelHistoryRetry = setTimeout(() => {
            this.openChannelHistory(store).catch((error: unknown) => {
                logger.warn("⚠️ [ChannelHistory] Could not prepare the tables of the retained channels", { error });
            });
        }, RealtimeService.UNANSWERED_RETRY_MS);
        unref(this.channelHistoryRetry);
    }

    /** Whether any channel is configured to retain messages. */
    public isChannelHistoryEnabled(): boolean {
        return this.channelHistory?.enabled ?? false;
    }

    /**
     * Answer a client's catch-up request.
     *
     * A channel with no retention rule is answered with `retained: false`
     * rather than an empty list, so the client can tell "you missed nothing"
     * apart from "this channel never keeps anything" — the second means its
     * reconnect strategy has to be a full resync, and silence would leave it
     * guessing.
     */
    private async handleChannelHistoryRequest(
        clientId: string,
        channel: string,
        sinceSeq?: number,
        limit?: number
    ): Promise<void> {
        if (!channel) return;

        const retention = this.channelHistory?.retentionFor(channel);
        if (!retention) {
            this.sendChannelHistory(clientId, channel, [], false);
            return;
        }

        try {
            const { messages, latestSeq } = await this.channelHistory!.replay(channel, sinceSeq, limit);
            this.sendChannelHistory(clientId, channel, messages, true, latestSeq);
        } catch (error) {
            logger.error(`❌ [ChannelHistory] Replay failed for "${channel}"`, { error });
            this.sendError(clientId, `Could not replay history for channel "${channel}"`, undefined, "CHANNEL_HISTORY_READ_FAILED", channel);
        }
    }

    private sendChannelHistory(
        clientId: string,
        channel: string,
        messages: ChannelHistoryEntry[],
        retained: boolean,
        latestSeq?: number
    ): void {
        this.sendRaw(clientId, JSON.stringify({
            type: "channel_history",
            channel,
            messages,
            retained,
            ...(latestSeq !== undefined ? { latestSeq } : {})
        }));
    }

    // =============================================================================
    // Presence
    // =============================================================================

    /**
     * Track presence in a channel.
     *
     * The client re-sends this every ~20s as a heartbeat against the 30s
     * timeout, so most calls carry the state that is already recorded. Those
     * refresh `last_seen` and stop there: re-announcing an unchanged state to
     * every instance would put a bus message per client per heartbeat on the
     * wire to tell everyone nothing happened.
     */
    trackPresence(clientId: string, channel: string, state: Record<string, unknown>): void {
        if (!this.presence.has(channel)) {
            this.presence.set(channel, new Map());
        }

        const channelPresence = this.presence.get(channel)!;
        this.presenceTrackers.add(clientId);
        const previous = channelPresence.get(clientId);
        const changed = !previous || JSON.stringify(previous.state) !== JSON.stringify(state);
        channelPresence.set(clientId, { state,
lastSeen: Date.now() });
        this.indexClientChannel(this.presenceByClient, clientId, channel);

        // Refresh the shared roster on every heartbeat — that timestamp is what
        // tells other instances this client is still here.
        let inserted = false;
        const written = this.presenceStoreOp(clientId, async (store) => { inserted = await store.track(channel, clientId, state); }, "track");

        // Announce a join or a state change, here and to the other instances —
        // and nothing else. An unchanged heartbeat used to be delivered to
        // every local member regardless: n² frames per heartbeat round, each
        // copying the roster on the client, to change no roster anywhere.
        if (changed) {
            this.deliverPresenceDiff(channel, { [clientId]: state }, {});
            this.publishPresenceDiff(channel, { [clientId]: state }, {}, written);
        } else {
            // Its row was gone: another instance took this one for dead, and
            // told everyone that its clients had left.
            void written.then(() => {
                if (inserted) this.publishPresenceDiff(channel, { [clientId]: state }, {});
            });
        }

        // Start cleanup interval if not running
        this.ensurePresenceCleanup();
    }

    /**
     * Remove presence from a channel.
     *
     * `skipStore` is for the socket-close path, which clears every channel at
     * once and then deletes the client's rows in a single statement instead of
     * one per channel.
     */
    removePresence(clientId: string, channel: string, options?: { skipStore?: boolean }): void {
        const channelPresence = this.presence.get(channel);
        if (!channelPresence) return;

        const entry = channelPresence.get(clientId);
        if (entry) {
            channelPresence.delete(clientId);
            this.unindexClientChannel(this.presenceByClient, clientId, channel);
            this.deliverPresenceDiff(channel, {}, { [clientId]: entry.state });
            const written = options?.skipStore
                ? undefined
                : this.presenceStoreOp(clientId, (store) => store.remove(channel, clientId), "remove");
            this.publishPresenceDiff(channel, {}, { [clientId]: entry.state }, written);
        }

        if (channelPresence.size === 0) {
            this.presence.delete(channel);
        }
    }

    /**
     * Send the full roster for a channel to one client.
     *
     * Answered with the shared table when there is one, because "who is in this
     * document?" has a single answer that must not depend on which replica the
     * asker happens to be connected to. Without a bus there is nothing to share
     * and the local map *is* the roster — that path stays synchronous, which is
     * what it always was.
     */
    sendPresenceState(clientId: string, channel: string): void {
        void this.withRoster(channel, (presences) => this.sendPresenceStateMessage(clientId, channel, presences), (error) => {
            // A roster the asker can act on beats none: fall back to the
            // clients we can see rather than leaving the request unanswered.
            logger.warn(`⚠️ [Presence] Could not read the shared roster for "${channel}" — answering with this instance's clients only.`, { error });
        });
    }

    /** Presence of the clients connected to this instance. */
    private localPresences(channel: string): Record<string, Record<string, unknown>> {
        const channelPresence = this.presence.get(channel);
        const presences: Record<string, Record<string, unknown>> = {};
        if (channelPresence) {
            for (const [id, { state }] of channelPresence) {
                presences[id] = state;
            }
        }
        return presences;
    }

    private sendPresenceStateMessage(
        clientId: string,
        channel: string,
        presences: Record<string, Record<string, unknown>>
    ): void {
        this.sendRaw(clientId, JSON.stringify({
            type: "presence_state",
            channel,
            presences
        }));
    }

    /**
     * What another instance says left, without the clients that are here. It
     * reaped them while this instance was frozen or cut off, and is told that
     * they are present; one that is gone after all goes with the next sweep.
     */
    private withoutOwn(channel: string, leaves: Record<string, Record<string, unknown>>): Record<string, Record<string, unknown>> {
        const present = this.presence.get(channel);
        const left: Record<string, Record<string, unknown>> = {};
        for (const [clientId, last] of Object.entries(leaves)) {
            const own = present?.get(clientId);
            // One whose socket has closed waits for its rows to go.
            if (!own || !this.presenceTrackers.has(clientId)) {
                left[clientId] = last;
                continue;
            }
            const written = this.presenceStoreOp(clientId, async (store) => { await store.track(channel, clientId, own.state); }, "track");
            this.publishPresenceDiff(channel, { [clientId]: own.state }, {}, written);
        }
        return left;
    }

    /** Deliver a presence diff to this instance's members of the channel. */
    private deliverPresenceDiff(
        channel: string,
        joins: Record<string, Record<string, unknown>>,
        leaves: Record<string, Record<string, unknown>>
    ): void {
        for (const meanwhile of this.presenceDuringRead.get(channel) ?? []) {
            for (const [clientId, state] of Object.entries(joins)) meanwhile.set(clientId, state);
            for (const clientId of Object.keys(leaves)) meanwhile.set(clientId, null);
        }

        const members = this.channels.get(channel);
        if (!members) return;

        const message = JSON.stringify({
            type: "presence_diff",
            channel,
            joins,
            leaves
        });

        for (const memberId of members) {
            this.sendRaw(memberId, message);
        }
    }

    /**
     * Tell the other instances about a presence change, once it is `written`
     * to the shared roster: one that reads the roster before that must hear of
     * the change after.
     */
    private publishPresenceDiff(
        channel: string,
        joins: Record<string, Record<string, unknown>>,
        leaves: Record<string, Record<string, unknown>>,
        written?: Promise<void>
    ): void {
        if (this.bus.kind === "memory") return;
        if (written && this.presenceStore) {
            void written.then(() => this.publishPresenceDiff(channel, joins, leaves));
            return;
        }
        const published = this.hasRemoteMembers(channel);
        const now = Date.now();
        for (const [change, clients] of [["joins", joins], ["leaves", leaves]] as const) {
            for (const [clientId, state] of Object.entries(clients)) {
                const key = JSON.stringify([channel, clientId]);
                this.unpublishedPresence.delete(key);
                if (!published) this.unpublishedPresence.set(key, { at: now, channel, clientId, change, state });
            }
        }
        if (published) {
            void this.publishFrame({ kind: "presence_diff", sid: this.instanceId, channel, joins, leaves });
            return;
        }
        this.busFramesSkipped++;
        for (const [key, { at }] of this.unpublishedPresence) {
            if (now - at <= RealtimeService.UNPUBLISHED_PRESENCE_MS) break;
            this.unpublishedPresence.delete(key);
        }
    }

    /**
     * Another instance has just said that it serves `channel` — or, with none
     * named, that it is there: tell it what its first roster may have missed.
     */
    private publishUnpublished(channel?: string): void {
        const oldest = Date.now() - RealtimeService.UNPUBLISHED_PRESENCE_MS;
        for (const kept of [...this.unpublishedPresence.values()]) {
            if (kept.at < oldest || (channel !== undefined && kept.channel !== channel)) continue;
            const client = { [kept.clientId]: kept.state };
            this.publishPresenceDiff(kept.channel, kept.change === "joins" ? client : {}, kept.change === "leaves" ? client : {});
        }
    }

    // ---------------------------------------------------------------- publishing on demand
    //
    // Every broadcast was a NOTIFY on the primary, even with every member of the
    // channel on this instance and no other instance running. So instances say
    // which channels they serve, and a frame nobody else is waiting for is not
    // sent. A wrong skip loses a message, so every doubt publishes:
    //  - the first minute after start, before this instance has heard everyone
    //    (and while a rolling deploy may have instances that don't announce);
    //  - a peer heard from that hasn't announced is assumed to serve everything;
    //  - a lost `add` is repaired by the full lists every GOSSIP interval, which
    //    also carry on only while there are peers: an instance alone sends nothing,
    //    and a new instance's frames (it publishes everything at first) introduce it.
    private static readonly BUS_GOSSIP_INTERVAL_MS = 15_000;
    private static readonly BUS_PEER_TTL_MS = 45_000;
    private static readonly BUS_WARMUP_MS = 60_000;
    /** Longer than a frame takes from one instance to another. */
    private static readonly UNPUBLISHED_PRESENCE_MS = 10_000;
    /** The frames' `channel`: a transport drops a frame without one. */
    private static readonly BUS_PEERS_CHANNEL = "__peers";

    /** Whether a frame on `channel` may have a reader on another instance. */
    private hasRemoteMembers(channel: string): boolean {
        if (!this.bus.publishesOnDemand) return true;
        // Not listening, it hears no peer: they are not gone, and they still
        // hear what is published here.
        if (this.bus instanceof PostgresChannelBus && !this.bus.status()?.connected) return true;
        const now = Date.now();
        if (now - this.busStartedAt < RealtimeService.BUS_WARMUP_MS) return true;
        for (const [sid, peer] of this.busPeers) {
            if (now - peer.heardAt > RealtimeService.BUS_PEER_TTL_MS) {
                this.busPeers.delete(sid); // gone: it would have said something by now
                continue;
            }
            if (peer.channels === null || peer.channels.has(channel)) return true;
        }
        return false;
    }

    /** Tell the others about a channel's first member here. */
    private announceChannel(channel: string): void {
        if (!this.bus.publishesOnDemand) return;
        if (!this.busPeers.size && Date.now() - this.busStartedAt >= RealtimeService.BUS_WARMUP_MS) return;
        void this.publishFrame({ kind: "channels", sid: this.instanceId, channel: RealtimeService.BUS_PEERS_CHANNEL, add: [channel] });
    }

    /** Every channel served here, in as many parts as the transport needs. */
    private announceChannels(): void {
        if (!this.bus.publishesOnDemand) return;
        const channel = RealtimeService.BUS_PEERS_CHANNEL;
        const limit = Math.min(this.bus.maxFrameBytes, 7000) - 200;
        let list: string[] = [], bytes = 0;
        for (const name of this.channels.keys()) {
            const size = Buffer.byteLength(name, "utf8") + 3;
            if (bytes + size > limit) {
                void this.publishFrame({ kind: "channels", sid: this.instanceId, channel, list });
                list = []; bytes = 0;
            }
            list.push(name); bytes += size;
        }
        void this.publishFrame({ kind: "channels", sid: this.instanceId, channel, list, done: true });
    }

    /** Any frame from another instance: it's alive, and a new one needs to hear what's served here. */
    private notePeer(sid: string): void {
        const peer = this.busPeers.get(sid);
        if (peer) { peer.heardAt = Date.now(); return; }
        this.busPeers.set(sid, { heardAt: Date.now(), channels: null });
        this.announceChannels();
        this.publishUnpublished();
    }

    private readPeerChannels(frame: Extract<ChannelBusFrame, { kind: "channels" }>): void {
        const peer = this.busPeers.get(frame.sid);
        if (!peer) return;
        if (frame.hello) this.announceChannels();
        if (frame.add) {
            peer.channels ??= new Set();
            for (const channel of frame.add) {
                peer.channels.add(channel);
                this.publishUnpublished(channel);
            }
        }
        if (frame.list) {
            peer.incoming ??= new Set();
            for (const channel of frame.list) peer.incoming.add(channel);
            if (frame.done) {
                peer.channels = peer.incoming;
                peer.incoming = undefined;
            }
        }
    }

    /** Ask the others what they serve, and publish everything until they have had time to say. */
    private introduceToBus(): void {
        this.busStartedAt = Date.now();
        void this.publishFrame({ kind: "channels", sid: this.instanceId, channel: RealtimeService.BUS_PEERS_CHANNEL, hello: true });
    }

    /** Start gossiping on a bus that publishes on demand. */
    private startBusGossip(): void {
        if (!this.bus.publishesOnDemand) return;
        this.introduceToBus();
        this.busGossipInterval = setInterval(() => {
            if (this.busPeers.size) this.announceChannels();
        }, RealtimeService.BUS_GOSSIP_INTERVAL_MS);
        unref(this.busGossipInterval); // never hold the process open for housekeeping
    }

    /**
     * Run one of `clientId`'s roster writes when there is a roster, after the
     * ones it made before, and never let it throw.
     *
     * In order, because each is its own statement on the pool: a removal sent
     * while the client's upsert was still on its way could run first, and the
     * upsert then put the row back. That row is this instance's, so the
     * stale-roster sweep leaves it alone, and the in-process sweep no longer
     * knows the client — the departed client stayed in every roster for as
     * long as the instance ran.
     */
    private presenceStoreOp(clientId: string, op: (store: ChannelPresenceStore) => Promise<void>, label: string): Promise<void> {
        if (!this.presenceStore) return Promise.resolve();
        const previous = this.presenceStoreQueues.get(clientId) ?? Promise.resolve();
        const next = previous.then(async () => {
            const store = this.presenceStore;
            if (!store) return;
            try {
                await op(store);
            } catch (error) {
                logger.warn(`⚠️ [Presence] Shared roster ${label} failed`, { error });
            }
        });
        this.presenceStoreQueues.set(clientId, next);
        void next.finally(() => {
            if (this.presenceStoreQueues.get(clientId) === next) this.presenceStoreQueues.delete(clientId);
        });
        return next;
    }

    /** Periodic cleanup for stale presences */
    private ensurePresenceCleanup(): void {
        if (this.presenceInterval) return;
        this.presenceInterval = setInterval(() => {
            const now = Date.now();
            for (const [channel, channelPresence] of this.presence) {
                for (const [clientId, entry] of channelPresence) {
                    if (now - entry.lastSeen > RealtimeService.PRESENCE_TIMEOUT_MS) {
                        this.removePresence(clientId, channel);
                    }
                }
            }
            // Stop interval if no presences tracked
            if (this.presence.size === 0 && this.presenceInterval) {
                clearInterval(this.presenceInterval);
                this.presenceInterval = undefined;
            }
        }, 10000); // Check every 10s
    }

    /**
     * Reap roster rows whose owning instance stopped heartbeating.
     *
     * This is the cross-instance half of the sweep above, and it doubles as
     * crash recovery: a pod that dies takes its clients with it but leaves
     * their rows behind, and after one TTL window they look exactly like any
     * other client that went quiet. The delete returns what it removed, so
     * whichever instance wins the race is the one that announces the
     * departures — once for the cluster, not once per replica.
     */
    private ensurePresenceSweep(): void {
        if (this.presenceSweepInterval || !this.presenceStore) return;

        this.presenceSweepInterval = setInterval(
            () => void this.sweepStalePresence(),
            RealtimeService.PRESENCE_SWEEP_INTERVAL_MS
        );

        // Never hold the process open for housekeeping.
        unref(this.presenceSweepInterval);
    }

    /** One pass of the stale-roster sweep. See {@link ensurePresenceSweep}. */
    private async sweepStalePresence(): Promise<void> {
        if (!this.presenceStore) return;
        try {
            const removed = await this.presenceStore.sweepStale(RealtimeService.PRESENCE_TIMEOUT_MS);
            for (const row of removed) {
                this.debugLog(`👻 [Presence] Reaped stale presence ${row.clientId} on "${row.channel}"`);
                this.deliverPresenceDiff(row.channel, {}, { [row.clientId]: row.state });
                this.publishPresenceDiff(row.channel, {}, { [row.clientId]: row.state });
            }
        } catch (error) {
            logger.warn("⚠️ [Presence] Stale-roster sweep failed", { error });
        }
    }

    // =============================================================================
    // Lifecycle / Cleanup
    // =============================================================================

    /**
     * Gracefully tear down all realtime resources.
     *
     * This MUST be called during process shutdown, **before** `pool.end()`.
     * It ensures:
     *  1. All debounced refetch timers are cancelled (prevents queries after pool closes).
     *  2. All subscription state and callbacks are cleared.
     *  3. The dedicated LISTEN client (outside the pool) is disconnected.
     *  4. All WebSocket clients are closed with 1001 ("going away"); one that
     *     does not answer the close frame is dropped after a short grace.
     *  5. The index builds the boot left for later are stopped: they run on
     *     the pool that closes next.
     */
    async destroy(): Promise<void> {
        const indexBuildsStopped = stopIndexBuilds(this);

        // 1. Cancel every pending debounced refetch timer
        for (const group of this.groups.values()) {
            if (group.timer) clearTimeout(group.timer);
            group.timer = undefined;
            if (group.recountTimer) clearTimeout(group.recountTimer);
            group.recountTimer = undefined;
        }

        // 2. Clear subscriptions, callbacks and the groups and indexes over them
        this.unscheduledListGroups.clear();
        this.unscheduledPlainListGroups.clear();
        this.prefilterIndex.clear();
        this.listPathChangedAt.clear();
        this.refetchQueue.clear();
        this._subscriptions.clear();
        this.subscriptionCallbacks.clear();
        this.subscriptionsByClient.clear();
        this.groups.clear();
        this.collectionGroupsByPath.clear();
        this.singleGroupsByAddress.clear();
        this.singleGroupsByPath.clear();
        this.groupsUnderRow.clear();
        this.inProcessKeysById.clear();
        this.subscribedPaths.clear();

        // 3. Clear broadcast channels and presence
        const departed = [...this.presence.keys()].map(channel => ({ channel, leaves: this.localPresences(channel) }));
        this.channels.clear();
        this.presence.clear();
        this.unpublishedPresence.clear();
        this.channelsByClient.clear();
        this.presenceByClient.clear();
        this.presenceTrackers.clear();
        // Pending history writes hold the pool open; let them settle before the
        // caller closes it, but never let a rejected one break shutdown.
        this.channelResync = undefined;
        await Promise.allSettled([...this.channelSendQueues.values(), ...this.channelReceiveQueues.values()]);
        this.channelSendQueues.clear();
        this.channelReceiveQueues.clear();
        this.channelReached.clear();
        this.channelHistory?.clear();
        if (this.presenceInterval) {
            clearInterval(this.presenceInterval);
            this.presenceInterval = undefined;
        }
        clearTimeout(this.presenceRetry);
        this.presenceRetry = undefined;
        clearTimeout(this.channelHistoryRetry);
        this.channelHistoryRetry = undefined;
        if (this.presenceSweepInterval) {
            clearInterval(this.presenceSweepInterval);
            this.presenceSweepInterval = undefined;
        }
        if (this.busGossipInterval) {
            clearInterval(this.busGossipInterval);
            this.busGossipInterval = undefined;
        }
        this.oversizedBroadcastWarned.clear();

        // Drop this instance's roster rows now rather than leaving every other
        // replica to wait out a TTL window on ghosts — a rolling deploy would
        // otherwise show 30s of departed users on every restart.
        if (this.presenceStore) {
            // After the writes still on their way, or one of them puts a row back.
            await Promise.allSettled([...this.presenceStoreQueues.values()]);
            this.presenceStoreQueues.clear();
            try {
                await this.presenceStore.removeInstance();
            } catch (error) {
                logger.warn("⚠️ [Presence] Could not clear this instance's roster rows on shutdown", { error });
            }
            this.presenceStore = undefined;
            // Their rows are gone, so no sweep will ever say it.
            await Promise.all(departed.map(({ channel, leaves }) => this.bus.kind !== "memory" && this.hasRemoteMembers(channel)
                ? this.publishFrame({ kind: "presence_diff", sid: this.instanceId, channel, joins: {}, leaves })
                : undefined));
        }

        // 4. Disconnect the dedicated LISTEN client(s), once any changes still
        // waiting to be announced have gone out.
        await this.broadcastFlush?.catch(() => undefined);
        await this.stopListening();
        await this.stopCdc();
        await this.bus.stop().catch((error) =>
            logger.warn("⚠️ [ChannelBus] Error while stopping the channel bus", { error }));
        this.bus = new MemoryChannelBus();

        // 5. Close the client sockets. The HTTP server's close() waits on an
        // upgraded connection for as long as the browser keeps it open, and
        // closeAllConnections() does not reach one either, so a socket left
        // open here holds the whole shutdown until its force timer.
        const sockets = [...this.clients.values()];
        this.clients.clear();
        closeWebSockets(sockets, WEBSOCKET_CLOSE_GRACE_MS);

        await indexBuildsStopped;
        this.debugLog("🧹 [RealtimeService] destroy() complete — all resources released.");
    }

    // =============================================================================
    // Database-level Change Data Capture (CDC)
    // =============================================================================

    /**
     * Whether database-level change capture is the source and is listening.
     *
     * Configured is not enough: a CDC connection that went half-open used to
     * leave this `true` while nothing arrived. False while the connection is
     * down and being replaced.
     */
    public isCdcActive(): boolean {
        return this.cdcActive && this.cdcListener?.connected === true;
    }

    /** See `RealtimeProvider.setScopeRunner`. */
    setScopeRunner(run: <T>(fn: () => T) => T): void {
        this.runInScope = run;
    }

    /** What this instance is carrying — see `RealtimeProvider.counts`. */
    counts(): RealtimeCounts {
        return {
            sockets: this.clients.size,
            channels: this.channels.size,
            busFramesPublished: Object.fromEntries(this.busFramesPublished),
            busFramesSkipped: this.busFramesSkipped,
            socketTotals: socketStats.totals()
        };
    }

    /** The LISTEN connections this service depends on — see `RealtimeProvider.health`. */
    health(): RealtimeListenerHealth[] {
        const listeners: RealtimeListenerHealth[] = [];
        if (this.cdcActive && this.cdcListener) {
            const { connected, downSince } = this.cdcListener.status();
            listeners.push({ name: "cdc", connected, ...(downSince !== undefined ? { downSince } : {}) });
        }
        if (this.crossInstanceListener) {
            const { connected, downSince } = this.crossInstanceListener.status();
            listeners.push({ name: "cross-instance", connected, ...(downSince !== undefined ? { downSince } : {}) });
        }
        const bus = this.bus instanceof PostgresChannelBus ? this.bus.status() : undefined;
        if (bus) {
            listeners.push({ name: "channel-bus", connected: bus.connected, ...(bus.downSince !== undefined ? { downSince: bus.downSince } : {}) });
        }
        return listeners;
    }

    /**
     * Enable database-level change capture as the realtime source.
     *
     * A dedicated LISTEN client consumes committed changes from the `cora_cdc`
     * channel (fed by CDC triggers — see {@link provisionTriggerCdc}) and routes
     * them into the same {@link notifyUpdate} pipeline used by API mutations. The
     * effect: subscribers see a change no matter how it was written — psql, a
     * cron in another service, raw SQL, or the Studio SQL editor — exactly like
     * Supabase Realtime tailing the WAL.
     *
     * Because CDC observes every commit on every instance, it also *replaces* the
     * legacy per-mutation cross-instance broadcast (see the guard in
     * {@link notifyUpdate}); callers should not also call {@link startListening}.
     *
     * @param connectionString Direct Postgres connection for the LISTEN client
     *                         (bypass PgBouncer — LISTEN needs a session connection).
     */
    async enableCdc(connectionString: string, options: { channel?: string } = {}): Promise<void> {
        await this.activateCdc(() => new CdcListener(
            connectionString,
            (events) => this.handleCdcEvents(events),
            () => this.resyncSubscriptions(),
            realtimeListenerApplicationName(this.listenerInstanceName, "cdc"),
            options.channel
        ));
    }

    /**
     * Enable change capture read from the write-ahead log instead of NOTIFY —
     * `REALTIME_CDC=wal`. Same events, same pipeline as {@link enableCdc};
     * writers pay for no trigger and no NOTIFY. Rejects when the stream cannot
     * be opened (see {@link WalCdcListener.start}), leaving CDC inactive so the
     * caller can enable the trigger listener instead.
     *
     * @param tables What provisioning captures, with the columns each table's
     *        rows are addressed by. A table it does not name is addressed by
     *        its replica identity.
     * @param options.publication The publication to stream: {@link CDC_PUBLICATION},
     *        unless the database has only the one an older version made
     *        (see `installedCdcPublication`).
     */
    async enableWalCdc(connectionString: string, tables: readonly CdcTableRef[], options: { publication?: string } = {}): Promise<void> {
        const identity = new Map(tables.map((t) => [`${t.schema}.${t.table}`, t.identityColumns ?? []]));
        await this.activateCdc(() => new WalCdcListener({
            connectionString,
            publication: options.publication ?? CDC_PUBLICATION,
            onEvents: (events) => this.handleCdcEvents(events),
            onReconnect: () => this.resyncSubscriptions(),
            identityColumns: (schema, table) => identity.get(`${schema}.${table}`),
            applicationName: realtimeListenerApplicationName(this.listenerInstanceName, "wal")
        }));
    }

    private async activateCdc(create: () => CdcSource): Promise<void> {
        if (this.cdcActive) {
            logger.warn("⚠️ [CDC] enableCdc called but CDC is already active. Ignoring.");
            return;
        }
        this.cdcTableMap = this.buildCdcTableMap();
        const listener = create();
        this.cdcListener = listener;
        try {
            // start() validates the initial connection; if it can't be established
            // it rejects here, and we leave CDC inactive so the caller can fall
            // back to app-level realtime rather than silently dropping events.
            await listener.start();
        } catch (err) {
            await listener.stop().catch(() => { /* best effort */ });
            this.cdcListener = undefined;
            this.cdcTableMap = undefined;
            throw err;
        }
        // Stopped while it was starting.
        if (this.cdcListener !== listener) return;
        this.cdcActive = true;
        // The bootstrapper says the same thing one line later, in the
        // vocabulary of the setting that produced it (REALTIME_CDC).
        logger.debug(
            `📡 [RealtimeService] Database-level change capture ACTIVE — writes from ANY source now emit realtime events ` +
            `(${this.cdcTableMap.size} mapped table key(s)).`
        );
    }

    /**
     * Refetch every live subscription, as a change to its path would.
     *
     * Called when a LISTEN connection (CDC, or the cross-instance broadcast)
     * is listening again after a drop. Postgres does not queue NOTIFY for a
     * session that is not listening, so every change committed while it was
     * down — by another instance, psql, a cron — reached nobody here, and a
     * subscriber held its pre-gap rows until some later change to the same
     * collection happened to arrive. And called when the tables or their
     * policies changed, which is a change to what each list shows that no row
     * announces. Each refetch runs under the subscription's own scope, so
     * this decides only who looks again; they take their turns in the refetch
     * queue, one read per group.
     *
     * @outsidePromise Between the driver's own parts.
     */
    resyncSubscriptions(): void {
        for (const group of this.groups.values()) {
            this.scheduleGroupRefetch(group);
        }
    }

    /**
     * Read the served tables again into the maps a captured change is routed
     * by (table → served table, junction → the lists it links), after the
     * registry's tables changed (a live schema apply, a push), and have every
     * subscription look at the tables as they are now. The first is left while
     * change capture is off: it is built when that starts.
     */
    refreshTableMaps(): void {
        // A column the apply made private is one a subscription may no longer
        // filter or sort by. Its next read would be refused, but when that
        // came would tell of a row that matches. (An in-process listener is
        // trusted code: its next read tells it.)
        for (const [clientId, keys] of this.subscriptionsByClient) {
            if (!this.clients.has(clientId)) continue;
            for (const key of [...keys]) {
                const subscription = this._subscriptions.get(key);
                if (!subscription) continue;
                this.endIfUnreadable(clientId, subscription, subscription.authContext).catch((error) => {
                    // Its path is gone with the edit: its next read is refused.
                    this.debugLog(`Could not check subscription ${subscription.subscriptionId} against the edited schema`, error);
                });
            }
        }
        // A list's pre-filter read its table's columns and hooks, which the
        // apply may have changed: compiled again, against the new tables.
        for (const group of this.groups.values()) {
            this.unindexUnderRows(group);
            this.indexUnderRows(group);
            if (group.type !== "collection") continue;
            this.unindexPrefilter(group);
            this.unscheduledPlainListGroups.get(group.path)?.delete(group);
            this.indexPrefilter(group);
            if (this.unscheduledListGroups.get(group.path)?.has(group)) this.markListGroupUnscheduled(group);
        }
        // One that failed over what the change put right has nothing else to
        // ask it again, and the others may show a column that is gone.
        this.resyncSubscriptions();
        this.junctionLinkMap = undefined;
        if (this.cdcTableMap) this.cdcTableMap = this.buildCdcTableMap();
    }

    /**
     * Try `retire` every `intervalMs` until it answers true — how a
     * WAL-streaming instance takes the capture triggers off once the last
     * instance still listening on them is gone. Replaces any earlier schedule;
     * stopped with the CDC listener.
     */
    scheduleTriggerCaptureRetirement(retire: () => Promise<boolean>, intervalMs: number): void {
        this.cancelTriggerCaptureRetirement();
        let running = false;
        const timer = setInterval(() => {
            if (running) return;
            running = true;
            void retire()
                .then((done) => {
                    if (done && this.triggerRetirementTimer === timer) this.cancelTriggerCaptureRetirement();
                })
                .catch((error) => this.debugLog("[CDC] Retiring the capture triggers failed; trying again later", error))
                .finally(() => { running = false; });
        }, intervalMs);
        unref(timer);
        this.triggerRetirementTimer = timer;
    }

    private cancelTriggerCaptureRetirement(): void {
        if (this.triggerRetirementTimer) clearInterval(this.triggerRetirementTimer);
        this.triggerRetirementTimer = undefined;
    }

    /** Stop the CDC listener and clear its state. */
    async stopCdc(): Promise<void> {
        this.cancelTriggerCaptureRetirement();
        this.cdcActive = false;
        if (this.cdcListener) {
            await this.cdcListener.stop();
            this.cdcListener = undefined;
        }
        this.cdcTableMap = undefined;
        this.junctionLinkMap = undefined;
        this.recentAppEmits.clear();
        this.unpairedCdc.clear();
        this.cdcBacklog = [];
        this.commitVisibility.clear();
    }

    /**
     * Build the reverse map from database table → collection. A change event
     * carries `schema` + `table`; realtime subscriptions are keyed by collection
     * path (slug). We index by both `schema.table` and bare `table` so the lookup
     * works whether or not the collection declares an explicit schema.
     */
    private buildCdcTableMap(): Map<string, RuntimeTable> {
        const map = new Map<string, RuntimeTable>();
        for (const served of this.registry.tables()) {
            const { schema, table } = served.descriptor;
            map.set(`${schema}.${table}`, served);
            // Bare-table fallback; first registration wins to keep it deterministic.
            if (!map.has(table)) map.set(table, served);
        }
        return map;
    }

    private resolveTableForChange(schema: string, table: string): RuntimeTable | undefined {
        if (!this.cdcTableMap) return undefined;
        return this.cdcTableMap.get(`${schema}.${table}`) ?? this.cdcTableMap.get(table);
    }

    /**
     * Route a captured database change into the realtime pipeline.
     *
     * Delivery is RLS-safe by construction: the event carries the changed row's
     * key and nothing else, and even that is NOT forwarded to subscribers. Instead the change is marked invalidated, so
     * every matching subscription re-reads the row under its own auth context via
     * {@link fetchCollectionWithAuth} / {@link fetchEntityWithAuth}. A subscriber
     * therefore only ever receives rows its RLS policies permit — filtering is per
     * subscriber, never per publisher.
     */
    /**
     * Route the rows one notification names — a statement's batch, or one row.
     *
     * Each is handled as a change on its own (the app-emit de-duplication and
     * single-row addressing are per row), at most {@link CDC_ROWS_PER_TURN} in
     * one turn of the event loop; the rest wait in order for the next turns. A
     * socket read hands the listener up to 2 MB of notifications at once, and
     * batched that is ~250k rows: handled in one go, the event loop stalled
     * for ~400 ms. Sliced, a 1M-row statement is ~200 short turns that timers,
     * sockets and requests run between.
     */
    private handleCdcEvents(events: CdcChangeEvent[]): void {
        if (events.length === 0) return;
        this.commitVisibility.note(events);
        this.cdcBacklog.push(events);
        this.drainCdcBacklog();
    }

    private drainCdcBacklog(): void {
        while (this.cdcBacklog.length > 0) {
            const room = RealtimeService.CDC_ROWS_PER_TURN - this.cdcTurnRows;
            if (room <= 0) return;
            const head = this.cdcBacklog[0];
            const slice = head.length <= room ? head : head.splice(0, room);
            if (slice === head) this.cdcBacklog.shift();
            if (this.cdcTurnRows === 0) {
                // The next turn starts a new budget, and carries on with what is left.
                setImmediate(() => {
                    this.cdcTurnRows = 0;
                    this.drainCdcBacklog();
                });
            }
            this.cdcTurnRows += slice.length;
            for (const event of slice) {
                this.handleCdcEvent(event).catch((error) => {
                    logger.error("❌ [CDC] Failed to route a change notification", { error });
                });
            }
        }
    }

    private async handleCdcEvent(event: CdcChangeEvent): Promise<void> {
        const served = this.resolveTableForChange(event.schema, event.table);
        if (!served) {
            // A junction table backs no collection, but its rows *are* a child
            // list. Route the change to the lists it changes before giving up.
            if (await this.handleJunctionCdcEvent(event)) return;

            // Unmapped table (not backed by a collection) — nothing to deliver.
            this.debugLog(`📡 [CDC] Ignoring change on unmapped table ${event.schema}.${event.table}`);
            return;
        }

        const path = served.slug;
        // A TRUNCATE names no row: it changed every one.
        const id = event.op === "TRUNCATE" ? ANY_ROW : this.extractIdFromCdcRow(served, event.row);

        // Deletes carry a null row (subscribers drop the id); inserts/updates carry
        // an invalidation marker that forces a per-subscriber RLS-bound refetch.
        const row = event.op === "DELETE" || event.op === "TRUNCATE" ? null : { _corabase_invalidated: true };

        await this.notifyUpdate(path, id, row, undefined, /* broadcast */ false, /* origin */ "cdc", this.cdcChangeImage(served, event));
        // A junction table a project serves is a table of rows and of links.
        await this.handleJunctionCdcEvent(event, true);
    }

    /** The relations whose links are the rows of this table. */
    private linksHeldBy(schema: string | undefined, table: string): JunctionLink[] {
        this.junctionLinkMap ??= buildJunctionLinkMap(this.registry);
        return this.junctionLinkMap.get(`${schema}.${table}`) ?? this.junctionLinkMap.get(table) ?? [];
    }

    /**
     * What a captured change says about the row's two versions, by column
     * key — which list groups it can reach, never what they receive.
     *
     * From the WAL, the values it streamed (`CdcChangeEvent.values`). From the
     * capture trigger, the key alone, and only where the op pins the other
     * version: an insert had no row before, a delete has none after. A
     * trigger's update names the new key only — the old one may differ — and
     * a key too large to send names nothing: both are unknown.
     */
    private cdcChangeImage(served: RuntimeTable, event: CdcChangeEvent): RowChangeImage | undefined {
        if (event.op === "TRUNCATE") return undefined;
        const byKey = (values: Record<string, unknown> | null | undefined): Record<string, unknown> | null | undefined => {
            if (values === null || values === undefined) return values;
            const keyed: Record<string, unknown> = {};
            for (const [columnName, value] of Object.entries(values)) {
                const column = served.columnsBySqlName.get(columnName);
                if (column) keyed[column.key] = value;
            }
            return keyed;
        };
        if (event.values) return { before: byKey(event.values.before), after: byKey(event.values.after) };
        if (event.truncated || Object.keys(event.row).length === 0) return undefined;
        if (event.op === "INSERT") return { before: null, after: byKey(event.row) };
        if (event.op === "DELETE") return { before: byKey(event.row), after: null };
        return undefined;
    }

    /**
     * Deliver a change on a many-to-many junction table as a change to the child
     * lists it belongs to.
     *
     * Linking a tag to a post writes only `posts_tags`. That table backs no
     * collection, so change capture dropped the event as unmapped and the
     * subscribers of `posts/1/tags` never heard about it — every other write in
     * the system was realtime, and this one silently was not. The junction row
     * carries both ids, so it names its own paths exactly.
     *
     * Notifies the nested path rather than either endpoint collection, because
     * invalidation walks *parent* paths and never child ones: telling `tags` it
     * changed would not reach a subscription on `posts/1/tags`.
     *
     * `served`: the table is also served at its own address, where a link can
     * be pointed at another row.
     *
     * Returns whether the table was recognised as a junction.
     */
    private async handleJunctionCdcEvent(event: CdcChangeEvent, served = false): Promise<boolean> {
        const links = this.linksHeldBy(event.schema, event.table);
        if (!links.length) return false;

        if (event.op === "TRUNCATE") {
            // Every link is gone, so every list of this relation that is
            // subscribed to has changed — whichever parent it belongs to.
            for (const link of links) {
                await this.notifyEveryListOf(link, null);
                this.notifyRowsIncluding(link);
            }
            return true;
        }

        for (const link of links) {
            // A trigger names an updated link as it is now, not the list it left.
            const mayHaveLeft = served && event.op === "UPDATE" && !event.values;
            const sourceId = mayHaveLeft ? undefined : event.row?.[link.sourceColumn];
            const targetId = event.row?.[link.targetColumn];
            if (sourceId === undefined || sourceId === null || targetId === undefined || targetId === null) {
                // The change cannot say which lists it belongs to: a key too
                // large to notify, a link that may have been pointed at another
                // row, or a WAL delete whose old tuple carries a surrogate key
                // and not the two ids. Every list of the
                // relation may have changed, so every subscribed one looks
                // again — it used to be skipped, and that link or unlink
                // reached nobody.
                this.debugLog(
                    `📡 [CDC] Junction row on ${event.table} does not name '${link.sourceColumn}'/'${link.targetColumn}' — refreshing every list of ${link.parentSlug}.${link.relationKey}.`
                );
                await this.notifyEveryListOf(link, { _corabase_invalidated: true });
                this.notifyRowsIncluding(link);
                continue;
            }

            const path = joinDataPath([link.parentSlug, String(sourceId), link.relationKey]);
            // An unlink removes the target from this list; a link invalidates it
            // so each subscriber refetches under its own RLS context.
            const row = event.op === "DELETE" ? null : { _corabase_invalidated: true };

            await this.notifyUpdate(
                path,
                String(targetId),
                row,
                undefined,
                /* broadcast */ false,
                /* origin */ "cdc"
            );
            this.notifyRowsIncluding(link, String(sourceId));
        }

        return true;
    }

    /**
     * Ask the single-row subscriptions that include `link`'s relation to look
     * again: `listenById(1, …, { include: ["tags"] })` shows the links of row
     * 1, and a link writes the junction table only. `id` is the row at the
     * link's source end, or absent when the change does not say.
     */
    private notifyRowsIncluding(link: JunctionLink, id?: string): void {
        const rows = id === undefined
            ? this.singleGroupsByPath.get(link.parentSlug)
            : this.singleGroupsByAddress.get(`${link.parentSlug}\u0000${id}`);
        for (const group of rows ?? []) {
            if (this.includesRelation(group.include, link.relationKey)) this.scheduleGroupRefetch(group);
        }
    }

    private includesRelation(include: IncludeSpec | undefined, relation: string): boolean {
        try {
            const asked = normalizeInclude(include);
            return asked !== undefined && (asked.wildcard || Object.hasOwn(asked.tree, relation));
        } catch {
            return false; // Not an include: its own read says so.
        }
    }

    /** Ask every list of the relations `path`'s table holds the links of, when it is a junction table. */
    private async notifyListsLinkedAt(path: string): Promise<void> {
        const slug = this.collectionSlugAt(path);
        const table = slug === undefined ? undefined : this.registry.tableAt(slug)?.descriptor;
        if (!table) return;
        for (const link of this.linksHeldBy(table.schema, table.table)) {
            await this.notifyEveryListOf(link, { _corabase_invalidated: true });
            this.notifyRowsIncluding(link);
        }
    }

    /**
     * Notify every subscribed child list of one many-to-many relation,
     * whichever parent it belongs to — for a junction change that names no
     * single list.
     */
    private async notifyEveryListOf(link: JunctionLink, row: Record<string, unknown> | null): Promise<void> {
        const suffix = `/${link.relationKey}`;
        // `posts/1/tags`, and `authors/2/posts/1/tags` too.
        const lists = [...this.subscribedPaths.keys()].filter((path) =>
            path.endsWith(suffix) && this.collectionSlugAt(path.split("/").slice(0, -2).join("/")) === link.parentSlug);
        for (const path of lists) {
            await this.notifyUpdate(path, ANY_ROW, row, undefined, /* broadcast */ false, /* origin */ "cdc");
        }
    }

    /**
     * Compute the canonical (possibly composite) id string from a captured row,
     * or {@link ANY_ROW} when it names none — a key too large to notify, a
     * table with no key.
     */
    private extractIdFromCdcRow(served: RuntimeTable, row: Record<string, unknown>): string {
        // Unaddressable is a change to the whole collection. It used to reach
        // its lists only: a single-row subscriber of the row it was never heard.
        return deriveRowAddress(this.cdcRowByKeyFields(served, row), served, this.registry) || ANY_ROW;
    }

    /**
     * A captured row with its key under the key's *field* names.
     *
     * The trigger captures the tuple by column — `user_id` — and an address is
     * built from the key's property names — `userId`. Read by property name
     * alone, a key declared apart from its column was never on the captured
     * row, the address fell back to `*`, and no single-row subscriber heard
     * about any write made outside this server.
     */
    private cdcRowByKeyFields(served: RuntimeTable, row: Record<string, unknown>): Record<string, unknown> {
        const keyed: Record<string, unknown> = { ...row };
        for (const { fieldName, columnName } of tableKeyColumns(served)) {
            if (fieldName in row) continue;
            if (columnName in row) keyed[fieldName] = row[columnName];
        }
        return keyed;
    }

    // ── App/CDC de-duplication ──

    private dedupKey(path: string, id: string, databaseId?: string): string {
        return `${databaseId ?? ""}::${path}::${id}`;
    }

    /**
     * Whether change capture will still report the write just announced.
     *
     * Not when it left the row as it was — a save of a to-many relation alone
     * updates no row — and not when a change to that row was captured moments
     * ago with nothing to pair it with: that was this write's echo, arrived
     * first. A mark without an echo to come would take the next change anyone
     * makes to the row for one. Wrong the other way costs a refetch.
     */
    private expectsEcho(key: string, image?: RowChangeImage): boolean {
        if (image?.before && image.after && isDeepStrictEqual(image.before, image.after)) return false;
        const now = Date.now();
        const until = this.unpairedCdc.get(key);
        if (until !== undefined) {
            this.unpairedCdc.delete(key);
            if (until > now) return false;
        }
        return now >= this.unpairedCdcOverflowUntil;
    }

    /** Remember a captured change delivered with no mark — see {@link unpairedCdc}. */
    private noteUnpairedCdc(key: string): void {
        const now = Date.now();
        if (now < this.unpairedCdcOverflowUntil) return;
        const until = now + RealtimeService.CDC_DEDUP_WINDOW_MS;
        if (this.unpairedCdc.size >= RealtimeService.UNPAIRED_CDC_MAX) {
            const live = [...this.unpairedCdc].filter(([, expiry]) => expiry > now);
            this.unpairedCdc = new Map(live);
            if (live.length >= RealtimeService.UNPAIRED_CDC_MAX) {
                this.unpairedCdc.clear();
                this.unpairedCdcOverflowUntil = until;
                return;
            }
        }
        this.unpairedCdc.set(key, until);
    }

    /**
     * Record that this instance just delivered `key` via the app path.
     *
     * Each carries the row it left, so one whose echo never comes is let go of
     * once it has expired, not only when many more follow it: the last
     * thousand rows written used to stay for good. One timer does it for all,
     * once a dedup window while there are any, so the map holds at most two
     * windows' writes, and a burst does not walk it on every one of them.
     */
    private markAppEmit(key: string, image?: RowChangeImage): void {
        const expiry = Date.now() + RealtimeService.CDC_DEDUP_WINDOW_MS;
        // Taken out first, so that the oldest are at the front.
        this.recentAppEmits.delete(key);
        this.recentAppEmits.set(key, image?.before === undefined || image.after === undefined
            ? { expiry, judged: false }
            : { expiry, judged: true, after: image.after });
        this.appEmitPurge ??= this.purgeAppEmitsLater();
    }

    /** Set while {@link recentAppEmits} holds any. */
    private appEmitPurge: ReturnType<typeof setTimeout> | undefined;

    private purgeAppEmitsLater(): ReturnType<typeof setTimeout> {
        const timer = setTimeout(() => {
            const now = Date.now();
            for (const [key, { expiry }] of this.recentAppEmits) {
                if (expiry > now) break;
                this.recentAppEmits.delete(key);
            }
            this.appEmitPurge = this.recentAppEmits.size > 0 ? this.purgeAppEmitsLater() : undefined;
        }, RealtimeService.CDC_DEDUP_WINDOW_MS);
        timer.unref?.();
        return timer;
    }

    /** Take the unexpired record of an app write announced under `key`, if there is one. */
    private consumeAppEmit(key: string): AppEmit | undefined {
        const emit = this.recentAppEmits.get(key);
        if (!emit) return undefined;
        this.recentAppEmits.delete(key);
        return emit.expiry > Date.now() ? emit : undefined;
    }

    // =============================================================================
    // Cross-Instance LISTEN/NOTIFY
    // =============================================================================

    /**
     * Enable cross-instance realtime broadcasting via Postgres LISTEN/NOTIFY.
     * Listens on a dedicated connection (outside the Drizzle pool) for the
     * changes other instances publish, through a {@link PgNotifyListener}: it
     * proves itself with a heartbeat, is replaced when it drops or stops
     * answering, and every subscription is refetched once it is back, since
     * whatever was published meanwhile reached nobody here.
     *
     * A database that cannot be reached at boot does not fail this call: the
     * listener reports itself down (see {@link health}) and keeps dialling.
     * There is no other cross-instance path to fall back to.
     *
     * This is an **optional** feature — if never called, the backend operates
     * in single-instance mode (the default, perfectly fine for most setups).
     *
     * @param connectionString Raw Postgres connection string for the LISTEN client.
     */
    async startListening(connectionString: string): Promise<void> {
        if (this.broadcasting) {
            logger.warn("⚠️ [RealtimeService] startListening called but already listening. Ignoring.");
            return;
        }

        this.broadcasting = true;
        this.crossInstanceListener = new PgNotifyListener({
            connectionString,
            channel: PG_NOTIFY_CHANNEL,
            alsoChannels: [LEGACY_PG_NOTIFY_CHANNEL],
            logLabel: "[RealtimeService]",
            onPayload: (payload, channel) => {
                // A copy of what this version also sent on the new channel.
                if (channel === LEGACY_PG_NOTIFY_CHANNEL && isDualSentCopy(payload)) return;
                return this.handleCrossInstanceNotification(payload);
            },
            onReconnect: () => this.resyncSubscriptions(),
            retryInitialConnect: true,
            applicationName: realtimeListenerApplicationName(this.listenerInstanceName, "entity")
        });
        await this.crossInstanceListener.start();
        logger.info(`📡 [RealtimeService] Cross-instance realtime enabled (instanceId: ${this.instanceId})`);
    }

    /**
     * Announce this process's writes on {@link PG_NOTIFY_CHANNEL} without
     * listening for anyone else's.
     *
     * For a process that serves no websockets (`worker`, `functions`) while
     * change capture is not in effect. It has no subscriber of its own, so it
     * holds no LISTEN connection — but without capture the announcement is
     * the only way the `api` hears that a cron or a function wrote a row.
     * Sending needs only the pool.
     */
    startPublishing(): void {
        if (this.broadcasting) return;
        this.broadcasting = true;
        logger.info(`📡 [RealtimeService] Announcing this process's writes to the instances that serve realtime (instanceId: ${this.instanceId})`);
    }

    /**
     * Stop listening and clean up the dedicated LISTEN connection.
     */
    async stopListening(): Promise<void> {
        this.broadcasting = false;
        const listener = this.crossInstanceListener;
        if (!listener) return;
        this.crossInstanceListener = undefined;
        await listener.stop();
        logger.info("📡 [RealtimeService] Cross-instance realtime disabled.");
    }

    /**
     * Announce a change to the other instances on {@link PG_NOTIFY_CHANNEL},
     * with the rest of its burst. Resolves once the notification carrying it
     * has been sent. Uses the main Drizzle connection (pooled), not the LISTEN
     * client.
     *
     * Changes queued in the same turn of the event loop go out together, as
     * many to a notification as fit under the NOTIFY ceiling: a 1,000-row save
     * used to be 1,000 round trips. A burst of one keeps the single-change
     * shape `{ sid, p, eid, db }`, which an older instance in a rolling deploy
     * still reads; a batch is `{ sid, c: [[p, eid, db], …] }`. Both carry
     * addresses and nothing else.
     */
    private broadcastChange(path: string, id: string, databaseId?: string): Promise<void> {
        const change = { p: path, eid: id, db: databaseId ?? null };
        this.pendingBroadcasts.set(JSON.stringify([change.p, change.eid, change.db]), change);
        this.broadcastFlush ??= new Promise<void>((resolve) => setImmediate(resolve)).then(() => this.flushBroadcasts());
        return this.broadcastFlush;
    }

    private async flushBroadcasts(): Promise<void> {
        this.broadcastFlush = undefined;
        const changes = [...this.pendingBroadcasts.values()];
        this.pendingBroadcasts.clear();
        for (const payload of packEntityChanges(this.instanceId, changes)) {
            await this.db.execute(drizzleSql`SELECT pg_notify(${PG_NOTIFY_CHANNEL}, ${payload})`);
        }
    }

    /** One notification another instance published on {@link PG_NOTIFY_CHANNEL}: one change, or a batch. */
    private async handleCrossInstanceNotification(payload: string): Promise<void> {
        try {
            const parsed = JSON.parse(payload) as {
                sid: string;
                p?: string;
                eid?: string;
                db?: string | null;
                c?: Array<[string, string, string | null]>;
            };

            // Skip our own notifications — already processed locally
            if (parsed.sid === this.instanceId) return;

            // A foreign sid is proof of a second process. Nothing here
            // needs that fact, but the channel path does — see
            // `warnIfMemoryBusOnMultiplePods`.
            this.foreignInstanceSeen = true;

            const changes: Array<[string, string, string | null]> = Array.isArray(parsed.c)
                ? parsed.c
                : [[parsed.p!, parsed.eid!, parsed.db ?? null]];
            this.debugLog(`📡 [RealtimeService] Received ${changes.length} cross-instance change(s) from ${parsed.sid}`);

            // Local fan-out only (broadcast=false, so nothing is re-announced).
            // The row is not read here: every subscriber's frame is a refetch
            // under its own scope, so the marker is all a change has to say.
            for (const [path, id, db] of changes) {
                await this.notifyUpdate(path, id, { _corabase_invalidated: true }, db ?? undefined, false);
            }
        } catch (err) {
            logger.error("❌ [RealtimeService] Error processing cross-instance notification", { error: err });
        }
    }
}

/**
 * The bytes a notification on the entity channel may take. `pg_notify` refuses
 * 8000 and over; the rest is headroom.
 */
const ENTITY_NOTIFY_MAX_BYTES = 7500;

/**
 * Pack `changes` into as few payloads as fit under
 * {@link ENTITY_NOTIFY_MAX_BYTES}. One change keeps the single-change shape.
 * Each carries {@link DUAL_SENT_FIELD}: it is published on both channels.
 */
export function packEntityChanges(sid: string, changes: Array<{ p: string; eid: string; db: string | null }>): string[] {
    if (changes.length === 1) {
        const [{ p, eid, db }] = changes;
        return [JSON.stringify({ sid, p, eid, db, [DUAL_SENT_FIELD]: 1 })];
    }
    const payloads: string[] = [];
    const head = `{"sid":${JSON.stringify(sid)},"${DUAL_SENT_FIELD}":1,"c":[`;
    let batch: string[] = [];
    let bytes = Buffer.byteLength(head) + 2;
    for (const { p, eid, db } of changes) {
        const entry = JSON.stringify([p, eid, db]);
        const entryBytes = Buffer.byteLength(entry) + 1;
        if (batch.length > 0 && bytes + entryBytes > ENTITY_NOTIFY_MAX_BYTES) {
            payloads.push(`${head}${batch.join(",")}]}`);
            batch = [];
            bytes = Buffer.byteLength(head) + 2;
        }
        batch.push(entry);
        bytes += entryBytes;
    }
    if (batch.length > 0) payloads.push(`${head}${batch.join(",")}]}`);
    return payloads;
}

/**
 * Alias for RealtimeService, named after the engine it serves.
 */
export const PostgresRealtimeProvider = RealtimeService;
