/**
 * What drizzle's own transactions leave to be done when their connection fails.
 *
 * **The connection goes back.** On a pool, drizzle takes a client, sends
 * `BEGIN`, and only then enters the `try` whose `finally` releases it. A
 * `BEGIN` that fails — its connection had died in the pool, a restart cut it,
 * nobody answered — leaves the client taken for as long as the process lives.
 * Each one is a slot of the pool gone; with the last, every request waits for
 * a connection and is told 503.
 *
 * **The caller is told what became of the write.** After any failure drizzle
 * sends a `ROLLBACK`, and when that fails too, throws that failure for the
 * first one. On a connection lost at the `COMMIT` it says that a statement was
 * never sent, which is an invitation to send a write again that may be stored.
 */
import type { PoolClient } from "pg";
import { connectionLossOf, outcomeUnknownBeside, writeNotServed, writeOutcomeUnknown } from "./lost-connection";

/** A pg client, on its own or checked out. */
type SingleClient = Pick<PoolClient, "query" | "connect">;
/** drizzle's session over a pg-pool or a pg client, of any copy of either library: an application may bring its own. */
interface PgSession<TClient> {
    client: TClient;
    transaction(...args: unknown[]): Promise<unknown>;
}

function clientOf(session: unknown): object | undefined {
    if (typeof session !== "object" || session === null || !("transaction" in session) || typeof session.transaction !== "function") return undefined;
    const client = "client" in session ? session.client : undefined;
    return typeof client === "object" && client !== null && "connect" in client && typeof client.connect === "function" ? client : undefined;
}

function isPoolSession(session: unknown): session is PgSession<object & { connect(): Promise<PoolClient> }> {
    const client = clientOf(session);
    return client !== undefined && "totalCount" in client;
}

function isClientSession(session: unknown): session is PgSession<SingleClient> {
    const client = clientOf(session);
    return client !== undefined && !("totalCount" in client) && "connection" in client && "query" in client;
}

/** Whether a statement sent on `client` was never answered, only given up: the next one would wait behind it. */
export function isWaiting(client: PoolClient): boolean {
    return Boolean(Reflect.get(client, "_activeQuery"));
}

const COMMIT = /^\s*commit\b/i;

/** What is seen of one transaction as its statements pass. */
class Outcome {
    /** The connection was lost under one of them. */
    private lost = false;
    /** …which was the `COMMIT`, and it may have arrived. */
    private unknown = false;
    /** What failed first of the work and the `COMMIT`: drizzle may throw the failed `ROLLBACK` instead. */
    private failure: { error: unknown } | undefined;

    /** `client`, its statements watched. */
    watch<T extends SingleClient>(client: T): T {
        const query = (...args: unknown[]): unknown => {
            const result: unknown = Reflect.apply(client.query, client, args);
            const [statement] = args;
            const text: unknown = typeof statement === "object" && statement !== null ? Reflect.get(statement, "text") : statement;
            if (result instanceof Promise) result.catch((error: unknown) => this.failed(error, typeof text === "string" && COMMIT.test(text)));
            return result;
        };
        return new Proxy(client, {
            get(target, property) {
                if (property === "query") return query;
                const value: unknown = Reflect.get(target, property, target);
                return typeof value === "function" ? value.bind(target) : value;
            }
        });
    }

    private failed(error: unknown, committing: boolean): void {
        const loss = connectionLossOf(error);
        if (loss) this.lost = true;
        if (!committing) return;
        this.unknown = loss === "silent" || loss === "ended";
        this.failure ??= { error };
    }

    /** The work of a transaction, what it throws kept. */
    ofWork(work: unknown): unknown {
        if (typeof work !== "function") return work;
        return async (...args: unknown[]): Promise<unknown> => {
            try {
                return await Reflect.apply(work, undefined, args);
            } catch (error) {
                this.failure = { error };
                throw error;
            }
        };
    }

    /** What to tell of the transaction, for which drizzle threw `thrown`. */
    told(thrown: unknown, config: unknown): unknown {
        const error = this.failure ? this.failure.error : thrown;
        const beside = outcomeUnknownBeside(error);
        if (beside) return beside;
        // A read stores nothing: how it failed is all there is to say.
        if (typeof config === "object" && config !== null && Reflect.get(config, "accessMode") === "read only") return error;
        if (this.unknown) return writeOutcomeUnknown(error);
        return this.lost && connectionLossOf(error) ? writeNotServed(error) : error;
    }
}

const guarded = new WeakSet<object>();

/**
 * Have every transaction opened on `db` return its client, by drizzle or here
 * once the transaction has settled without it, and fail with what is known of
 * it as a request's does (`runPipelinedTransaction`). A client that is still
 * waiting for an answer is closed, not handed to the next request.
 *
 * The client is taken here and lent to drizzle through a pool that has only
 * it. `db` may be any handle; one that is not drizzle over a pg-pool or a pg
 * client (PGlite) is left as it is.
 */
export function returnClientsOfTransactions(db: unknown): void {
    const session: unknown = typeof db === "object" && db !== null ? Reflect.get(db, "session") : undefined;
    if (typeof session !== "object" || session === null || guarded.has(session)) return;

    if (isPoolSession(session)) {
        const { client: pool, transaction } = session;
        session.transaction = async (work, config, ...rest) => {
            const client = await pool.connect();
            const release = client.release;
            let returned = false;
            client.release = (error) => {
                returned = true;
                release(error || isWaiting(client));
            };
            const outcome = new Outcome();
            const watched = outcome.watch(client);
            // Both still are what drizzle takes them for: it asks whether the client is a `Pool`.
            const lender: unknown = Object.create(pool, { connect: { value: async () => watched } });
            const lent: unknown = Object.create(session, { client: { value: lender } });
            try {
                return await Reflect.apply(transaction, lent, [outcome.ofWork(work), config, ...rest]);
            } catch (error) {
                throw outcome.told(error, config);
            } finally {
                if (!returned) client.release(true);
            }
        };
    } else if (isClientSession(session)) {
        const { client, transaction } = session;
        session.transaction = async (work, config, ...rest) => {
            const outcome = new Outcome();
            const lent: unknown = Object.create(session, { client: { value: outcome.watch(client) } });
            try {
                return await Reflect.apply(transaction, lent, [outcome.ofWork(work), config, ...rest]);
            } catch (error) {
                throw outcome.told(error, config);
            }
        };
    } else {
        return;
    }
    guarded.add(session);
}
