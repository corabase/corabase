/**
 * What every call to a remote object store is held to: it ends when the store
 * stops answering, and when the request it is made for is gone.
 *
 * Without both, a provider that accepts connections and never answers disables
 * a storage source until the server restarts: the stuck calls hold every
 * connection of the client's pool long after the provider is well.
 *
 * Host-side: the scope is an `AsyncLocalStorage`. It is a scope and not an
 * argument because `StorageController` is an interface other people implement:
 * the routes say once what request they run for, and the built-in controllers
 * read it where they send.
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { Socket } from "node:net";
import { Readable } from "node:stream";
import type { MiddlewareHandler } from "hono";
import type { HonoEnv } from "../api/types";
import { ApiError } from "../api/errors";
import { logger } from "../utils/logger";

/**
 * How long a call may take to connect, and how long it may then go without a
 * byte moving either way. Idle time, not total: a large transfer over a slow
 * link takes as long as it takes. The AWS SDK tries a call three times, so a
 * store that hangs is reported after three of these.
 */
export const STORE_LIMITS = { connectMs: 10_000, idleMs: 30_000 };

/** Connections kept to one store at once. A download holds one for as long as its reader takes. */
export const STORE_MAX_CONNECTIONS = 200;

const requestSignal = new AsyncLocalStorage<AbortSignal | undefined>();

/** The signal of the request this code runs for, aborted when its client goes away. */
export function currentStoreSignal(): AbortSignal | undefined {
    return requestSignal.getStore();
}

/** Run `work` with its store calls tied to `signal` — or, with `undefined`, to nothing. */
export function withStoreSignal<T>(signal: AbortSignal | undefined, work: () => T): T {
    return requestSignal.run(signal, work);
}

/** Middleware: the store calls a request makes end when its client goes away. */
export const storeCallsEndWithRequest: MiddlewareHandler<HonoEnv> = (c, next) =>
    withStoreSignal(c.req.raw.signal, next);

/** Error names and codes that mean the store did not serve the call, whatever was asked of it. */
const UNAVAILABLE_NAMES = new Set([
    "TimeoutError", "RequestTimeout", "RequestTimeoutException", "SlowDown", "ServiceUnavailable", "InternalError",
    "Throttling", "ThrottlingException", "TooManyRequestsException", "RequestLimitExceeded",
    "ECONNREFUSED", "ECONNRESET", "ECONNABORTED", "ENOTFOUND", "EAI_AGAIN", "EHOSTUNREACH", "ENETUNREACH", "ETIMEDOUT",
    "EMFILE", "ENFILE", "EPIPE", "ERR_STREAM_PREMATURE_CLOSE", "ABORT_ERR"
]);

function field(error: object, name: string): unknown {
    return name in error ? Reflect.get(error, name) : undefined;
}

/** The HTTP status a provider's client left on its error: the AWS SDK in `$metadata`, Google's in `code`. */
function providerStatus(error: object): number | undefined {
    const metadata = field(error, "$metadata");
    const candidates = [
        typeof metadata === "object" && metadata !== null ? field(metadata, "httpStatusCode") : undefined,
        field(error, "code"),
        field(error, "status")
    ];
    return candidates.find((value): value is number => typeof value === "number");
}

/** Why the store did not serve a call, in a few words for the log; `undefined` when it did, and refused. */
function unavailableReason(error: unknown, depth = 0): string | undefined {
    if (typeof error !== "object" || error === null || depth > 4) return undefined;
    const status = providerStatus(error);
    // Not 501: a store that does not implement an operation will not later.
    if (status !== undefined && (status === 408 || status === 429 || (status >= 500 && status !== 501))) return `HTTP ${status}`;
    for (const name of [field(error, "code"), field(error, "name")]) {
        if (typeof name === "string" && UNAVAILABLE_NAMES.has(name)) return name;
    }
    // node-fetch, which the Google client sends through.
    if (field(error, "type") === "request-timeout" || field(error, "type") === "body-timeout") return "timed out";
    return unavailableReason(field(error, "cause"), depth + 1);
}

/** The operator's line, at most once a minute: an outage is an outage for every request at once. */
const WARNING_INTERVAL_MS = 60_000;
let lastWarningAt = 0;

/**
 * A failed store call as what to tell the caller: `503 STORAGE_UNAVAILABLE`
 * when the store could not be reached, did not answer or was overloaded, and
 * otherwise the error as it was. The provider's own words go to the log only.
 */
export function storeUnavailableOr(error: unknown, store: string): unknown {
    if (error instanceof ApiError) return error;
    // Nobody is left to read this answer; it is here for the request log.
    if (currentStoreSignal()?.aborted) {
        return new ApiError(499, "CLIENT_CLOSED_REQUEST", "The client went away, so the storage call was cancelled.", undefined, true);
    }
    const reason = unavailableReason(error);
    if (reason === undefined) return error;
    const now = Date.now();
    if (now - lastWarningAt >= WARNING_INTERVAL_MS) {
        lastWarningAt = now;
        logger.warn(
            `⚠️ [storage] ${store} did not serve a request (${reason}), so requests that need it are answered ` +
            "503 STORAGE_UNAVAILABLE. They recover on their own once it is back. Not repeated for a minute.",
            { error: error instanceof Error ? error.message : String(error) }
        );
    }
    return new ApiError(503, "STORAGE_UNAVAILABLE", "The file storage could not be reached or did not answer, so this request was not served. Retry shortly.");
}

/**
 * A response body's chunks, with its connection's idle limit counting only
 * while a chunk is being waited for. A reader that pauses — a video buffered
 * ahead, a phone in a tunnel — moves no data either, and that is not the
 * store's silence.
 */
export async function* chunksWithReaderPauses(body: AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
    const socket = "socket" in body && body.socket instanceof Socket ? body.socket : undefined;
    let paused = false;
    const rearm = setInterval(() => {
        // Once the body is all here, its connection is another call's.
        const arrived = "complete" in body && body.complete === true;
        if (paused && !arrived && socket && !socket.destroyed) socket.setTimeout(STORE_LIMITS.idleMs);
    }, Math.max(1, Math.floor(STORE_LIMITS.idleMs / 4)));
    rearm.unref?.();
    try {
        for await (const chunk of body) {
            paused = true;
            yield chunk;
            paused = false;
        }
    } finally {
        clearInterval(rearm);
    }
}

/** A body nobody has begun to read can still fail, and an `error` nobody listens for ends the process. */
export function tolerateUnreadFailure(body: unknown): void {
    if (body instanceof Readable) body.on("error", () => undefined);
}

/** Raised when a store went silent; read as a timeout by {@link storeUnavailableOr}. */
class StoreStalledError extends Error {
    constructor() {
        super(`The store moved no data for ${STORE_LIMITS.idleMs} ms.`);
        this.name = "TimeoutError";
    }
}

/**
 * `work`, given up when it makes no progress for {@link STORE_LIMITS}`.idleMs`
 * or its request is gone. For a client library that takes neither a limit nor
 * a signal: `work` calls `progress` whenever bytes move, and `stopped` is
 * aborted when it is given up, for whatever it can release.
 */
export async function untilStalled<T>(work: (progress: () => void, stopped: AbortSignal) => Promise<T>): Promise<T> {
    const request = currentStoreSignal();
    request?.throwIfAborted();
    const stop = new AbortController();
    const givenUp = new Promise<never>((_, reject) => {
        stop.signal.addEventListener("abort", () => reject(stop.signal.reason), { once: true });
    });
    const timer = setTimeout(() => stop.abort(new StoreStalledError()), STORE_LIMITS.idleMs);
    const left = () => stop.abort(request?.reason);
    request?.addEventListener("abort", left, { once: true });
    const running = work(() => { timer.refresh(); }, stop.signal);
    // The one that loses the race settles later, with nobody waiting for it.
    running.catch(() => undefined);
    try {
        return await Promise.race([running, givenUp]);
    } finally {
        clearTimeout(timer);
        request?.removeEventListener("abort", left);
    }
}

/**
 * What an upload under {@link untilStalled} sends, chunk by chunk. Waiting for
 * the source counts as progress: a database dump that says nothing for two
 * minutes is not the store's silence.
 */
export async function* chunksToSend(source: AsyncIterable<Uint8Array>, progress: () => void, stopped: AbortSignal): AsyncGenerator<Uint8Array> {
    const waiting = () => setInterval(progress, Math.max(1, Math.floor(STORE_LIMITS.idleMs / 4)));
    let beat = waiting();
    try {
        for await (const chunk of source) {
            clearInterval(beat);
            stopped.throwIfAborted();
            progress();
            yield chunk;
            beat = waiting();
        }
        progress();
    } finally {
        clearInterval(beat);
    }
}

/**
 * The chunks of a download from a client library that sets no limit on one:
 * given up when the store sends nothing for {@link STORE_LIMITS}`.idleMs` while
 * a chunk is being waited for, or when its request is gone.
 */
export async function* chunksUntilStalled(open: () => Readable): AsyncGenerator<Uint8Array> {
    const request = currentStoreSignal();
    request?.throwIfAborted();
    const body = open();
    const left = () => { body.destroy(new Error("The client went away.")); };
    request?.addEventListener("abort", left, { once: true });
    let timer = setTimeout(() => { body.destroy(new StoreStalledError()); }, STORE_LIMITS.idleMs);
    try {
        for await (const chunk of body) {
            clearTimeout(timer);
            yield chunk;
            timer = setTimeout(() => { body.destroy(new StoreStalledError()); }, STORE_LIMITS.idleMs);
        }
    } finally {
        clearTimeout(timer);
        request?.removeEventListener("abort", left);
        body.destroy();
    }
}

/** An upload is handed to `fetch` in pieces of this size, so each one the store takes counts as progress. */
const UPLOAD_CHUNK_BYTES = 64 * 1024;

/**
 * `fetch` for a store call, given up when nothing moves for
 * {@link STORE_LIMITS}`.idleMs`: not while the store takes the body, not
 * before its answer, and not while a chunk of the answer is waited for. A
 * reader that pauses is not the store's silence. `failed` turns what went
 * wrong into what the caller is told, for the answer's body as for the call.
 */
export async function fetchUntilStalled(
    fetchImpl: typeof fetch,
    url: string,
    init: { method: string; headers: Record<string, string>; body?: Uint8Array<ArrayBuffer> | string },
    failed: (error: unknown) => unknown
): Promise<Response> {
    const request = currentStoreSignal();
    const stop = new AbortController();
    const armed = () => setTimeout(() => stop.abort(new StoreStalledError()), STORE_LIMITS.idleMs);
    const { body, ...rest } = init;
    const timer = armed();
    let response: Response;
    try {
        response = await fetchImpl(url, {
            ...rest,
            ...(body instanceof Uint8Array
                ? {
                    // A stream has no length of its own, and a store refuses an upload that does not say it.
                    headers: { ...rest.headers, "content-length": String(body.byteLength) },
                    body: inPieces(body, () => { timer.refresh(); }),
                    duplex: "half" as const
                }
                : { body }),
            signal: request ? AbortSignal.any([request, stop.signal]) : stop.signal
        });
    } catch (error) {
        throw failed(error);
    } finally {
        clearTimeout(timer);
    }
    if (!response.body) return response;

    const reader = response.body.getReader();
    const chunks = new ReadableStream<Uint8Array<ArrayBuffer>>({
        async pull(controller) {
            const waiting = armed();
            try {
                const next = await reader.read();
                if (next.done) controller.close();
                else controller.enqueue(next.value);
            } catch (error) {
                controller.error(failed(error));
            } finally {
                clearTimeout(waiting);
            }
        },
        cancel: reason => reader.cancel(reason)
    }, { highWaterMark: 0 });
    return new Response(chunks, { status: response.status, statusText: response.statusText, headers: response.headers });
}

function inPieces(bytes: Uint8Array<ArrayBuffer>, taken: () => void): ReadableStream<Uint8Array<ArrayBuffer>> {
    let offset = 0;
    return new ReadableStream({
        pull(controller) {
            taken();
            if (offset >= bytes.byteLength) {
                controller.close();
                return;
            }
            controller.enqueue(bytes.subarray(offset, offset + UPLOAD_CHUNK_BYTES));
            offset += UPLOAD_CHUNK_BYTES;
        }
    }, { highWaterMark: 0 });
}
