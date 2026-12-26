import { Server } from "http";
import { Server as SecureServer } from "https";
import { Server as NetServer, type Socket } from "net";
import { RealtimeProvider } from "@corabase/types";
import { logger } from "../utils/logger";
import { drainBackgroundWork } from "../functions/wait-until";

interface ShutdownConfig {
    /**
     * The HTTP server to drain and close, when the backend was handed one.
     * Absent, the shutdown stops the backend's own work and leaves the server
     * to whoever created it.
     */
    server?: Server;
    /** Structural, for the same no-circular-imports reason as the backend below. */
    cronScheduler?: { stop(timeoutMs?: number): Promise<void> | void };
    /** Structural, for the same no-circular-imports reason as the backend below. */
    jobQueue?: { stop(timeoutMs?: number): Promise<void> };
    /** The webhook deliveries held in memory; with a job queue there are none. */
    webhooks?: { flush(timeoutMs?: number): Promise<boolean> };
    /** Structural, same reason. */
    rlsAudit?: { stop(): void };
    /** The expired-token sweep: its timer, and the tick it may have running. */
    authTokenSweep?: { stop(): Promise<void> | void };
    /** The history retention sweep: its timer, and the sweep it may have running. */
    historyRetentionSweep?: { stop(): Promise<void> | void };
    /** The stop `MetricsHistory.start()` returned: its interval writes to the pool. */
    stopMetricsSampler?: () => void;
    /**
     * The shared rate-limit store the backend created itself
     * (`CORABASE_RATE_LIMIT_STORE=sql`): its sweep timer deletes from the pool.
     * Not one the caller passed in, which is the caller's to stop.
     */
    ownedRateLimitStore?: { dispose?(): void };
    realtimeServices: Record<string, RealtimeProvider>;
    /**
     * End the responses that stay open until their client leaves — the Logs
     * Explorer's SSE tail. `server.close()` waits for every open connection, so
     * one of these left open held the shutdown to its force timeout.
     */
    closeLongLivedResponses?: () => void;
    /**
     * The email service, when one is configured. A pooled SMTP transport keeps
     * its connections open between sends; one with a `close()` is closed once
     * nothing else can send, rather than left for its idle timer.
     */
    emailService?: object;
}

/**
 * Minimal structural view of the backend instance needed by
 * {@link installShutdownHandlers}. Structural (rather than importing
 * `CorabaseBackendInstance`) to avoid a circular import with `../init`.
 */
interface ShutdownCapableBackend {
    shutdown(timeoutMs?: number): Promise<void>;
}

export interface ShutdownHandlerOptions {
    /**
     * Cleanup to run after the backend has drained — e.g. closing your
     * database pool: `onCleanup: () => pool.end()`.
     */
    onCleanup?: () => Promise<void> | void;

    /**
     * Hard force-exit timeout in milliseconds. If the shutdown sequence
     * (drain + cleanup) has not completed by then, the process exits with
     * code 1. `backend.shutdown()` is given this budget less a reserve for
     * `onCleanup` (the smaller of 2s and a fifth of it), so a drain the
     * backend has to force still ends in the pool close.
     *
     * @default 15000
     */
    timeoutMs?: number;

    /**
     * Process signals to handle.
     * @default ["SIGTERM", "SIGINT"]
     */
    signals?: NodeJS.Signals[];

    /** @internal Injectable exit function for tests. */
    exit?: (code: number) => void;
}

/**
 * Install graceful-shutdown signal handlers for a Corabase backend.
 *
 * On the first signal received, this drains the backend via
 * `backend.shutdown()` — which stops the cron scheduler, tears down
 * realtime services, and closes the HTTP server. Do **not** call
 * `server.close()` yourself in addition: closing an already-closing
 * server deadlocks, because the second close's callback never fires.
 *
 * After the drain, `onCleanup` runs (close your database pool here),
 * and the process exits 0. A force-exit timer guards the whole
 * sequence: if it has not completed within `timeoutMs`, the process
 * exits 1. Repeated signals while a shutdown is in flight are ignored.
 *
 * @returns An uninstall function that removes the signal listeners
 * (useful in tests).
 *
 * @example
 * ```ts
 * const backend = await initializeCorabaseBackend({ ... });
 * installShutdownHandlers(backend, { onCleanup: () => pool.end() });
 * ```
 */
export function installShutdownHandlers(
    backend: ShutdownCapableBackend,
    options: ShutdownHandlerOptions = {}
): () => void {
    const {
        onCleanup,
        timeoutMs = 15_000,
        signals = ["SIGTERM", "SIGINT"],
        exit = process.exit
    } = options;

    let shuttingDown = false;

    const shutdownSequence = async (signal: NodeJS.Signals): Promise<void> => {
        if (shuttingDown) return;
        shuttingDown = true;

        logger.info(`Received ${signal}, shutting down gracefully...`);

        // Hard backstop — must be armed before any awaits.
        const forceTimer = setTimeout(() => {
            logger.error(`Shutdown timed out after ${Math.round(timeoutMs / 1000)}s. Forcefully exiting.`);
            exit(1);
        }, timeoutMs);
        forceTimer.unref();

        try {
            // Less than this timer's own budget: the backend's force-resolve
            // at the same deadline would lose the race to it, and exit 1
            // without the cleanup ever running.
            await backend.shutdown(timeoutMs - cleanupReserveMs(timeoutMs));
            if (onCleanup) {
                await onCleanup();
            }
            clearTimeout(forceTimer);
            // Not "graceful": when the drain had to be forced, the line before
            // this one says so, and "graceful" right after it contradicted it.
            logger.info("Shutdown complete.");
            exit(0);
        } catch (err) {
            logger.error("Error during shutdown cleanup:", { error: err instanceof Error ? err : new Error(String(err)) });
            exit(1);
        }
    };

    const listeners = signals.map((signal) => {
        const listener = () => { void shutdownSequence(signal); };
        process.on(signal, listener);
        return { signal, listener } as const;
    });

    return () => {
        for (const { signal, listener } of listeners) {
            process.removeListener(signal, listener);
        }
    };
}

/** The part of a shutdown budget kept back from the drain for `onCleanup`. */
function cleanupReserveMs(timeoutMs: number): number {
    return Math.min(2_000, Math.floor(timeoutMs / 5));
}

/**
 * The share of the shutdown budget spent waiting for work in flight — cron
 * runs, jobs and `waitUntil()` tasks. The rest is kept for the teardown after
 * it, so a handler that never settles costs the work it was doing, not the
 * realtime teardown and the HTTP server's close.
 */
const WORK_DRAIN_SHARE = 2 / 3;

/** How long the connections open when a server stops may take to send their next request. */
const HAND_OVER_MS = 1_000;

/** How long a client may take, once the server stops, to read the rest of an answer that is written. */
const SLOW_READER_MS = 5_000;

/** The connections of each server given to {@link watchConnections}. */
const connectionsOf = new WeakMap<NetServer, Set<Socket>>();

/**
 * Know which connections still have bytes of an answer to send when `server`
 * stops. Node calls a connection idle from the moment its answer is handed to
 * it, and `closeIdleConnections()` then cuts off a client that reads slowly.
 */
export function watchConnections(server: NetServer): void {
    if (connectionsOf.has(server)) return;
    const open = new Set<Socket>();
    connectionsOf.set(server, open);
    const add = (socket: Socket) => {
        open.add(socket);
        socket.once("close", () => open.delete(socket));
    };
    server.on("connection", add);
    // Over TLS it is this one that holds what is still to be sent.
    server.on("secureConnection", add);
}

/**
 * Stop accepting connections, and call back once the open ones have ended.
 *
 * `http.Server.close()` also ends every idle connection in the same instant,
 * and a proxy keeps a set of them to send the next request on. One it was
 * writing to was reset, and a proxy does not send a POST twice: the caller got
 * a 502 on a deploy under load. A connection refused, it tries elsewhere.
 */
function stopListening(server: Pick<Server, "close">, closed: () => void): void {
    const close = server instanceof Server || server instanceof SecureServer ? NetServer.prototype.close : server.close;
    close.call(server, closed);
}

/**
 * Answer what the open connections still send, telling each `Connection: close`
 * so the proxy ends it; what is open after that is idle, and safe to end here.
 *
 * Returns as soon as nothing is connected. In production only: elsewhere what
 * is connected is a browser tab, and Ctrl-C should not wait for it.
 */
async function handOverConnections(server: Server, budgetMs: number): Promise<void> {
    if (process.env.NODE_ENV !== "production") return;
    server.prependListener("request", (request, response) => {
        // HTTP/2 has no such header, and Node warns about it.
        if (request.httpVersionMajor < 2 && !response.headersSent) response.setHeader("Connection", "close");
    });
    const connected = () => new Promise<number>(resolve => server.getConnections((err, count) => resolve(err ? 0 : count)));
    for (const until = Date.now() + budgetMs; Date.now() < until && await connected() > 0;) {
        await new Promise<void>(resolve => { setTimeout(resolve, 50); });
    }
}

/**
 * End every idle connection until the server has closed. One whose response
 * finishes a moment from now — a stream just ended, a request in flight — is
 * idle then, and would hold the server open for the whole keep-alive timeout.
 * A connection still serving a request is never touched, and while a client is
 * still reading an answer none is, for `slowReaderMs` at most.
 */
async function endIdleUntil(server: Server, closed: Promise<void>, slowReaderMs: number): Promise<void> {
    const patientUntil = Date.now() + slowReaderMs;
    const beingRead = () => [...connectionsOf.get(server) ?? []].some(socket => socket.writableLength > 0);
    const endIdle = () => {
        if (Date.now() < patientUntil && beingRead()) return;
        server.closeIdleConnections?.();
    };
    endIdle();
    const sweep = setInterval(endIdle, 100);
    sweep.unref();
    await closed;
    clearInterval(sweep);
}

/** Close a server that has nothing behind it — the static runtime's — without cutting a request off. */
export async function drainHttpServer(server: Server): Promise<void> {
    const closed = new Promise<void>(resolve => stopListening(server, resolve));
    await handOverConnections(server, HAND_OVER_MS);
    await endIdleUntil(server, closed, SLOW_READER_MS);
}

export function createShutdown(config: ShutdownConfig): (timeoutMs?: number) => Promise<void> {
    /**
     * Close the email transport's pooled connections. Last, so a request still
     * draining can send; a send already in flight finishes on its connection,
     * which the transport then closes. Never throws.
     */
    const closeEmail = (): void => {
        const email = config.emailService;
        if (!email || !("close" in email) || typeof email.close !== "function") return;
        try {
            email.close();
        } catch (err) {
            logger.warn("Error closing the email transport:", { error: err });
        }
    };

    return (timeoutMs = 15_000): Promise<void> => {
        return new Promise<void>((resolve) => {
            // Force-resolve after the timeout (unless disabled with 0). Armed
            // before anything is awaited: it bounds the whole sequence, and a
            // step that hangs must not be what decides when it starts counting.
            const forceTimer = timeoutMs > 0
                ? setTimeout(() => {
                    logger.warn(
                        `Forced shutdown after ${timeoutMs / 1000}s timeout: a teardown step hung, or the HTTP ` +
                        "server still had requests open. Closing the remaining connections."
                    );
                    // So the process can actually end: an open socket holds the
                    // event loop, and the cleanup after this closes the pool.
                    config.server?.closeAllConnections?.();
                    closeEmail();
                    resolve();
                }, timeoutMs)
                : undefined;
            forceTimer?.unref();

            // Until when waiting for work in flight is worth it. Unbounded only
            // when the caller disabled the timeout.
            const workDeadline = timeoutMs > 0 ? Date.now() + Math.floor(timeoutMs * WORK_DRAIN_SHARE) : undefined;
            const workBudget = (): number | undefined =>
                workDeadline === undefined ? undefined : Math.max(0, workDeadline - Date.now());
            // What is left before the force timer, less a margin so a drain
            // that runs out still resolves this rather than racing it.
            const deadline = timeoutMs > 0 ? Date.now() + timeoutMs : undefined;
            const timeLeft = (): number | undefined =>
                deadline === undefined ? undefined : Math.max(0, deadline - Date.now() - 100);
            const drainWaitUntil = async (drainBudget: number, last: boolean): Promise<void> => {
                const stillPending = await drainBackgroundWork(drainBudget);
                // Only the last drain drops anything: before it, what is still
                // running is waited for again once the server has closed.
                if (stillPending > 0 && last) {
                    logger.warn(
                        `${stillPending} background task(s) handed to waitUntil() did not finish within ` +
                        `${drainBudget}ms and are being dropped. Give them an AbortSignal, or move work ` +
                        "this long into a cron job or the job queue, where it is restartable."
                    );
                }
            };

            // The last steps, once nothing in this backend can write or send:
            // the webhook deliveries still in memory — queued by the writes
            // above, the last request's included, and gone with the process —
            // then the email transport.
            const finish = async (): Promise<void> => {
                const flushBudget = Math.min(5_000, timeLeft() ?? 5_000);
                if (await config.webhooks?.flush(flushBudget) === false) {
                    logger.warn(
                        `Some webhook deliveries did not finish within ${flushBudget}ms and are being dropped. ` +
                        "With the job queue (`jobs`) they are rows, and the next process sends them."
                    );
                }
                clearTimeout(forceTimer);
                closeEmail();
                resolve();
            };

            (async () => {
                logger.info("Shutting down Corabase Backend...");

                // 1. Stop the cron scheduler, and wait for a run in flight —
                // alongside the job drain below, within the same budget, since
                // the pool closing under a handler is the same failure either
                // way. A run still going when the budget runs out has its
                // `ctx.signal` aborted and is recorded as stopped.
                const cronStopped = config.cronScheduler
                    ? Promise.resolve(config.cronScheduler.stop(workBudget())).then(
                        () => logger.info("Cron scheduler stopped"),
                        (err: unknown) => logger.warn("Error stopping the cron scheduler:", { error: err })
                    )
                    : undefined;

                // 1a. Stop the audit timer. Nothing waits on it: a scan in
                // flight is a read-only query that ends with the connection.
                if (config.rlsAudit) {
                    config.rlsAudit.stop();
                }
                // And the token sweep's — whose tick may be running (the first
                // starts at boot, unawaited): waited for with the cron run
                // below, so it does not run on into a pool closed after this.
                const sweepStopped = Promise.resolve(config.authTokenSweep?.stop()).catch(
                    (err: unknown) => logger.warn("Error stopping the expired-token sweep:", { error: err })
                );
                const historySweepStopped = Promise.resolve(config.historyRetentionSweep?.stop()).catch(
                    (err: unknown) => logger.warn("Error stopping the history retention sweep:", { error: err })
                );
                // And the metrics sampler, whose next tick would write to a
                // pool the embedder closes once this resolves.
                config.stopMetricsSampler?.();
                // And the rate-limit store's bucket sweep, for the same reason.
                config.ownedRateLimitStore?.dispose?.();

                // 1b. Stop claiming jobs, and wait for the ones in flight.
                //
                // Before the realtime teardown and the pool close, both of
                // which a still-running handler would be caught by. Jobs
                // executing at this point keep their claim, so anything this
                // misses is recovered by the visibility timeout rather than
                // lost — but waiting here is what stops a deploy from running
                // the tail of a batch twice. Bounded: a job still running when
                // the budget runs out is left to the visibility timeout.
                if (config.jobQueue) {
                    await config.jobQueue.stop(workBudget());
                    logger.info("Job queue stopped");
                }
                await cronStopped;
                await sweepStopped;
                await historySweepStopped;

                // 1b'. Stop accepting connections, and let the open ones go.
                // Before the realtime teardown: what they still send can write.
                const server = config.server;
                const serverClosed = server && new Promise<void>(closed => stopListening(server, closed));
                if (server) {
                    await handOverConnections(server, timeoutMs > 0 ? Math.min(HAND_OVER_MS, timeoutMs / 10) : HAND_OVER_MS);
                }

                // 1c. Wait for post-response work handed to `waitUntil()`.
                //
                // Before the pool closes and before realtime teardown, because
                // that is the work most likely to be touching both: the whole
                // point of `waitUntil` is the write nobody is waiting for, and
                // a webhook delivery or an audit row is exactly what a deploy
                // silently drops today. `waitUntil` exists chiefly so the same
                // function file survives a move to an isolate host — this is
                // what it buys on Node, where a floating promise at SIGTERM is
                // otherwise lost with no trace at all.
                //
                // Bounded well inside the overall budget: outstanding work is
                // worth waiting for, but not worth turning a rolling deploy
                // into a stall.
                await drainWaitUntil(Math.min(5_000, workBudget() ?? 5_000), !config.server);

                // 2. Tear down realtime services (LISTEN clients, debounce timers,
                //    subscriptions). Must happen BEFORE pool.end() so that pending
                //    timer callbacks don't fire against a closed pool.
                for (const [key, rt] of Object.entries(config.realtimeServices)) {
                    try {
                        if (typeof rt.destroy === "function") {
                            await rt.destroy();
                            logger.info(`Realtime service "${key}" destroyed`);
                        } else if (typeof rt.stopListening === "function") {
                            await rt.stopListening();
                            logger.info(`Realtime service "${key}" LISTEN client stopped`);
                        }
                    } catch (err) {
                        logger.warn(`Error destroying realtime service "${key}":`, { error: err });
                    }
                }

                // 3. Wait for the HTTP server to close: it stopped accepting at 1b'.
                //
                // Streams first: an open SSE tail is a request that is never
                // "in flight" towards an end, and the close would wait on it
                // until the force timer — the WebSockets get the same treatment
                // in the realtime teardown above.
                config.closeLongLivedResponses?.();
                if (!server || !serverClosed) {
                    await finish();
                    return;
                }
                void endIdleUntil(server, serverClosed, Math.min(SLOW_READER_MS, (timeLeft() ?? Infinity) / 2)).then(() => {
                    logger.info("HTTP server closed");
                    // 3b. Drain `waitUntil()` again. A request still in flight
                    // at step 1c had not handed over its work yet — the
                    // function registers it as it returns — so that drain
                    // found nothing, and the webhook it then registered was
                    // cut off by the pool closing and `exit(0)`, unwarned.
                    // Every request has finished now; what remains of the
                    // budget is what this may spend.
                    void drainWaitUntil(Math.min(5_000, timeLeft() ?? 5_000), true).then(finish);
                });
            })();
        });
    };
}
