import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Pool, Query, type PoolClient } from "pg";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import { logger } from "@corabase/server";
import { createPostgresDatabaseConnection, keepPoolThroughLostConnections } from "../src/connection";
import { DatabasePoolManager } from "../src/databasePoolManager";
import { commitWithNextStatement, inTransaction, runPipelinedTransaction } from "../src/pipelined-transaction";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { returnClientsOfTransactions } from "../src/transaction-clients";
import { fakePostgres, type FailurePoint, type FakePostgres, type Failure } from "./helpers/fake-postgres";
import { FixtureTableRegistry } from "./helpers/tables";

/**
 * Whoever takes a connection out of the pool puts it back or closes it.
 *
 * drizzle sends a transaction's `BEGIN` before the `try` whose `finally`
 * releases its connection. A `BEGIN` that failed, because the connection had
 * died in the pool or nobody answered, cost the pool that slot for good: each
 * restart of the database took some, and with the last one gone every request
 * was answered 503 until the process was restarted.
 */

const MAX = 3;
const TIMEOUT_MS = 150;
/** For a case that also asks for an answer: a busy machine takes a while over one. */
const SILENT_MS = 500;
/** And where the end of the connection is heard. Now and then macOS delivers no reset, and only the limit ends it. */
const HEARD_MS = 2_000;

let server: FakePostgres;
let pool: Pool;
let db: NodePgDatabase<Record<string, unknown>>;

/** Each way a connection is taken from the pool. */
const doors: Record<string, () => Promise<unknown>> = {
    "a drizzle transaction": () => db.transaction((tx) => tx.execute(sql`select 1`)),
    "a drizzle transaction that reads only": () => db.transaction((tx) => tx.execute(sql`select 1`), { accessMode: "read only" }),
    "a pipelined transaction": () => inTransaction(db, (tx) => tx.execute(sql`select 1`)),
    "a list of statements": () => {
        const registry = new FixtureTableRegistry();
        return new PostgresBackendDriver(db, new RealtimeService(db, registry), registry).executeSqlTransaction(["select 1"]);
    },
    "a statement of its own": () => db.execute(sql`select 1`)
};

/** The pools a drizzle handle comes on: the server's, one per database, one the application made. */
const pools: Record<string, (connectionTimeoutMillis?: number, queryTimeout?: number) => { pool: Pool; db: NodePgDatabase<Record<string, unknown>> }> = {
    "the server's pool": (connectionTimeoutMillis = TIMEOUT_MS, queryTimeout = TIMEOUT_MS) => createPostgresDatabaseConnection({
        connectionString: server.url,
        poolConfig: { max: MAX, queryTimeout, connectionTimeoutMillis },
        env: {}
    }),
    "a pool the application made": (connectionTimeoutMillis = TIMEOUT_MS, queryTimeout = TIMEOUT_MS) => {
        const own = new Pool({ connectionString: server.url, max: MAX, query_timeout: queryTimeout, connectionTimeoutMillis });
        // As the boot does for a connection it is given.
        keepPoolThroughLostConnections(own);
        const handle = drizzle(own);
        returnClientsOfTransactions(handle);
        return { pool: own, db: handle };
    }
};

const taken = () => pool.totalCount - pool.idleCount;

/** How many stay taken: a connection begun for a request that gave up waiting has its own time to end. */
async function stillTaken(limit = TIMEOUT_MS) {
    for (const until = Date.now() + limit + 500; taken() > 0 && Date.now() < until;) await new Promise((resolve) => setTimeout(resolve, 5));
    return taken();
}

beforeEach(async () => {
    for (const level of ["error", "warn", "debug"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
    server = await fakePostgres();
});
afterEach(async () => {
    await server.close();
    // A pool with a connection still taken never ends.
    if (taken() === 0) await pool.end();
    jest.restoreAllMocks();
});

const cases = (["connecting", "begin", "select", "commit"] satisfies FailurePoint[]).flatMap((at) =>
    (["reset", "ended", "silent"] satisfies Failure[]).map((how) => [at, how] as const));

describe.each(Object.keys(pools))("%s", (which) => {
    describe.each(Object.entries(doors))("%s", (_door, take) => {
        it.each(cases)("leaves every connection idle or gone when one fails at %s (%s)", async (at, how) => {
            const limit = how === "silent" ? SILENT_MS : HEARD_MS;
            ({ pool, db } = pools[which](limit, limit));
            await Promise.all(Array.from({ length: MAX }, take));
            if (at === "connecting") for (const waiting of await Promise.all(Array.from({ length: MAX }, () => pool.connect()))) waiting.release(true);

            server.fail(at, how);
            // Twice as many as there are slots: all of them fail, or never met the failure.
            const startedAt = Date.now();
            await Promise.allSettled(Array.from({ length: MAX * 2 }, take));
            // One read timeout, in two turns.
            expect(Date.now() - startedAt).toBeLessThan(limit * 2 + 1_000);
            expect(await stillTaken(limit)).toBe(0);

            // And each connection left is one that answers.
            server.heal();
            const after = await Promise.allSettled(Array.from({ length: MAX }, take));
            expect(after.map(({ status }) => status)).toEqual(Array(MAX).fill("fulfilled"));
            expect(await stillTaken(limit)).toBe(0);
        });
    });
});

describe.each(Object.keys(pools))("%s", (which) => {
    beforeEach(() => { ({ pool, db } = pools[which]()); });

    // Each statement sent behind an unanswered one waited its own read timeout:
    // a minute for each, and one more for the rollback.
    it.each<[string, (work: (run: () => Promise<unknown>) => Promise<unknown>) => Promise<unknown>]>([
        ["a drizzle transaction", (work) => db.transaction((tx) => work(() => tx.execute(sql`select 1`)))],
        ["a pipelined transaction", (work) => inTransaction(db, (tx) => work(() => tx.execute(sql`select 1`)))]
    ])("%s gives up its connection with the first statement nobody answers", async (_door, open) => {
        server.fail("select", "silent");
        const startedAt = Date.now();
        await open(async (run) => { for (let i = 0; i < 8; i++) await run().catch(() => undefined); }).catch(() => undefined);
        expect(Date.now() - startedAt).toBeLessThan(TIMEOUT_MS * 5);
        expect(await stillTaken()).toBe(0);
    });
});

/** What takes the place of a request that lost its connection, waiting for it. */
const waiting: Record<string, () => Promise<unknown>> = {
    "a read": () => inTransaction(db, (tx) => tx.execute(sql`table x`)),
    "a write": () => inTransaction(db, (tx) => {
        commitWithNextStatement();
        return tx.execute(sql`insert into x values (1)`);
    }),
    "a statement": () => pool.query("table x")
};
const lost: Record<string, () => Promise<unknown>> = {
    ...doors,
    "a request's read": () => runPipelinedTransaction(db, pool, [{ text: "select set_config('a.b', 'c', true)" }], { accessMode: "read only" }, (tx) => tx.execute(sql`select 1`)),
    "a client handed back whatever happened": async () => {
        const client = await pool.connect();
        try {
            await client.query("select 1");
        } finally {
            client.release();
        }
    }
};

describe.each(Object.keys(pools))("%s", (which) => {
    beforeEach(() => { ({ pool, db } = pools[which](10_000)); });

    describe.each(Object.keys(lost))("whose one free connection fails under %s", (door) => {
        it.each(Object.keys(waiting).flatMap((next) => (["reset", "ended", "silent"] as const).map((how) => [next, how] as const)))("does not hand it to %s that waits (%s)", async (next, how) => {
            const others = await Promise.all(Array.from({ length: MAX }, () => pool.connect()));
            others.pop()?.release();
            server.fail("select", how);
            const failing = lost[door]();
            const served = waiting[next]();
            await expect(failing).rejects.toThrow();
            await expect(served).resolves.toBeDefined();
            for (const other of others) other.release();
        });
    });

    describe("a statement given up by a limit of its own", () => {
        const SLOW_MS = 100;
        const own = { text: "select 1", query_timeout: 20 };
        let client: PoolClient;
        beforeEach(async () => {
            client = await pool.connect();
            await client.query("begin");
            server.slow(SLOW_MS);
        });

        it("costs neither the connection nor its transaction", async () => {
            await expect(client.query(own)).rejects.toThrow("Query read timeout");
            server.slow(0);
            // They wait for the slow answer first, so the pool's 150 ms are too few for them.
            const patient = (text: string) => {
                const config = { text, query_timeout: 10_000 };
                return client.query(config);
            };
            await expect(patient("select 2")).resolves.toMatchObject({ command: "SELECT" });
            await expect(patient("commit")).resolves.toMatchObject({ command: "COMMIT" });
            client.release();
            const again = await pool.connect();
            expect(again).toBe(client);
            again.release();
        });

        it.each<[string, () => Promise<unknown>]>([
            ["a promise", () => client.query(own)],
            ["a callback", () => new Promise((resolve, reject) => client.query(own, (error, result) => error ? reject(error) : resolve(result)))],
            // pg takes a config and values together, which its types do not say.
            ["a callback after the values", () => new Promise((resolve, reject) => {
                Reflect.apply(client.query, client, [own, [], (error: Error | undefined, result: unknown) => error ? reject(error) : resolve(result)]);
            })],
            ["a submittable's callback", () => new Promise((resolve, reject) => {
                client.query(new Query(own, (error: Error | undefined, result: unknown) => error ? reject(error) : resolve(result)));
            })]
        ])("is not waited for by the next to take a connection (%s)", async (form, run) => {
            // A submittable's own limit is not read by pg: the pool's gives it up.
            if (form === "a submittable's callback") server.fail("select", "silent");
            await expect(run()).rejects.toThrow("Query read timeout");
            client.release();
            server.heal();
            server.slow(0);
            const next = await pool.connect();
            expect(next).not.toBe(client);
            next.release();
        });
    });

    it("lets a statement nobody waits for end on a connection handed back", async () => {
        const client = await pool.connect();
        server.slow(20);
        const ending = client.query("select 1");
        client.release();
        await expect(ending).resolves.toMatchObject({ command: "SELECT" });
        expect(pool.totalCount).toBe(1);
    });
});

it("a pool per database gives its connections back too", async () => {
    const manager = new DatabasePoolManager(server.url);
    db = manager.getDrizzle("db");
    pool = manager.getPool("db");
    await doors["a drizzle transaction"]();
    server.fail("begin", "reset");
    await expect(doors["a drizzle transaction"]()).rejects.toThrow();
    expect(await stillTaken()).toBe(0);
});
