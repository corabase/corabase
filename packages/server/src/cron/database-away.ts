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
 * SQLSTATEs of a state that passes: the connection (08), resources (53), an
 * operator's hand or a time limit (57), a transaction undone for another's
 * sake (40), a session ended for being idle, a lock not had in time, and a
 * database that takes no writes just now.
 */
const PASSES = /^(?:08|40|53|57)|^(?:25P03|25P04|55P03|25006)$/;

/**
 * Whether a failure leaves open what its statement asked: it got no answer,
 * was refused for a state that passes, or carries no SQLSTATE, which the
 * database gives with every answer. Any other failure is the answer, and the
 * next try gets it too — as is a statement this backend was told not to send.
 */
export function leavesUnanswered(error: unknown): boolean {
    if (hasInCauseChain(error, e => e.code === "CORABASE_PROVISIONING_OFF")) return false;
    return gotNoAnswer(error) || PASSES.test(extractDbError(error)?.code ?? "08");
}
