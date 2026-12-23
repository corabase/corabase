// The copy of `@corabase/common`'s `connection-failures.ts` for `api/errors.ts`,
// which is in the graph of `@corabase/server/functions` and may import no
// package but hono. `test/connection-failures-in-step.test.ts` keeps the two alike.

/** What a failure node-postgres or its pool put no code on says about the statement and its connection. */
export interface UncodedConnectionFailure {
    /** The statement may have reached the database, which may have run it. */
    sent: boolean;
    /** The connection is gone, or was never opened. */
    lost: boolean;
    /** The answer for a request the pool had no connection for. */
    code?: "DB_POOL_EXHAUSTED" | "DB_CONNECT_TIMEOUT";
}

const FAILURES: ReadonlyMap<string, UncodedConnectionFailure> = new Map<string, UncodedConnectionFailure>([
    ["timeout exceeded when trying to connect", { sent: false, lost: false, code: "DB_POOL_EXHAUSTED" }],
    ["Connection terminated due to connection timeout", { sent: false, lost: false, code: "DB_CONNECT_TIMEOUT" }],
    ["Client has encountered a connection error and is not queryable", { sent: false, lost: true }],
    ["Client was closed and is not queryable", { sent: false, lost: true }],
    ["Connection terminated unexpectedly", { sent: true, lost: true }],
    ["Connection terminated", { sent: true, lost: true }],
    ["Query read timeout", { sent: true, lost: false }]
]);

/**
 * The failure an error's message names, for the ones node-postgres and its
 * pool raise with words and no code; `undefined` for any other message.
 */
export function uncodedConnectionFailure(message: unknown): UncodedConnectionFailure | undefined {
    return typeof message === "string" ? FAILURES.get(message) : undefined;
}
