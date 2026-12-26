import { createHmac, randomUUID } from "crypto";
import type { TableDescriptor } from "@corabase/types";
import { CORABASE_INTERNAL_SCHEMAS, isCorabaseInternalTable, withheldTablesIn } from "@corabase/common";
import { CORABASE_SCHEMA } from "@corabase/types";
import { extractDbError, isDatabaseUnreachable } from "../api/errors";
import { BlockedUrlError } from "./outbound-url-guard";
import { createOutboundPost, type OutboundPost, type OutboundResponse } from "./outbound-post";
import { logger } from "../utils/logger";
import { timerDelay } from "../utils/timer-delay";
import { currentAmbientTransaction } from "../db/ambient-transaction";
import type { JobQueueClient } from "../jobs/types";
import { JobNotMineError, PermanentJobError, RetryJobError } from "../jobs/job-queue";

/**
 * The task name a queued webhook delivery is stored under.
 *
 * It is written into `cora.jobs` rows that outlive the deploy that wrote them,
 * so a worker also takes the deliveries queued under
 * {@link LEGACY_WEBHOOK_DELIVERY_TASK}. A worker on older code claims only the
 * tasks it registered, so it leaves these to an updated peer.
 */
export const WEBHOOK_DELIVERY_TASK = "corabase.webhook.deliver";

/** The task name before the rename to Corabase, which deliveries queued then carry. */
export const LEGACY_WEBHOOK_DELIVERY_TASK = "rebase.webhook.deliver";

export interface WebhookConfig {
    id: string;
    url: string;
    secret?: string;
    headers?: Record<string, string>;
    /** `INSERT`, `UPDATE`, `DELETE`, or `*` for all three. */
    events: string[];
    /** The table's slug, or `*` for every table but Corabase's own — see {@link watches}. */
    table: string;
    enabled: boolean;
}

/**
 * What built-in auth puts beside an auth table that has a schema of its own.
 * Every other table of Corabase's is in `cora`, so a `jobs` there is the
 * project's. The driver creates them; its `other-applications-tables-pglite.test.ts`
 * holds this list to what it creates.
 */
export const AUTH_TABLES_BESIDE_ACCOUNTS: readonly string[] = [
    "user_identities",
    "refresh_tokens",
    "password_reset_tokens",
    "magic_link_tokens",
    "mfa_factors",
    "mfa_challenges",
    "recovery_codes",
    "app_config",
    "schema_meta"
];

/**
 * Whether a table is one of Corabase's own, which a webhook on `*` leaves out:
 * the accounts, wherever the project's auth table keeps them, and Corabase's
 * bookkeeping (sessions, keys, jobs).
 *
 * The schema alone does not say it. `defineAuthTable` puts its table in
 * `public` unless told otherwise, and built-in auth keeps its sessions and
 * identities beside an auth table that has a schema of its own.
 *
 * A declared table is the project's, in `cora` and with a name like
 * `drizzle_notes` too, unless `cora` holds one of Corabase's by that name. One
 * that is not declared there is taken for Corabase's: a table of ours missing
 * from every list must not go out.
 *
 * @param authTable the table built-in auth serves its accounts from.
 * @param declared whether the project declares the table.
 */
export function isCorabaseOwnTable(
    table: Pick<TableDescriptor, "schema" | "table" | "auth">,
    authTable: Pick<TableDescriptor, "schema"> | undefined,
    declared: boolean
): boolean {
    if (table.auth !== undefined) return true;
    if (table.schema === CORABASE_SCHEMA) return !declared || withheldTablesIn(CORABASE_SCHEMA).includes(table.table);
    return CORABASE_INTERNAL_SCHEMAS.includes(table.schema)
        || (!declared && isCorabaseInternalTable(table.table, table.schema))
        // In `public` these names are the project's: Corabase puts none of its own there.
        || (table.schema !== "public" && table.schema === authTable?.schema && AUTH_TABLES_BESIDE_ACCOUNTS.includes(table.table));
}

/**
 * Whether `webhook` listens to the table `table`; `own` when it is one of
 * Corabase's own ({@link isCorabaseOwnTable}).
 *
 * `*` leaves those out. Somebody who asks for "all tables" means the
 * project's own, and must not find out from their receiver's logs that every
 * account's row went there too. A webhook that names such a table still gets it.
 */
function watches(webhook: WebhookConfig, table: string, own: boolean): boolean {
    return webhook.table === table || (webhook.table === "*" && !own);
}

export interface WebhookDeliveryResult {
    webhookId: string;
    event: string;
    payload: Record<string, unknown>;
    statusCode: number;
    responseBody: string;
    success: boolean;
    /**
     * The attempt this result is from, counting from 1. `0` for a delivery
     * refused before any attempt: an in-process queue that was full, with
     * `statusCode: 0` and `responseBody: "queue full"`.
     */
    attemptNumber: number;
    /**
     * `true` on the last word about a delivery that did not arrive: nothing
     * tries it again. Absent on a failure that is retried, and on a success.
     */
    givenUp?: boolean;
}

export interface WebhookDispatcherOptions {
    /**
     * Deliver to destinations that resolve to loopback, link-local or private
     * addresses. Off by default. Turning it on re-opens SSRF: anyone who can
     * choose a webhook URL can then reach the pod's metadata endpoint, the
     * cluster API server and the database — and read the first 1000 bytes of
     * the answer back out of `responseBody`. Only for a receiver you run
     * yourself on the same host or network.
     */
    allowPrivateNetworks?: boolean;
    /**
     * Deadline for one attempt, covering the response body as well as the
     * headers. Defaults to 10s.
     */
    timeoutMs?: number;
    /**
     * Called with the final result of every delivery, including the ones
     * started by {@link WebhookDispatcher.enqueueEntityChange} — which return
     * nothing to their caller, so this is the only place their failures
     * surface. A delivery queued on a {@link jobQueue} is reported after each
     * attempt that was sent; `givenUp` marks the last one.
     */
    onDelivery?: (result: WebhookDeliveryResult) => void;
    /**
     * Hostname resolver used by the destination guard — once per new
     * connection, and its answer is where the connection goes. Defaults to
     * `dns.lookup`; injected by tests so a unit suite never asks a resolver.
     */
    lookup?: (hostname: string) => Promise<string[]>;
    /**
     * Where {@link WebhookDispatcher.enqueueEntityChange} puts deliveries.
     *
     * Without it they go to an in-memory array that a crash or a deploy
     * empties. With it they are rows, retried with backoff by a worker that
     * may not even be the process that queued them.
     */
    jobQueue?: JobQueueClient;
}

/**
 * A delivery attempt, plus whether another one could ever go differently.
 * A refused destination or a redirect fails the same way every time; sleeping
 * 6 seconds to prove it is 6 seconds of somebody's transaction.
 */
interface DeliveryAttempt {
    result: WebhookDeliveryResult;
    terminal: boolean;
    /** The receiver did not answer within the timeout. */
    timedOut?: boolean;
}

interface QueuedDelivery {
    webhook: WebhookConfig;
    event: string;
    payload: Record<string, unknown>;
    /** Sent as `X-Webhook-Delivery` on every attempt at this delivery. */
    deliveryId: string;
}

/**
 * What a delivery queued as a job carries: the webhook's id — never its
 * secret — and the delivery id every attempt sends, so a receiver can
 * deduplicate the queue's at-least-once retries. Rows queued before the id was
 * stored have none; the job's own id stands in for it.
 */
export interface QueuedWebhookDelivery {
    webhookId: string;
    event: string;
    payload: Record<string, unknown>;
    deliveryId?: string;
}

/**
 * One webhook's in-process deliveries, in the order they were queued, and the
 * loop working through them. Each webhook has its own, so a receiver that is
 * down — six seconds of backoff per delivery when it refuses, thirty-six when
 * it times out — only ever delays itself.
 */
interface DeliveryLane {
    queue: QueuedDelivery[];
    running: Promise<void>;
    /** Deliveries refused since the lane last had room, while it is full. */
    refused: number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The wait after each failed attempt at a delivery queued as a job, before
 * jitter: 24.7 hours in all, so a receiver that is down for a day still gets
 * what it missed. The first ones ride out a restart; from the eighth on a
 * delivery costs a receiver that stays down one request every three hours.
 */
const QUEUED_RETRY_DELAYS_MS = [
    5_000, 30_000, 2 * MINUTE, 10 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR,
    3 * HOUR, 3 * HOUR, 3 * HOUR, 3 * HOUR, 3 * HOUR, 3 * HOUR, 3 * HOUR
];

/** Attempts at a delivery queued as a job, whatever the queue gives its other tasks. */
const QUEUED_MAX_ATTEMPTS = QUEUED_RETRY_DELAYS_MS.length + 1;

/**
 * After this many queued attempts in a row that ran out of time, a webhook's
 * receiver is taken to hang: for {@link HANGING_RECEIVER_PAUSE_MS} its
 * deliveries go back to the queue unsent, and then one of them finds out
 * whether it answers again. Each would otherwise hold a worker for the whole
 * timeout, and the deliveries of every other webhook wait behind them.
 */
const HANGING_RECEIVER_TIMEOUTS = 3;
const HANGING_RECEIVER_PAUSE_MS = 30_000;

/**
 * Attempts at a delivery whose webhook nobody knows, about a quarter of an
 * hour: a deploy that adds a webhook is over by then, and after that it was deleted.
 */
const UNKNOWN_WEBHOOK_ATTEMPTS = 5;

/**
 * For how long after its start a process does not give up on a webhook it does
 * not know. Its worker takes jobs before the application has registered its own
 * webhooks, and a delivery that waited out hours of its receiver's outage is
 * past {@link UNKNOWN_WEBHOOK_ATTEMPTS} by then.
 */
const NEW_DISPATCHER_MS = 10 * MINUTE;

/**
 * The wait after `attempt`, a fifth longer at most: deliveries that failed
 * together do not come back together. Never shorter, which would eat into the day.
 */
function queuedRetryDelay(attempt: number): number {
    const delay = QUEUED_RETRY_DELAYS_MS[Math.min(Math.max(attempt, 1), QUEUED_RETRY_DELAYS_MS.length) - 1];
    return Math.round(delay * (1 + Math.random() * 0.2));
}

/** Read at most this much of a response before cancelling the rest. */
const MAX_RESPONSE_BYTES = 64 * 1024;

/**
 * Deliveries one webhook's in-process lane holds waiting, beside the one in
 * flight. Past it, a new delivery is refused and reported through
 * `onDelivery` rather than queued.
 *
 * Without a bound, a receiver that stayed down kept every change queued for it
 * — each holding the row it describes — and at one write a second that is
 * about 7,000 deliveries an hour, until the process ran out of memory. The
 * `jobQueue` path has no such limit: its queue is rows.
 */
const MAX_QUEUED_DELIVERIES_PER_WEBHOOK = 10_000;

export class WebhookDispatcher {
    private webhooks: WebhookConfig[] = [];
    /** The ids it was given switched off: its own, though nothing is sent to them. */
    private disabled = new Set<string>();
    /** Queued attempts in a row that timed out, by webhook, and until when it is left alone. */
    private hanging = new Map<string, { timeouts: number; until: number }>();
    /** Attempts per in-process delivery, the first included. */
    private maxRetries = 3;
    /**
     * The wait before each attempt after the first: 1 s before the second, 5 s
     * before the third. One per retry — a third entry here was never reached.
     */
    private retryDelays = [1000, 5000];
    private readonly options: WebhookDispatcherOptions;
    private readonly timeoutMs: number;
    private readonly createdAt = Date.now();
    /** In-process deliveries, one lane per webhook id. A lane is removed when it empties. */
    private lanes = new Map<string, DeliveryLane>();

    /** Sends one attempt, through the destination guard — see `outbound-post.ts`. */
    private readonly post: OutboundPost;

    constructor(options: WebhookDispatcherOptions = {}) {
        this.options = options;
        this.timeoutMs = options.timeoutMs ?? 10000;
        this.post = createOutboundPost({
            allowPrivateNetworks: options.allowPrivateNetworks,
            lookup: options.lookup
        });
    }

    /** Register webhooks to watch */
    setWebhooks(webhooks: WebhookConfig[]): void {
        this.webhooks = webhooks.filter(w => w.enabled);
        this.disabled = new Set(webhooks.filter(w => !w.enabled).map(w => w.id));
    }

    /**
     * Whether any enabled webhook listens to the table `table` (by slug). With
     * `own`, for one of Corabase's own tables, a webhook on `*` does not count.
     */
    watchesTable(table: string, own = false): boolean {
        return this.webhooks.some(w => watches(w, table, own));
    }

    /**
     * Called when a entity changes — checks if any webhook matches, and awaits
     * every delivery, retries included. The matching webhooks are delivered to
     * at the same time, so the wait is the slowest receiver's, not the sum of
     * all of them; the results come back in webhook order either way.
     *
     * **Do not await this inside a collection callback.** `afterSave` and
     * `afterDelete` run inside the write's Postgres transaction, so awaiting a
     * delivery here holds a pooled connection and the row's locks for as long
     * as the slowest receiver takes to answer — up to ~36s across three
     * attempts. Use {@link enqueueEntityChange} there; this method is for a
     * custom function or a job that wants the results.
     *
     * `own` says the table is one of Corabase's own, such as the accounts: a
     * webhook on `*` is then left out.
     */
    async onEntityChange(
        table: string,
        event: "INSERT" | "UPDATE" | "DELETE",
        id: string,
        entity: Record<string, unknown> | null,
        previousEntity?: Record<string, unknown> | null,
        own = false,
        schema = "public"
    ): Promise<WebhookDeliveryResult[]> {
        const jobs = this.buildDeliveries(table, event, entity, previousEntity, own, schema);

        // One delivery per matching webhook, so nothing here has an order to
        // keep but the results', which `Promise.all` keeps.
        return Promise.all(jobs.map(async (job) => {
            const result = await this.deliverWithRetry(job.webhook, job.event, job.payload, job.deliveryId);
            this.options.onDelivery?.(result);
            return result;
        }));
    }

    /**
     * Queue the same deliveries and return immediately.
     *
     * This is the form a collection callback wants. `afterSave` is awaited
     * *inside* the transaction that wrote the row, so anything it awaits is
     * transaction time; queueing hands the HTTP to a drain loop that runs
     * after the callback returns, and the transaction commits without waiting
     * for a third party. It also means a receiver that is down can no longer
     * fail the customer's write.
     *
     * Called inside a write — from a callback — the deliveries share that
     * write's fate: none goes out before it commits, or at all if it rolls
     * back. With `jobQueue` set, each is a row in `cora.jobs` that the write's
     * own transaction inserts, so it is there exactly when the change is, and
     * survives a crash, a deploy and the pod being rescheduled. A write on
     * another database than the queue's inserts it right after its commit,
     * and a crash in between loses it.
     *
     * The cost, when no `jobQueue` is configured: the queue is in-process and
     * in-memory. A crash or a deploy between the commit and the delivery drops
     * the event. Use {@link flush} on shutdown, and `onDelivery` to record
     * failures.
     *
     * `own` is read as {@link onEntityChange} reads it.
     */
    enqueueEntityChange(
        table: string,
        event: "INSERT" | "UPDATE" | "DELETE",
        id: string,
        entity: Record<string, unknown> | null,
        previousEntity?: Record<string, unknown> | null,
        own = false
    ): void {
        // A delivery that could not be inserted has undone the write it was
        // part of, which is where that is reported.
        this.recordEntityChange(table, event, id, entity, previousEntity, own).catch(() => undefined);
    }

    /**
     * {@link enqueueEntityChange}, resolved once the deliveries are part of
     * the write the caller is inside, and rejected with the database's failure
     * when they cannot be. For the framework's own listener, which can await it.
     *
     * @internal
     */
    async recordEntityChange(
        table: string,
        event: "INSERT" | "UPDATE" | "DELETE",
        _id: string,
        entity: Record<string, unknown> | null,
        previousEntity?: Record<string, unknown> | null,
        own = false,
        schema = "public"
    ): Promise<void> {
        const jobs = this.buildDeliveries(table, event, entity, previousEntity, own, schema);
        if (jobs.length === 0) return;

        const ambient = currentAmbientTransaction();
        const queue = this.options.jobQueue;
        if (!ambient) {
            this.dispatchDeliveries(jobs);
        } else if (queue?.joinsWrite?.()) {
            await Promise.all(jobs.map(job => this.queueDelivery(queue, job).catch((error: unknown) => {
                if (extractDbError(error) || isDatabaseUnreachable(error)) throw error;
                // It never got to the database, so the write stands.
                ambient.afterCommit(() => this.fallBackToMemory(job, error));
            })));
        } else {
            ambient.afterCommit(() => this.dispatchDeliveries(jobs));
        }
    }

    /**
     * The webhook is referenced by id rather than embedded. Its `secret`
     * would otherwise be written into `cora.jobs` in cleartext and sit
     * there for as long as retention keeps the row — and a webhook edited
     * between the enqueue and the delivery should go out as it is now, not
     * as it was.
     */
    private async queueDelivery(queue: JobQueueClient, job: QueuedDelivery): Promise<void> {
        await queue.enqueue(WEBHOOK_DELIVERY_TASK, {
            webhookId: job.webhook.id,
            event: job.event,
            payload: job.payload,
            deliveryId: job.deliveryId
        } satisfies QueuedWebhookDelivery, { maxAttempts: QUEUED_MAX_ATTEMPTS });
    }

    /**
     * The one case where the durable path is worse than the memory one, so it
     * does not fail silently — and the delivery still goes out rather than
     * being lost.
     */
    private fallBackToMemory(job: QueuedDelivery, error: unknown): void {
        logger.error("[webhooks] Could not queue a delivery; falling back to in-process", { error });
        this.enqueueInProcess([job]);
    }

    private dispatchDeliveries(jobs: QueuedDelivery[]): void {
        const queue = this.options.jobQueue;
        if (queue) {
            for (const job of jobs) {
                this.queueDelivery(queue, job).catch((error: unknown) => this.fallBackToMemory(job, error));
            }
            return;
        }

        this.enqueueInProcess(jobs);
    }

    /**
     * Append each delivery to its webhook's lane, starting the lane if it is
     * idle. Deliveries to one webhook keep their order; deliveries to
     * different webhooks no longer wait for each other — one serial queue for
     * every webhook meant a receiver that refused connections held every
     * other receiver six seconds per queued event.
     */
    private enqueueInProcess(jobs: QueuedDelivery[]): void {
        for (const job of jobs) {
            const id = job.webhook.id;
            const lane = this.lanes.get(id);
            if (lane) {
                if (lane.queue.length >= MAX_QUEUED_DELIVERIES_PER_WEBHOOK) {
                    this.refuse(lane, job);
                    continue;
                }
                lane.queue.push(job);
                continue;
            }
            const started: DeliveryLane = { queue: [job], running: Promise.resolve(), refused: 0 };
            this.lanes.set(id, started);
            started.running = this.drainLane(id, started);
        }
    }

    /**
     * Turn a delivery away from a full lane, and say so: through `onDelivery`
     * for each one — the hook a caller of {@link enqueueEntityChange} already
     * watches for failures — and in the server log once per burst.
     */
    private refuse(lane: DeliveryLane, job: QueuedDelivery): void {
        if (lane.refused === 0) {
            logger.warn(
                `[webhooks] Webhook "${job.webhook.id}" has ${MAX_QUEUED_DELIVERIES_PER_WEBHOOK} deliveries ` +
                "waiting in this process; refusing new ones until it drains. Each is reported to onDelivery " +
                "as \"queue full\". Pass a jobQueue to keep deliveries as rows instead."
            );
        }
        lane.refused++;
        try {
            this.options.onDelivery?.({
                webhookId: job.webhook.id,
                event: job.event,
                payload: job.payload,
                statusCode: 0,
                responseBody: "queue full",
                success: false,
                attemptNumber: 0,
                givenUp: true
            });
        } catch (error) {
            // This runs inside the caller's `enqueueEntityChange` — a
            // collection callback, or a commit hook — which must not throw.
            logger.error("[webhooks] onDelivery threw while reporting a refused delivery", { error });
        }
    }

    /** Send a single test delivery through the same SSRF guard and HMAC signer. */
    async sendTest(webhook: WebhookConfig, payload: Record<string, unknown>): Promise<WebhookDeliveryResult> {
        const deliveryId = randomUUID();
        const attempt = await this.deliver(webhook, "test", payload, 1, deliveryId);
        return attempt.result;
    }

    /**
     * Deliver one queued job, as the worker runs it.
     *
     * One attempt, and it throws on failure. The retries belong to the queue
     * now: keeping both would multiply — three in-process attempts inside each
     * of three job attempts is nine deliveries and about two minutes of holding
     * a worker slot — and only the queue's retries survive a restart, which is
     * the whole reason for moving. They span a day, on a schedule of the
     * delivery's own ({@link QUEUED_RETRY_DELAYS_MS}); the attempt that gives
     * up reports it to `onDelivery` as `givenUp` and in the job's error.
     *
     * Pass the job context as the second argument —
     * `ctx => dispatcher.deliverQueuedJob(ctx.payload, ctx)` — so each attempt
     * sends its real `X-Webhook-Attempt` and the next is scheduled by it, and a row queued without a delivery
     * id still sends the same `X-Webhook-Delivery` on every retry (the job's
     * id). Without it, every attempt says it is the first.
     *
     * `reload` is asked to read the webhooks again when this one is not among
     * them: the process that queued the delivery may know a webhook this one
     * has not heard of yet.
     *
     * A webhook this dispatcher still does not know may be another's — the
     * application's own and the one behind Studio's webhooks share the task —
     * so the queue asks the handler this one was registered over. When nobody
     * knows it the job is retried for a few minutes, then left `failed`: it is
     * never recorded as sent.
     */
    async deliverQueuedJob(
        job: QueuedWebhookDelivery,
        context?: { id?: string; attempt?: number; maxAttempts?: number },
        reload?: () => Promise<void>
    ): Promise<void> {
        const find = () => this.webhooks.find(w => w.id === job.webhookId);
        let webhook = find();
        if (!webhook && reload) {
            await reload();
            webhook = find();
        }
        if (!webhook) {
            // The operator's most recent instruction is that this endpoint
            // should not be called, so there is nothing to wait for.
            if (this.disabled.has(job.webhookId)) {
                throw new PermanentJobError(`Webhook "${job.webhookId}" is disabled, so this delivery was not sent`);
            }
            const message = `No webhook "${job.webhookId}" is registered in this process, so this delivery was not sent`;
            const attempt = context?.attempt;
            const mayComeYet = attempt !== undefined &&
                (attempt < UNKNOWN_WEBHOOK_ATTEMPTS || Date.now() - this.createdAt < NEW_DISPATCHER_MS);
            throw new JobNotMineError(mayComeYet
                ? new RetryJobError(message, queuedRetryDelay(attempt))
                : new PermanentJobError(message));
        }

        const attempt = context?.attempt;
        const spent = attempt !== undefined && context?.maxAttempts !== undefined && attempt >= context.maxAttempts;
        const hangs = this.hanging.get(webhook.id);
        if (hangs && hangs.timeouts >= HANGING_RECEIVER_TIMEOUTS) {
            // Never the last attempt: a delivery is not given up untried.
            if (Date.now() < hangs.until && attempt !== undefined && !spent) {
                throw new RetryJobError(
                    `Webhook "${webhook.id}" did not finish an answer within ${this.timeoutMs} ms just now, so this attempt was not made`,
                    queuedRetryDelay(attempt)
                );
            }
            // This attempt finds out; the others wait for what it finds.
            hangs.until = Date.now() + this.timeoutMs + HANGING_RECEIVER_PAUSE_MS;
        }

        const deliveryId = job.deliveryId ?? context?.id ?? randomUUID();
        const { result, terminal, timedOut } = await this.deliver(
            webhook, job.event, job.payload, attempt ?? 1, deliveryId
        );
        if (timedOut) {
            this.hanging.set(webhook.id, {
                timeouts: (this.hanging.get(webhook.id)?.timeouts ?? 0) + 1,
                until: Date.now() + HANGING_RECEIVER_PAUSE_MS
            });
        } else {
            this.hanging.delete(webhook.id);
        }
        if (!result.success && (terminal || spent)) result.givenUp = true;
        try {
            this.options.onDelivery?.(result);
        } catch (error) {
            // Not the delivery's failure: thrown on, one that arrived would be sent again.
            logger.error("[webhooks] onDelivery threw while reporting a delivery", { error });
        }

        if (result.success) return;

        if (terminal) {
            // A refused destination or a redirect fails identically every time.
            // Retrying it costs three more worker slots to reach the same
            // answer, so it is dead-lettered on the spot — with the reason,
            // which is the part somebody will need. Thrown, not returned: a
            // normal return is how a job succeeds.
            throw new PermanentJobError(
                `Webhook "${webhook.id}" failed permanently: ${result.responseBody.slice(0, 200)}`
            );
        }

        const outcome = (result.statusCode === 0 ? "could not be reached" : `responded ${result.statusCode}`) +
            `: ${result.responseBody.slice(0, 200)}`;
        if (spent) {
            throw new Error(`Webhook "${webhook.id}": delivery ${deliveryId} given up after ${attempt} attempts; the last one ${outcome}`);
        }
        const message = `Webhook "${webhook.id}" ${outcome}`;
        // Without the attempt there is no place in the schedule; the queue's own backoff applies.
        throw attempt === undefined ? new Error(message) : new RetryJobError(message, queuedRetryDelay(attempt));
    }

    /**
     * Wait for every queued delivery to finish. For graceful shutdown, and for
     * tests that need to observe what {@link enqueueEntityChange} sent.
     *
     * `timeoutMs` bounds the wait: a receiver that is down costs each of its
     * queued deliveries up to ~36 seconds of retries, which a shutdown cannot
     * always afford. Resolves `true` when everything finished, `false` when
     * the budget ran out first — those deliveries carry on in the background
     * for as long as the process does. Without it, waits however long the
     * deliveries take.
     *
     * In-process deliveries only — with a `jobQueue` configured there is
     * nothing here to wait for, because the deliveries are rows.
     */
    async flush(timeoutMs?: number): Promise<boolean> {
        const deadline = timeoutMs === undefined ? undefined : Date.now() + timeoutMs;
        // A loop, not one wait: a delivery can queue another (a fallback from
        // the job queue, an `onDelivery` that enqueues) while this waits.
        while (this.lanes.size > 0) {
            const lanes = Promise.all([...this.lanes.values()].map(lane => lane.running));
            if (deadline === undefined) {
                await lanes;
                continue;
            }
            const remaining = deadline - Date.now();
            if (remaining <= 0) return false;
            let timer: ReturnType<typeof setTimeout> | undefined;
            const expired = new Promise<true>(resolve => {
                timer = setTimeout(() => resolve(true), remaining);
            });
            const ranOut = await Promise.race([lanes.then(() => false), expired]);
            clearTimeout(timer);
            if (ranOut) return false;
        }
        return true;
    }

    private async drainLane(id: string, lane: DeliveryLane): Promise<void> {
        try {
            while (lane.queue.length > 0) {
                const job = lane.queue.shift() as QueuedDelivery;
                if (lane.refused > 0) {
                    logger.warn(
                        `[webhooks] Webhook "${id}" is taking deliveries again; ${lane.refused} were refused ` +
                        "while its queue was full."
                    );
                    lane.refused = 0;
                }
                try {
                    const result = await this.deliverWithRetry(job.webhook, job.event, job.payload, job.deliveryId);
                    this.options.onDelivery?.(result);
                } catch {
                    // `deliverWithRetry` converts everything to a result, but a
                    // throw from `onDelivery` must not take the lane down with it.
                }
            }
        } finally {
            // Same tick as the empty check above, so nothing can be appended
            // to a lane that is about to be dropped.
            if (this.lanes.get(id) === lane) this.lanes.delete(id);
        }
    }

    /** The payload each matching webhook gets for this change. */
    private buildDeliveries(
        table: string,
        event: "INSERT" | "UPDATE" | "DELETE",
        entity: Record<string, unknown> | null,
        previousEntity: Record<string, unknown> | null | undefined,
        own: boolean,
        schema: string
    ): QueuedDelivery[] {
        const matchingWebhooks = this.webhooks.filter(
            w => watches(w, table, own) && (w.events.includes(event) || w.events.includes("*"))
        );

        return matchingWebhooks.map(webhook => ({
            webhook,
            deliveryId: randomUUID(),
            event,
            payload: {
                type: event,
                table,
                record: entity,
                old_record: event === "UPDATE" ? previousEntity : undefined,
                schema,
                timestamp: new Date().toISOString()
            }
        }));
    }

    private async deliverWithRetry(
        webhook: WebhookConfig,
        event: string,
        payload: Record<string, unknown>,
        deliveryId: string
    ): Promise<WebhookDeliveryResult> {
        for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
            const { result, terminal } = await this.deliver(webhook, event, payload, attempt, deliveryId);
            if (result.success) return result;
            if (terminal || attempt === this.maxRetries) return { ...result, givenUp: true };

            // `maxRetries` and `retryDelays.length` have to agree, and
            // nothing makes them. Raising the first without extending the
            // second indexes past the end, and `setTimeout(r, undefined)`
            // is not a pause — it is an immediate retry, against an
            // endpoint that has just failed.
            const backoff = this.retryDelays[attempt - 1] ?? this.retryDelays[this.retryDelays.length - 1];
            await new Promise(r => setTimeout(r, backoff));
        }

        // Should never reach here, but satisfies TypeScript
        return {
            webhookId: webhook.id,
            event,
            payload,
            statusCode: 0,
            responseBody: "Max retries exceeded",
            success: false,
            attemptNumber: this.maxRetries,
            givenUp: true
        };
    }

    private async deliver(
        webhook: WebhookConfig,
        event: string,
        payload: Record<string, unknown>,
        attemptNumber: number,
        deliveryId: string
    ): Promise<DeliveryAttempt> {
        const body = JSON.stringify(payload);

        const headers: Record<string, string> = {
            "Content-Type": "application/json",
            "X-Webhook-Id": webhook.id,
            "X-Webhook-Event": event,
            // One id per delivery, the same on every attempt at it: the
            // receiver's only handle for deduplicating retries.
            "X-Webhook-Delivery": deliveryId,
            "X-Webhook-Attempt": String(attemptNumber),
            ...(webhook.headers || {})
        };

        // HMAC signature
        if (webhook.secret) {
            const signature = createHmac("sha256", webhook.secret).update(body).digest("hex");
            headers["X-Webhook-Signature"] = `sha256=${signature}`;
        }

        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), timerDelay(this.timeoutMs));
        try {
            // The destination is a string from a config, and configs are loaded
            // from environment *and* from databases. The guard judges it rather
            // than trusting every caller to: unchecked, this would happily POST
            // to 169.254.169.254 and hand the response back through
            // `responseBody`. On Node it judges the address the connection is
            // made to. Redirects are never followed: that would send this POST
            // — signature, custom headers and all — to an address the guard
            // never saw. A webhook receiver has no reason to redirect.
            const response = await this.post(webhook.url, { headers, body, signal: controller.signal });

            if (response.status >= 300 && response.status < 400) {
                const location = response.header("location");
                // Unread, the body would hold its pooled connection.
                await response.body?.cancel().catch(() => undefined);
                return {
                    terminal: true,
                    result: {
                        webhookId: webhook.id,
                        event,
                        payload,
                        statusCode: response.status,
                        responseBody:
                            `Webhook receivers must not redirect: HTTP ${response.status}` +
                            (location ? ` to ${location}` : "") +
                            ". The redirect target is not re-validated, so it is not followed.",
                        success: false,
                        attemptNumber
                    }
                };
            }

            // Read the body under the *same* deadline as the request. Clearing
            // the timer before this read is what let a receiver that trickles
            // one byte a minute hang a delivery forever.
            const responseBody = await this.readCappedBody(response);
            const success = response.status >= 200 && response.status < 300;

            return {
                terminal: false,
                // An answer that begins and never ends holds the worker as long as none at all.
                timedOut: controller.signal.aborted,
                result: {
                    webhookId: webhook.id,
                    event,
                    payload,
                    statusCode: response.status,
                    responseBody: responseBody.slice(0, 1000), // Truncate
                    success,
                    attemptNumber
                }
            };
        } catch (error: unknown) {
            const message = error instanceof Error ? error.message : String(error);
            return {
                // A refused destination is a decision, not an outage: the next
                // two attempts would refuse it identically.
                terminal: error instanceof BlockedUrlError,
                timedOut: controller.signal.aborted,
                result: {
                    webhookId: webhook.id,
                    event,
                    payload,
                    statusCode: 0,
                    responseBody: message.slice(0, 1000),
                    success: false,
                    attemptNumber
                }
            };
        } finally {
            // `finally`, so an attempt that rejects fast (ECONNREFUSED, DNS)
            // does not leave a 10s timer armed on the event loop.
            clearTimeout(timeout);
        }
    }

    /**
     * Read at most {@link MAX_RESPONSE_BYTES} of the response and cancel the
     * rest, so a receiver cannot buffer a 10 GB body into the pod before the
     * caller truncates it to 1000 characters.
     */
    private async readCappedBody(response: OutboundResponse): Promise<string> {
        const stream = response.body;
        if (!stream) {
            // A non-streaming Response — a test double, or a polyfilled fetch.
            // The abort signal is still armed, so a stalled body still fails;
            // only the size cap is unavailable here.
            return await response.text().catch(() => "");
        }

        const reader = stream.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                if (!value) continue;
                chunks.push(value);
                total += value.byteLength;
                if (total >= MAX_RESPONSE_BYTES) break;
            }
        } catch {
            // A body that fails or aborts part-way still describes the status.
            return new TextDecoder().decode(concat(chunks, total));
        } finally {
            await reader.cancel().catch(() => undefined);
        }

        return new TextDecoder().decode(concat(chunks, total));
    }
}

function concat(chunks: Uint8Array[], total: number): Uint8Array {
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        const room = out.length - offset;
        if (room <= 0) break;
        out.set(chunk.length > room ? chunk.subarray(0, room) : chunk, offset);
        offset += chunk.length;
    }
    return out;
}
