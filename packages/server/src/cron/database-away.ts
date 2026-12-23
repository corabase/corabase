import { ApiError, extractDbError, isDatabaseUnreachable, isPassingDatabaseState } from "../api/errors";
import { hasInCauseChain } from "../boot/ddl-bootstrap";
import { logger } from "../utils/logger";
import { uncodedConnectionFailure } from "../utils/connection-failures";

/** SQLSTATEs of a server with no connection to give. */
const NO_CONNECTION_LEFT = new Set(["53300", "53400"]);

/** Whether `error` says the database could not be reached, rather than what it answered. */
export function isDatabaseAway(error: unknown): boolean {
    return isDatabaseUnreachable(error) || hasInCauseChain(error, e => uncodedConnectionFailure(e.message)?.code === "DB_CONNECT_TIMEOUT");
}

/** Whether `error` is a socket's own, which does not say whose the socket was. */
export function isSocketFailure(error: unknown): boolean {
    return typeof error === "object" && error !== null && ("syscall" in error || error instanceof AggregateError);
}

/**
 * Whether a call to the cron store got no answer. Wider than
 * {@link isDatabaseAway}: a pool whose connections all wait on a database that
 * hangs is an answer the store did not get either, though for a handler's own
 * query it says no more than that the application is busy.
 */
export function gotNoAnswer(error: unknown): boolean {
    return isDatabaseAway(error) || hasInCauseChain(error, e =>
        uncodedConnectionFailure(e.message) !== undefined || (typeof e.code === "string" && NO_CONNECTION_LEFT.has(e.code)));
}

/**
 * SQLSTATEs of a state that passes: the connection (08), resources (53), an
 * operator's hand or a time limit (57), a transaction undone for another's
 * sake (40), the system around the server (58), its own internals (XX, under
 * which a pooler also reports that it is full), a login refused (28) or a
 * database not there (3D), which stop the write as well while they last, a
 * session ended for being idle, a lock not had in time, a database that takes
 * no writes just now, and what a pooler's shared connection was left with: a
 * failed transaction, or other prepared statements than this client's.
 */
const PASSES = /^(?:08|28|3D|40|53|57|58|XX)|^(?:25P02|25P03|25P04|26000|42P05|55P03|25006)$/;

/**
 * Whether a failure leaves open what its statement asked: it got no answer,
 * was refused for a state that passes, or carries no SQLSTATE, which the
 * database gives with every answer. Any other failure is the answer, and the
 * next try gets it too — as is a statement this backend was told not to send.
 *
 * `hasAnswered`: this process has had an answer to the same question before.
 * What fails now is then a change, not how this database is, and no failure
 * is an answer.
 */
export function leavesUnanswered(error: unknown, hasAnswered = false): boolean {
    if (hasInCauseChain(error, e => e.code === "CORABASE_PROVISIONING_OFF")) return false;
    return hasAnswered || gotNoAnswer(error) || PASSES.test(extractDbError(error)?.code ?? "08");
}

/**
 * The retryable 503 for a request that needed the answer `error` left open (see
 * {@link leavesUnanswered}), or `undefined` when the error is an answer.
 */
export function unansweredRefusal(error: unknown, message?: string, hasAnswered = false): unknown {
    // Not the failure itself, which the error handler reads as a write's whose
    // outcome is unknown. It tells the operator of the cause.
    if (isDatabaseUnreachable(error)) return Object.assign(ApiError.databaseUnavailable(), { cause: error });
    // The error handler answers these 503 by their own name, with their own wait.
    if (isPassingDatabaseState(error)) return error;
    if (!leavesUnanswered(error, hasAnswered)) return undefined;
    logger.warn("The database did not answer what a request needed, so the request was refused", { error });
    return ApiError.databaseUnavailable(message);
}
