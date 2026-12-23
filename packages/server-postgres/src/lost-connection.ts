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
 * `503 DATABASE_UNAVAILABLE` for a write known to have been rolled back with
 * its connection. Not when `cause` is the unknown outcome of a transaction the
 * application ran inside this one, on a connection of its own: that write may
 * be stored, and is what the caller has to hear of.
 */
export function writeNotServed(cause: unknown): ApiError {
    if (cause instanceof ApiError && cause.code === "WRITE_OUTCOME_UNKNOWN") return cause;
    const error = new ApiError(503, "DATABASE_UNAVAILABLE", DATABASE_UNAVAILABLE_MESSAGE);
    error.cause = cause;
    return error;
}
