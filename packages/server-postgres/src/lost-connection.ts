/**
 * What a lost connection says about the write it took down.
 *
 * Postgres rolls back a transaction whose connection goes away, so a write
 * lost before its `COMMIT` was sent is known not to be stored. Lost after, it
 * is not known: the `COMMIT` may have run and its answer been lost. The two
 * need different answers, because the first invites the caller to send the
 * write again and the second must not without a way to recognise it.
 */
import { ApiError, DATABASE_UNAVAILABLE_MESSAGE } from "@corabase/server";

/**
 * How a statement's connection was lost: `unsent` before it was sent, `ended`
 * by the database itself while it worked on it, `silent` with nothing said,
 * so with nothing known.
 */
export type ConnectionLoss = "unsent" | "ended" | "silent";

const UNSENT_MESSAGES = new Set([
    "Client has encountered a connection error and is not queryable",
    "Client was closed and is not queryable"
]);
const SILENT_MESSAGES = new Set([
    "Connection terminated unexpectedly",
    "Connection terminated",
    "Query read timeout"
]);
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
    const message: unknown = Reflect.get(error, "message");
    if (typeof message === "string") {
        if (UNSENT_MESSAGES.has(message)) return "unsent";
        if (SILENT_MESSAGES.has(message)) return "silent";
    }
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
        "it was stored. If it was sent with an `Idempotency-Key`, send it again with the same key: it is done once. " +
        "Otherwise check before sending it again."
    );
    error.cause = cause;
    return error;
}

/** `503 DATABASE_UNAVAILABLE` for a write known to have been rolled back with its connection. */
export function writeNotServed(cause: unknown): ApiError {
    const error = new ApiError(503, "DATABASE_UNAVAILABLE", DATABASE_UNAVAILABLE_MESSAGE);
    error.cause = cause;
    return error;
}
