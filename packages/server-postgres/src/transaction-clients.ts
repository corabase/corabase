/**
 * A drizzle transaction gives its connection back, however it fails.
 *
 * On a pool, drizzle takes a client, sends `BEGIN`, and only then enters the
 * `try` whose `finally` releases it. A `BEGIN` that fails — its connection had
 * died in the pool, a restart cut it, nobody answered — leaves the client
 * taken for as long as the process lives. Each one is a slot of the pool
 * gone; with the last, every request waits for a connection and is told 503.
 */
import type { PoolClient } from "pg";

/** drizzle's session over a pg-pool, of any copy of either library: an application may bring its own. */
interface PoolSession {
    client: object & { connect(): Promise<PoolClient> };
    transaction(...args: unknown[]): Promise<unknown>;
}

function isPoolSession(value: unknown): value is PoolSession {
    if (typeof value !== "object" || value === null || !("transaction" in value) || typeof value.transaction !== "function") return false;
    const client = "client" in value ? value.client : undefined;
    return typeof client === "object" && client !== null && "totalCount" in client
        && "connect" in client && typeof client.connect === "function";
}

/** Whether a statement sent on `client` was never answered, only given up: the next one would wait behind it. */
function isWaiting(client: PoolClient): boolean {
    return Boolean(Reflect.get(client, "_activeQuery"));
}

const guarded = new WeakSet<object>();

/**
 * Have every transaction opened on `db` return its client: by drizzle, or here
 * once the transaction has settled without it. One that is still waiting for
 * an answer is closed, not handed to the next request.
 *
 * The client is taken here and lent to drizzle through a pool that has only
 * it. `db` may be any handle; one that is not drizzle over a pg-pool (PGlite,
 * a single client) is left as it is.
 */
export function returnClientsOfTransactions(db: unknown): void {
    const session: unknown = typeof db === "object" && db !== null ? Reflect.get(db, "session") : undefined;
    if (!isPoolSession(session) || guarded.has(session)) return;
    guarded.add(session);
    const { client: pool, transaction } = session;
    session.transaction = async (...args) => {
        const client = await pool.connect();
        const release = client.release;
        let returned = false;
        client.release = (error) => {
            returned = true;
            release(error || isWaiting(client));
        };
        // Both still are what drizzle takes them for: it asks whether the client is a `Pool`.
        const lender: unknown = Object.create(pool, { connect: { value: async () => client } });
        const lent: unknown = Object.create(session, { client: { value: lender } });
        try {
            return await Reflect.apply(transaction, lent, args);
        } finally {
            if (!returned) client.release(true);
        }
    };
}
