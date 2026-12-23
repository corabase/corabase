import { uncodedConnectionFailure } from "@corabase/common";
import { extractDbError, isDatabaseUnreachable } from "../api/errors";
import { hasInCauseChain } from "../boot/ddl-bootstrap";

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
 * Whether a failure leaves open what its statement asked: it got no answer, or
 * failed with no SQLSTATE, which the database gives with every answer.
 */
export function leavesUnanswered(error: unknown): boolean {
    return gotNoAnswer(error) || extractDbError(error) === null;
}
