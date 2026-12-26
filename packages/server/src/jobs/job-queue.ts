import { describeThrown } from "../utils/describe-thrown";
import { randomUUID } from "crypto";
import { logger } from "../utils/logger.js";
import { timerDelay } from "../utils/timer-delay.js";
import { currentAmbientTransaction } from "../db/ambient-transaction.js";
import { RECLAIMED_ERROR, type JobClaim, type JobStore } from "./job-store.js";
import type { EnqueueOptions, JobContext, JobHandler, JobQueueClient, JobQueueOptions, JobRecord } from "./types.js";

/**
 * The worker: claim, run, record, repeat.
 *
 * Everything difficult about running jobs concurrently is in `job-store.ts`,
 * where one `UPDATE … FOR UPDATE SKIP LOCKED` does the arbitration. What is
 * left here is a loop and the decisions around a handler that throws.
 */

const DEFAULT_CONCURRENCY = 5;
const DEFAULT_POLL_INTERVAL_MS = 2_000;
const DEFAULT_VISIBILITY_TIMEOUT_MS = 5 * 60_000;
const DEFAULT_MAX_ATTEMPTS = 3;

/**
 * How long one attempt may run when `jobs.timeoutMs` is left out. Without a
 * bound, a handler awaiting a socket that never answers held its worker slot
 * and its claim for the life of the process, with `/health` green. Fifteen
 * minutes is far past any job that is merely slow, and a job meant to run
 * longer says so with its own `timeoutMs` — or `0`, for no limit.
 */
export const DEFAULT_JOB_TIMEOUT_MS = 15 * 60_000;

/**
 * The longest an idle worker goes without looking for work.
 *
 * An idle worker used to claim every 2 seconds, forever: about 45,000 round
 * trips a day per pod, each with a pool checkout, and a database that could
 * never suspend. Now it is woken instead — by `NOTIFY` when another process
 * enqueues, by its own enqueues, retries and delayed jobs — and this is the
 * safety poll behind that. Where the database cannot notify it, it backs off
 * from `pollIntervalMs` to this, doubling after each look that found nothing.
 */
const IDLE_POLL_MAX_MS = 30_000;

/** 1s, 5s, 25s, 125s … capped at an hour. */
export function defaultBackoff(attempt: number): number {
    return Math.min(1_000 * Math.pow(5, Math.max(0, attempt - 1)), 60 * 60_000);
}

/**
 * How often the reaper runs, relative to the visibility timeout.
 *
 * A quarter of it, so a stranded job waits at most 1.25× the timeout rather
 * than 2× — and so the sweep is not itself a per-poll query against a table
 * whose interesting rows are, almost always, none.
 */
const REAP_INTERVAL_FACTOR = 0.25;

/**
 * How long after a job's `run_at` a timed wake claims. A timer can fire a few
 * milliseconds early by the wall clock — libuv measures from its cached loop
 * time — and the claim compares `run_at <= now()` in the database. A claim that
 * lands before the row is due finds nothing, and with a `LISTEN` the worker
 * then sleeps until its safety poll: a job delayed by 1.5 s started a minute
 * late. Waking a little after the due time costs that much latency and nothing
 * else.
 */
export const DUE_GRACE_MS = 50;

/**
 * How often a worker deletes finished jobs past retention. Hourly keeps the
 * table near its retention size on a pod that is never redeployed; each sweep
 * reads only the finished rows, through `idx_jobs_finished`.
 */
const RETENTION_SWEEP_INTERVAL_MS = 60 * 60_000;

/**
 * The waits between tries at writing down what a job did, about a minute in
 * all: a database that restarts is back within it. After that the reaper has it.
 */
const RECORD_RETRY_DELAYS_MS = [250, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 30_000];

/**
 * How many due times ahead a worker remembers, the earliest ones. A job due
 * after more than this many others starts at the first look past its time
 * instead, at most {@link IDLE_POLL_MAX_MS} late.
 */
const MAX_REMEMBERED_DUE_TIMES = 10_000;

/**
 * Thrown by a handler for a failure no retry can change — a destination that
 * is refused, a receiver that redirects. The job is dead-lettered on this
 * attempt, with the message as its `last_error`, instead of spending its
 * remaining attempts proving the same thing. Returning normally is not the
 * alternative: that records the job as succeeded.
 */
export class PermanentJobError extends Error {
    constructor(message: string, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "PermanentJobError";
    }
}

/**
 * Thrown by a handler of ours whose retries follow a schedule of its own: the
 * next attempt starts in `retryInMs` instead of after the queue's backoff.
 */
export class RetryJobError extends Error {
    constructor(message: string, readonly retryInMs: number, options?: { cause?: unknown }) {
        super(message, options);
        this.name = "RetryJobError";
    }
}

/**
 * Thrown by a handler of ours for a job another handler of the same task may
 * know — a delivery of a webhook that a second dispatcher registered. The
 * handler it was registered over is asked next; when there is none left,
 * `otherwise` is how the attempt failed.
 */
export class JobNotMineError extends Error {
    constructor(readonly otherwise: Error) {
        super(otherwise.message);
        this.name = "JobNotMineError";
    }
}

/**
 * Tasks an application is meant to register again: its own webhook dispatcher
 * beside the one behind Studio's webhooks. Each hands on what is not its own
 * ({@link JobNotMineError}), so no handler loses. Spelled out because
 * `webhook-service`, which names them, imports this module.
 */
const SHARED_TASKS: ReadonlySet<string> = new Set(["corabase.webhook.deliver", "rebase.webhook.deliver"]);

export interface JobQueue extends JobQueueClient {
    start(): void;
    /**
     * Stop claiming, and wait for the jobs in flight — for at most `timeoutMs`
     * when given. A job still running when the budget runs out keeps its claim
     * and is recovered by the visibility timeout; waiting on it without a bound
     * would let one handler that never settles hold the whole shutdown.
     */
    stop(timeoutMs?: number): Promise<void>;
    /**
     * Claim what fits in the free slots, run it, and resolve with how many jobs
     * ran. For tests and for `/jobs/drain`; not meant to run beside `start()`.
     */
    runOnce(): Promise<number>;
    /** Registered after construction — how `tasks` from config and internal producers meet. */
    register<P = unknown>(task: string, handler: JobHandler<P>): void;
    isRunning(): boolean;
}

export function createJobQueue(store: JobStore, options: JobQueueOptions = {}): JobQueue {
    const concurrency = options.concurrency ?? DEFAULT_CONCURRENCY;
    const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    const visibilityTimeoutMs = options.visibilityTimeoutMs ?? DEFAULT_VISIBILITY_TIMEOUT_MS;
    const defaultMaxAttempts = options.maxAttempts ?? DEFAULT_MAX_ATTEMPTS;
    const backoff = options.backoff ?? defaultBackoff;
    const configuredTimeoutMs = options.timeoutMs;
    if (configuredTimeoutMs !== undefined && !(Number.isFinite(configuredTimeoutMs) && configuredTimeoutMs >= 0)) {
        // NaN is what a mistyped env var parses to; it would fail every
        // attempt at once.
        throw new Error(`jobs.timeoutMs must be a number of milliseconds, or 0 for no limit (got ${String(configuredTimeoutMs)}).`);
    }
    /** `undefined` means no limit: only an explicit `0` asks for that. */
    const timeoutMs = configuredTimeoutMs === undefined
        ? DEFAULT_JOB_TIMEOUT_MS
        : configuredTimeoutMs === 0 ? undefined : configuredTimeoutMs;

    // A task's payload is whatever was enqueued under its name, so the map erases
    // each handler's `P`: the one place a stored handler is widened to `unknown`.
    // Newest first: it runs the task, and those it was registered over get only
    // the jobs it hands on with a `JobNotMineError`.
    const handlers = new Map<string, readonly JobHandler<unknown>[]>();
    for (const [task, handler] of Object.entries(options.tasks ?? {})) {
        handlers.set(task, [handler as JobHandler<unknown>]);
    }

    /** Run a job with the first of its task's handlers that knows it. */
    async function handle(taskHandlers: readonly JobHandler<unknown>[], context: JobContext): Promise<void> {
        let unknown: JobNotMineError | undefined;
        for (const handler of taskHandlers) {
            try {
                await handler(context);
                return;
            } catch (error) {
                if (!(error instanceof JobNotMineError)) throw error;
                unknown = error;
            }
        }
        throw unknown?.otherwise ?? new Error(`No handler registered for task "${context.task}"`);
    }

    // Identifies this process in `locked_by`: "which pod had it when it
    // stopped" is the first question anyone asks of a stuck job, and with the
    // attempt it is the claim an outcome is written under (see `JobClaim`).
    const workerId = `${process.pid}-${randomUUID().slice(0, 8)}`;

    let timer: NodeJS.Timeout | null = null;
    /** When {@link timer} fires (epoch ms), so a later wake never postpones an earlier one. */
    let timerDue = Infinity;
    /**
     * The wait after a look that found nothing. Doubles to {@link idleCeilingMs}
     * while the worker polls on its own; back to `pollIntervalMs` whenever
     * there is work or a wake. Fixed at the ceiling while notifications wake it.
     */
    const idleCeilingMs = Math.max(IDLE_POLL_MAX_MS, pollIntervalMs);
    let idleIntervalMs = pollIntervalMs;
    /** Notifications from the database wake this worker — see `JobStore.subscribe`. */
    let listening = false;
    let unsubscribe: (() => Promise<void>) | null = null;
    /**
     * When the delayed jobs and retries this worker heard of come due (epoch
     * ms, ascending, no duplicates). There is one timer and it holds the
     * soonest look, so the ones behind it are kept here for the looks after.
     */
    const dueTimes: number[] = [];
    /**
     * Before this look (epoch ms), the store has nothing new to say about when
     * its next job is due — see {@link askNextDue}.
     */
    let askAgainAt = -Infinity;
    /** A wake arrived while a claim was in flight: claim again once it is done. */
    let rerun = false;
    let reapTimer: NodeJS.Timeout | null = null;
    let sweepTimer: NodeJS.Timeout | null = null;
    let sweeping = false;
    let running = false;
    /**
     * Every job this worker is running, tracked one by one rather than per
     * claimed batch: a batch would let its slowest job decide when the next
     * claim happens, so one handler that never settled would idle every other
     * slot — and hold `stop()` with it.
     */
    const active = new Set<Promise<void>>();
    /** The claim in progress, so `stop()` also waits for jobs it is about to hand out. */
    let claiming: Promise<unknown> | null = null;
    /** The last claim filled every free slot, so more work is probably waiting. */
    let backlog = false;
    /** How many of {@link active} each task has. */
    const activeOf = new Map<string, number>();
    /** A task was left out of the last claim because it has all the slots it may have. */
    let heldBack = false;
    let reaping = false;
    let draining: Promise<void> | null = null;

    /**
     * Renew `claim` while its handler runs, at a third of the visibility
     * timeout, so the reaper only ever takes a job from a worker that stopped
     * renewing — a dead one — and never from one that is merely slow. Returns
     * the stop.
     */
    function keepClaim(job: JobRecord, claim: JobClaim): () => void {
        if (!store.heartbeat) return () => undefined;
        const renew = store.heartbeat.bind(store);
        const interval = setInterval(() => {
            renew(job.id, claim).then((held) => {
                if (held) return;
                clearInterval(interval);
                logger.warn(
                    `[jobs] "${job.task}" lost its claim on attempt ${claim.attempt} while running; ` +
                    "its outcome will not be recorded", { jobId: job.id }
                );
            }).catch((error: unknown) => {
                logger.warn(`[jobs] Could not renew the claim on "${job.task}"`, { jobId: job.id, error });
            });
        }, timerDelay(Math.max(1, Math.floor(visibilityTimeoutMs / 3))));
        interval.unref?.();
        return () => clearInterval(interval);
    }

    /**
     * Write down what a job did, trying again while the database is away: the
     * handler has run, and running it again is the one thing this must not
     * cause. Rejects once it gives up; the claim then expires like a dead
     * worker's.
     */
    async function record(job: JobRecord, write: () => Promise<void>): Promise<void> {
        for (let tries = 0; ; tries++) {
            try {
                await write();
                return;
            } catch (error) {
                const delay = RECORD_RETRY_DELAYS_MS[tries];
                if (delay === undefined) throw error;
                if (tries === 0) {
                    logger.warn(`[jobs] Could not record the outcome of "${job.task}"; trying again`, { jobId: job.id, error });
                }
                await new Promise<void>(resolve => { setTimeout(resolve, delay); });
            }
        }
    }

    async function runJob(job: JobRecord): Promise<void> {
        const taskHandlers = handlers.get(job.task);
        const claim: JobClaim = { workerId, attempt: job.attempts };

        if (!taskHandlers) {
            // Only reachable through a store that ignores the `tasks` filter on
            // `claim` — the one that ships never hands this worker a task it
            // has no handler for. Give the row back for a peer that has one.
            // The attempt the claim spent is not undone, so a task nobody in
            // the fleet implements dead-letters with an error naming it rather
            // than cycling through such a store forever.
            logger.warn(`[jobs] No handler registered for task "${job.task}" — returning the job to the queue`);
            const retryAt = job.attempts < job.maxAttempts ? new Date(Date.now() + backoff(job.attempts)) : null;
            await record(job, () => store.fail(job.id, `No handler registered for task "${job.task}"`, retryAt, claim));
            if (retryAt) wake(retryAt.getTime());
            return;
        }

        // Held until the outcome is written, not only until the handler ends.
        const releaseClaim = keepClaim(job, claim);
        let failure: { error: unknown } | undefined;
        try {
            failure = await attempt(job, taskHandlers);
            if (failure) await recordFailure(job, claim, failure.error);
            else await record(job, () => store.complete(job.id, claim));
        } catch (error) {
            logger.error(
                `[jobs] "${job.task}" ${failure ? "failed" : "succeeded"} on attempt ${job.attempts}, and that could not be recorded. ` +
                "It keeps its claim, and is run again if it has attempts left once the visibility timeout reclaims it.",
                { jobId: job.id, error }
            );
        } finally {
            releaseClaim();
        }
    }

    /** Run a job's handler under its deadline. Resolves with how it failed, or nothing. */
    async function attempt(job: JobRecord, taskHandlers: readonly JobHandler<unknown>[]): Promise<{ error: unknown } | undefined> {
        const controller = new AbortController();
        let deadline: NodeJS.Timeout | undefined;
        try {
            const run = Promise.resolve().then(() => handle(taskHandlers, {
                id: job.id,
                task: job.task,
                payload: job.payload,
                attempt: job.attempts,
                maxAttempts: job.maxAttempts,
                signal: controller.signal
            }));
            if (timeoutMs === undefined) {
                await run;
                return undefined;
            }
            // A handler that ignores the signal outlives its attempt; what it
            // does after is not this attempt's outcome.
            run.catch(() => undefined);
            await Promise.race([run, new Promise<never>((_, reject) => {
                deadline = setTimeout(() => {
                    const error = new Error(`"${job.task}" timed out after ${timeoutMs}ms (jobs.timeoutMs)`);
                    controller.abort(error);
                    reject(error);
                }, timerDelay(timeoutMs));
                // A deadline is not work: it must not hold a process open that
                // is otherwise done.
                deadline.unref?.();
            })]);
            return undefined;
        } catch (error) {
            return { error };
        } finally {
            clearTimeout(deadline);
        }
    }

    /** Send a failed job back for another attempt, or leave it `failed`. */
    async function recordFailure(job: JobRecord, claim: JobClaim, error: unknown): Promise<void> {
        const message = error instanceof Error ? (error.stack ?? error.message) : describeThrown(error);
        const permanent = error instanceof PermanentJobError;
        const willRetry = !permanent && job.attempts < job.maxAttempts;

        // Truncated, because `last_error` holds a stack and a queue that
        // accumulates megabytes of them is its own outage.
        const retryInMs = error instanceof RetryJobError ? error.retryInMs : backoff(job.attempts);
        const retryAt = willRetry ? new Date(Date.now() + retryInMs) : null;
        await record(job, () => store.fail(job.id, message.slice(0, 4_000), retryAt, claim));
        // This worker knows when the retry is due; nobody will notify it.
        if (retryAt) wake(retryAt.getTime());

        if (willRetry) {
            logger.warn(`[jobs] "${job.task}" failed on attempt ${job.attempts}/${job.maxAttempts}; retrying`, { jobId: job.id });
        } else if (permanent) {
            logger.error(`[jobs] "${job.task}" failed permanently on attempt ${job.attempts}; not retrying`, { jobId: job.id, error: message });
        } else {
            // The last attempt is an error, not a warning: nothing else will
            // touch this job, and if nobody looks at the table it is simply
            // lost work.
            logger.error(`[jobs] "${job.task}" failed permanently after ${job.attempts} attempts`, { jobId: job.id, error: message });
        }
    }

    /**
     * Return jobs stranded by a dead worker. On its own timer, not inside the
     * poll: a poll can be skipped for as long as every slot is busy, and that
     * is exactly when a stranded job most needs a peer to take it back.
     */
    async function reap(): Promise<void> {
        if (reaping) return;
        reaping = true;
        try {
            // Revived jobs are runnable now, and nothing notified anyone.
            if (await store.reapExpired(visibilityTimeoutMs) > 0) wake();
        } catch (error) {
            logger.error("[jobs] Failed to reclaim expired jobs", { error });
        } finally {
            reaping = false;
        }
    }

    /**
     * Delete finished jobs past retention. On the worker, on its own timer:
     * the sweep used to run only in the boot path, awaited before the server
     * served, so a pod that lived for weeks never pruned and the next boot
     * paid for all of it at once.
     */
    async function sweep(): Promise<void> {
        if (sweeping || !store.sweepExpired) return;
        sweeping = true;
        try {
            const deleted = await store.sweepExpired();
            if (deleted > 0) logger.info(`[jobs] Removed ${deleted} finished job(s) past retention`);
        } catch (error) {
            logger.warn("[jobs] The retention sweep failed; it runs again within the hour", { error });
        } finally {
            sweeping = false;
        }
    }

    /** Claim as many jobs as there are free slots and start each one on its own. */
    async function claimAndStart(): Promise<Promise<void>[]> {
        const free = concurrency - active.size;
        if (free <= 0) {
            // What this look came for waits: the next slot to free claims it.
            backlog = true;
            return [];
        }

        // Only the tasks this worker can run. During a rolling deploy an
        // instance on older code shares the table with jobs whose task only
        // the newer code implements, and a claim spends an attempt: claiming
        // them here would dead-letter them before an updated peer got to them.
        // A handler registered after `start()` joins the next claim.
        if (handlers.size === 0) return [];
        const jobs: JobRecord[] = [];
        const taking = new Map(activeOf);
        for (;;) {
            // One slot is always left to the other tasks: jobs that hang, or
            // that keep coming, would otherwise hold up all the rest.
            const most = handlers.size > 1 ? Math.max(1, concurrency - 1) : concurrency;
            const room = [...handlers.keys()].map(task => ({ task, slots: most - (taking.get(task) ?? 0) }));
            const open = room.filter(({ slots }) => slots > 0);
            heldBack = open.length < room.length;
            // No more than every open task may take, so whatever mix comes back
            // is within bounds; a claim that comes back full is followed by another.
            const limit = Math.min(free - jobs.length, ...open.map(({ slots }) => slots));
            if (open.length === 0) {
                backlog = false;
                break;
            }
            let claimed: JobRecord[];
            try {
                claimed = await store.claim(limit, workerId, open.map(({ task }) => task));
            } catch (error) {
                // The jobs already taken are this worker's: nobody else runs
                // them, and each has spent an attempt.
                if (jobs.length === 0) throw error;
                logger.error("[jobs] Poll failed", { error });
                backlog = false;
                break;
            }
            jobs.push(...claimed);
            for (const { task } of claimed) taking.set(task, (taking.get(task) ?? 0) + 1);
            backlog = claimed.length >= limit;
            if (!backlog || jobs.length >= free) break;
        }
        // Found work: look again soon if it runs out. Found none: wait longer.
        if (jobs.length > 0) idleIntervalMs = pollIntervalMs;

        return jobs.map((job) => {
            activeOf.set(job.task, (activeOf.get(job.task) ?? 0) + 1);
            const run: Promise<void> = runJob(job)
                .catch((error) => {
                    // A job without a handler here could not be given back. It
                    // keeps its claim, so the visibility timeout recovers it.
                    logger.error(`[jobs] Could not record the outcome of "${job.task}"`, { jobId: job.id, error });
                })
                .finally(() => {
                    active.delete(run);
                    activeOf.set(job.task, (activeOf.get(job.task) ?? 1) - 1);
                    // A slot just came free and there is work waiting: take the
                    // next job now, not a poll interval from now. There may be
                    // more after a reclaimed job: the store hands those out singly.
                    if (backlog || heldBack || job.lastError === RECLAIMED_ERROR) schedule(0);
                });
            active.add(run);
            return run;
        });
    }

    /** Look for work in `delayMs` — unless a look is already due sooner. */
    function schedule(delayMs: number): void {
        if (!running) return;
        const due = Date.now() + delayMs;
        if (timer && timerDue <= due) return;
        if (timer) clearTimeout(timer);
        timerDue = due;
        timer = setTimeout(() => {
            timer = null;
            timerDue = Infinity;
            void tick();
        }, timerDelay(delayMs));
        // Never hold the process open. A queue with nothing to do should not be
        // the reason `cora dev` will not exit.
        timer.unref?.();
    }

    /** Keep a look that is due later, in case an earlier one takes the timer. */
    function rememberDue(due: number): void {
        let low = 0;
        let high = dueTimes.length;
        while (low < high) {
            const middle = (low + high) >> 1;
            if (dueTimes[middle] < due) low = middle + 1;
            else high = middle;
        }
        if (dueTimes[low] === due) return;
        dueTimes.splice(low, 0, due);
        if (dueTimes.length > MAX_REMEMBERED_DUE_TIMES) dueTimes.pop();
    }

    /** Look again in `idleMs`, or when the next job this worker knows of is due. */
    function scheduleIdle(idleMs: number): void {
        const next = dueTimes[0];
        schedule(next === undefined ? idleMs : Math.min(idleMs, Math.max(0, next - Date.now())));
    }

    /**
     * Work may be runnable at `runAtMs` (now, when absent): a job was enqueued
     * — here, or in another process that notified — or a retry or a reclaimed
     * job came due. Resets the back-off.
     */
    function wake(runAtMs?: number): void {
        if (!running) return;
        idleIntervalMs = pollIntervalMs;
        const now = Date.now();
        const delay = runAtMs === undefined || runAtMs <= now ? 0 : runAtMs + DUE_GRACE_MS - now;
        if (delay > 0) rememberDue(now + delay);
        if (delay === 0 && active.size >= concurrency) {
            // Every slot is busy: the next one to free claims at once.
            backlog = true;
            return;
        }
        schedule(delay);
    }

    /**
     * Ask the store when its next job is due, and remember it. The worker
     * hears of a delayed job when it is stored, so one stored before it
     * started, or a retry of a worker that is gone, is known to nobody.
     *
     * Asked where the worker would go idle, and not after every look: once the
     * job it last heard of is due, and otherwise not again for half the
     * longest idle wait. A steady flow of jobs asks no more than an idle worker.
     */
    async function askNextDue(lookedAt: number): Promise<void> {
        if (!store.nextRunIn || !running || rerun || lookedAt < askAgainAt) return;
        if (backlog && active.size < concurrency) return;
        askAgainAt = Date.now() + idleCeilingMs / 2;
        try {
            // Since the look, so a job that came due between the two is not missed.
            const inMs = await store.nextRunIn(Date.now() - lookedAt, [...handlers.keys()]);
            if (inMs === null) return;
            const due = Date.now() + Math.max(0, inMs) + DUE_GRACE_MS;
            rememberDue(due);
            askAgainAt = Math.min(askAgainAt, due);
        } catch (error) {
            logger.warn("[jobs] Could not read when the next job is due; a later look asks again", { error });
        }
    }

    async function tick(): Promise<void> {
        if (!running) return;
        // A claim already in progress looks again when it finishes — the wake
        // may be for a row its snapshot did not see.
        if (claiming) {
            rerun = true;
            return;
        }
        // This look finds every job due by now.
        const now = Date.now();
        const ahead = dueTimes.findIndex(due => due > now);
        dueTimes.splice(0, ahead === -1 ? dueTimes.length : ahead);
        const work = claimAndStart().then(() => askNextDue(now), (error: unknown) => {
            logger.error("[jobs] Poll failed", { error });
            backlog = false;
        });
        claiming = work;
        await work;
        claiming = null;

        // A full claim with a slot still free — a job already finished — means
        // go straight back, and so does a wake that came in mid-claim.
        // Otherwise sleep; a job finishing during a backlog wakes the loop
        // early, and so does anything that calls `wake`.
        if ((backlog && active.size < concurrency) || rerun) {
            rerun = false;
            schedule(0);
            return;
        }
        if (listening) {
            scheduleIdle(idleCeilingMs);
            return;
        }
        scheduleIdle(idleIntervalMs);
        idleIntervalMs = Math.min(idleIntervalMs * 2, idleCeilingMs);
    }

    /** Be woken by the database when another process enqueues — where it can. */
    function listen(): void {
        if (!store.subscribe) return;
        store.subscribe(
            (runAtMs) => wake(runAtMs),
            // Notifications sent while the connection was down are gone.
            () => {
                askAgainAt = -Infinity;
                wake();
            }
        ).then((stop) => {
            if (!running) {
                void stop().catch(() => undefined);
                return;
            }
            unsubscribe = stop;
            listening = true;
            logger.info(`[jobs] Woken by the database on enqueue; looking every ${idleCeilingMs / 1000}s besides`);
        }).catch((error: unknown) => {
            logger.info(
                `[jobs] Not woken by the database (${error instanceof Error ? error.message : String(error)}); ` +
                `polling instead, from every ${pollIntervalMs}ms up to every ${idleCeilingMs / 1000}s while idle`
            );
        });
    }

    async function drain(): Promise<void> {
        await claiming;
        await Promise.allSettled([...active]);
    }

    return {
        start(): void {
            if (running) return;
            running = true;
            idleIntervalMs = pollIntervalMs;
            askAgainAt = -Infinity;
            logger.info(`[jobs] Worker started (concurrency ${concurrency}, poll ${pollIntervalMs}ms, up to ${idleCeilingMs}ms while idle)`);
            if (configuredTimeoutMs === undefined) {
                logger.info(
                    `[jobs] Each attempt is limited to ${DEFAULT_JOB_TIMEOUT_MS / 60_000} minutes, the default jobs.timeoutMs. ` +
                    "Set jobs.timeoutMs to change it, or 0 for no limit."
                );
            }
            void reap();
            reapTimer = setInterval(() => { void reap(); }, timerDelay(visibilityTimeoutMs * REAP_INTERVAL_FACTOR));
            reapTimer.unref?.();
            void sweep();
            sweepTimer = setInterval(() => { void sweep(); }, RETENTION_SWEEP_INTERVAL_MS);
            sweepTimer.unref?.();
            listen();
            schedule(0);
        },

        async stop(timeoutMs?: number): Promise<void> {
            running = false;
            if (timer) {
                clearTimeout(timer);
                timer = null;
                timerDue = Infinity;
            }
            dueTimes.length = 0;
            listening = false;
            const stopListening = unsubscribe;
            unsubscribe = null;
            if (stopListening) {
                await stopListening().catch((error: unknown) => {
                    logger.warn("[jobs] Could not close the notification connection", { error });
                });
            }
            if (reapTimer) {
                clearInterval(reapTimer);
                reapTimer = null;
            }
            if (sweepTimer) {
                clearInterval(sweepTimer);
                sweepTimer = null;
            }
            // Jobs in flight keep their claim until they finish or the
            // visibility timeout expires, so waiting here is what turns a
            // graceful shutdown into "no job runs twice".
            draining ??= drain().finally(() => { draining = null; });
            if (timeoutMs === undefined) {
                await draining;
                return;
            }
            let budget: NodeJS.Timeout | undefined;
            const finished = await Promise.race([
                draining.then(() => true),
                new Promise<false>((resolve) => {
                    budget = setTimeout(() => resolve(false), timeoutMs);
                    budget.unref?.();
                })
            ]);
            clearTimeout(budget);
            if (!finished) {
                logger.warn(
                    `[jobs] ${active.size} job(s) still running after ${timeoutMs}ms; stopping without them. ` +
                    "They keep their claim and are retried once the visibility timeout reclaims it."
                );
            }
        },

        async runOnce(): Promise<number> {
            const started = await claimAndStart();
            await Promise.allSettled(started);
            return started.length;
        },

        register<P = unknown>(task: string, handler: JobHandler<P>): void {
            if (handlers.has(task)) {
                if (SHARED_TASKS.has(task)) {
                    logger.info(`[jobs] Task "${task}" has a second handler, which gets each job first. Have it call WebhookDispatcher.deliverQueuedJob, which passes on the webhooks it does not know; one that keeps every job stops the webhooks made in Studio.`);
                } else {
                    logger.warn(`[jobs] Task "${task}" was already registered; the later handler wins`);
                }
            }
            handlers.set(task, [handler as JobHandler<unknown>, ...handlers.get(task) ?? []]);
            // The store was asked about the tasks known then.
            askAgainAt = -Infinity;
        },

        isRunning(): boolean {
            return running;
        },

        joinsWrite: () => store.joinsWrite?.() === true,

        async enqueue<P = unknown>(task: string, payload?: P, enqueueOptions: EnqueueOptions = {}): Promise<string | null> {
            const runAt = new Date(Date.now() + (enqueueOptions.delayMs ?? 0));
            // Read before the insert, which may await: inside a write the row
            // is invisible until that write commits, so that is when to look.
            const ambient = currentAmbientTransaction();
            const id = await store.insert({
                task,
                payload: payload ?? null,
                runAt,
                maxAttempts: enqueueOptions.maxAttempts ?? defaultMaxAttempts,
                idempotencyKey: enqueueOptions.idempotencyKey
            });
            // This process's own worker needs no notification to hear about it.
            if (id !== null && running) {
                if (ambient) ambient.afterCommit(() => wake(runAt.getTime()));
                else wake(runAt.getTime());
            }
            return id;
        }
    };
}
