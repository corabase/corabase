/**
 * What a lost connection says about the write it took down.
 *
 * Postgres rolls back a transaction whose connection goes away, so a write
 * lost before its `COMMIT` was sent is known not to be stored. Lost after, it
 * is not known: the `COMMIT` may have run and its answer been lost. The two
 * need different answers, because the first invites the caller to send the
 * write again and the second must not without a way to recognise it.
 */
import { uncodedConnectionFailure } from "@corabase/common";
import { ApiError, DATABASE_UNAVAILABLE_MESSAGE } from "@corabase/server";

/**
 * How a statement's connection was lost: `unsent` before it was sent, `ended`
 * by the database itself while it worked on it, `silent` with nothing said,
 * so with nothing known.
 */
export type ConnectionLoss = "unsent" | "ended" | "silent";

/** The session ended by an administrator, a shutdown, or one of its own timeouts. */
const ENDED_SQLSTATES = new Set(["57P01", "57P05", "25P03", "25P04"]);
export const SQLSTATE = /^[0-9A-Z]{5}$/;

/** How `error` says the connection was lost, down its cause chain; `undefined` for any other failure. */
export function connectionLossOf(error: unknown, depth = 0): ConnectionLoss | undefined {
    if (typeof error !== "object" || error === null || depth > 8) return undefined;
    const code: unknown = Reflect.get(error, "code");
    if (typeof code === "string") {
        // A socket's failure. Ahead of the SQLSTATE test, whose shape `EPIPE` has.
        if (typeof Reflect.get(error, "syscall") === "string") return "silent";
        if (ENDED_SQLSTATES.has(code)) return "ended";
        // `57P02`: the server crashed or was stopped at once, whatever it was doing.
        if (code === "57P02" || code.startsWith("08")) return "silent";
        if (SQLSTATE.test(code)) return undefined;
    }
    const failure = uncodedConnectionFailure(Reflect.get(error, "message"));
    // One the pool had no connection for lost none.
    if (failure && !failure.code) return failure.sent ? "silent" : "unsent";
    return connectionLossOf(Reflect.get(error, "cause"), depth + 1);
}

/**
 * `504 WRITE_OUTCOME_UNKNOWN`: the connection was lost while the write was
 * being committed. Not a 503, which says the request was not served, and a
 * gateway's own word for the same thing: something was asked, and no answer came.
 */
export function writeOutcomeUnknown(cause: unknown): ApiError {
    const error = new ApiError(
        504,
        "WRITE_OUTCOME_UNKNOWN",
        "The connection to the database was lost while this write was being committed, so it is not known whether " +
        "it was stored. If `details` has an `idempotencyKey`, send it again with that key: it is done once. " +
        "Otherwise check before sending it again."
    );
    error.cause = cause;
    return error;
}

/**
 * Whether what a write that failed with `error` wrote may be stored all the
 * same. Whoever writes something again after a failure asks this first: only
 * what is known to be undone can be written again.
 */
export function mayBeStored(error: unknown): boolean {
    return typeof error === "object" && error !== null && Reflect.get(error, "code") === "WRITE_OUTCOME_UNKNOWN";
}

/**
 * What a transaction says that was rolled back because its work threw `error`,
 * the unknown outcome of another opened within it, on a connection of its
 * own, by a hook or by the application's own code. `undefined` for any other error.
 *
 * What that one wrote may be stored and this one's key does not cover it, so
 * the caller has to hear of it, and must not be told that a second sending is
 * done once. `error` is the cause: the REST API names no key by that.
 */
export function outcomeUnknownBeside(error: unknown): ApiError | undefined {
    if (!mayBeStored(error)) return undefined;
    const beside = new ApiError(
        504,
        "WRITE_OUTCOME_UNKNOWN",
        "The connection to the database was lost while a transaction opened from within this one, such as a hook's " +
        "own, was being committed, so it is not known whether what it wrote was stored. This one was rolled back. " +
        "Look for what the other wrote before sending it again: also under the same `Idempotency-Key`, all of it " +
        "runs again, hooks included."
    );
    beside.cause = error;
    return beside;
}

/** `503 DATABASE_UNAVAILABLE` for a write known to have been rolled back with its connection. */
export function writeNotServed(cause: unknown): ApiError {
    const error = new ApiError(503, "DATABASE_UNAVAILABLE", DATABASE_UNAVAILABLE_MESSAGE);
    error.cause = cause;
    return error;
}
