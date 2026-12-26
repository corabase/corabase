/**
 * What a transaction whose connection is lost says of itself.
 *
 * drizzle reports the `ROLLBACK` it could not send, whatever came before it:
 * after a `COMMIT` that had gone out, that read as a write that was never
 * sent, and the caller who sent it again stored it twice.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { isNativeError } from "node:util/types";
import pg, { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import type { PgTransactionConfig } from "drizzle-orm/pg-core";
import { Hono } from "hono";
import { errorHandler, logger, type HonoEnv } from "@corabase/server";
import { createPostgresDatabaseConnection, keepPoolThroughLostConnections } from "../src/connection";
import { inTransaction, pipelineTarget, runPipelinedTransaction } from "../src/pipelined-transaction";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { returnClientsOfTransactions } from "../src/transaction-clients";
import { fakePostgres, type FakePostgres } from "./helpers/fake-postgres";
import { FixtureTableRegistry } from "./helpers/tables";

const TIMEOUT_MS = 150;
const UNKNOWN = { code: "WRITE_OUTCOME_UNKNOWN", statusCode: 504 };
const NOT_SERVED = { code: "DATABASE_UNAVAILABLE", statusCode: 503 };

let server: FakePostgres;
let db: NodePgDatabase<Record<string, unknown>>;
let close: () => Promise<void>;

const handles: Record<string, () => Promise<void>> = {
    "the server's pool": async () => {
        const own = createPostgresDatabaseConnection({
            connectionString: server.url,
            poolConfig: { max: 2, queryTimeout: TIMEOUT_MS, connectionTimeoutMillis: TIMEOUT_MS },
            env: {}
        });
        db = own.db;
        close = () => own.pool.end();
    },
    "a pool the application made": async () => {
        const pool = new Pool({ connectionString: server.url, max: 2, query_timeout: TIMEOUT_MS });
        keepPoolThroughLostConnections(pool);
        db = drizzle(pool);
        returnClientsOfTransactions(db);
        close = () => pool.end();
    },
    "one client": async () => {
        const client = new pg.Client({ connectionString: server.url, query_timeout: TIMEOUT_MS });
        client.on("error", () => undefined);
        await client.connect();
        db = drizzle(client);
        returnClientsOfTransactions(db);
        // One that waits for an answer waits for it to say goodbye, too.
        close = async () => { client.connection?.stream.destroy(); };
    }
};

const statement = sql`select 1`;
const raw = () => {
    const registry = new FixtureTableRegistry();
    return new PostgresBackendDriver(db, new RealtimeService(db, registry), registry).executeSqlTransaction(["select 1"]);
};
const doors: Record<string, () => Promise<unknown>> = {
    "a drizzle transaction": () => db.transaction((tx) => tx.execute(statement)),
    "one with a savepoint": () => db.transaction((tx) => tx.transaction((inner) => inner.execute(statement))),
    "a pipelined transaction": () => inTransaction(db, (tx) => tx.execute(statement)),
    "a list of statements": raw
};

beforeEach(async () => {
    for (const level of ["error", "warn", "debug"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
    server = await fakePostgres();
});

afterEach(async () => {
    server.heal();
    await close();
    await server.close();
    jest.restoreAllMocks();
});

describe.each(Object.keys(handles))("%s", (which) => {
    beforeEach(() => handles[which]());

    describe.each(Object.keys(doors))("%s", (door) => {
        it.each(["reset", "ended", "silent"] as const)("does not know its outcome when the connection is lost at its COMMIT (%s)", async (how) => {
            server.fail("commit", how);
            await expect(doors[door]()).rejects.toMatchObject(UNKNOWN);
        });

        it.each(["reset", "ended", "silent"] as const)("was not served when it is lost before that (%s)", async (how) => {
            server.fail("select", how);
            await expect(doors[door]()).rejects.toMatchObject(NOT_SERVED);
        });
    });

    it.each(["reset", "ended", "silent"] as const)("was not served when its work went on after the loss (%s)", async (how) => {
        server.fail("select", how);
        await expect(db.transaction(async (tx) => {
            await tx.transaction((inner) => inner.execute(statement)).catch(() => undefined);
            // A client nobody closes when it is not answered was still there
            // for the COMMIT, which was not answered either.
        })).rejects.toMatchObject(which === "one client" && how === "silent" ? UNKNOWN : NOT_SERVED);
    });

    it.each(["reset", "ended", "silent"] as const)("tells what its work threw, not that it could not roll back (%s)", async (how) => {
        const refusal = new Error("out of stock");
        server.fail("rollback", how);
        await expect(db.transaction(async (tx) => {
            await tx.execute(statement);
            throw refusal;
        })).rejects.toBe(refusal);
    });

    it("says of a read what it always did", async () => {
        server.fail("commit", "reset");
        const failure: unknown = await db.transaction((tx) => tx.execute(statement), { accessMode: "read only" }).catch((error: unknown) => error);
        expect(failure).toHaveProperty("message");
        expect(failure).not.toHaveProperty("statusCode");
    });
});

/** A request's reads that send a `COMMIT`: several, from one moment. One read alone sends none. */
const reads: Record<string, () => Promise<unknown>> = {
    "a pipelined transaction": () => readOnly({ isolationLevel: "repeatable read" }),
    "a drizzle transaction": () => db.transaction((tx) => tx.execute(statement), { accessMode: "read only", isolationLevel: "repeatable read" })
};
function readOnly(config: PgTransactionConfig): Promise<unknown> {
    const target = pipelineTarget(db);
    if (!target) throw new Error("not a pool of ours");
    return runPipelinedTransaction(target.db, target.pool, [{ text: "select set_config('a.b', 'c', true)" }], { accessMode: "read only", ...config }, (tx) => tx.execute(statement));
}

describe.each(["the server's pool", "a pool the application made"])("a request that reads, on %s", (which) => {
    beforeEach(() => handles[which]());

    /** What the REST API answers to a GET that runs `read`. */
    const answerTo = async (read: () => Promise<unknown>) => {
        const app = new Hono<HonoEnv>();
        app.get("/", (c) => read().then(() => c.json({}), (error: unknown) => {
            // Not `onError`: Hono asks whether it is an `Error`, and a socket's is not one of jest's.
            if (!isNativeError(error)) throw error;
            return errorHandler(error, c);
        }));
        const answer = await app.request("/");
        const { error }: { error?: { code: string } } = await answer.json();
        return { status: answer.status, code: error?.code, retry: answer.headers.has("Retry-After") };
    };

    it.each(Object.keys(reads).flatMap((read) => (["reset", "ended", "silent"] as const).map((how) => [read, how] as const)))("%s: lost at the COMMIT it answers as lost before it (%s)", async (read, how) => {
        server.fail("select", how);
        const before = await answerTo(reads[read]);
        if (how !== "silent") expect(before).toEqual({ status: 503, code: "DATABASE_UNAVAILABLE", retry: true });
        server.fail("commit", how);
        expect(await answerTo(reads[read])).toEqual(before);
        // Its connection is gone, and another serves the next.
        server.heal();
        expect((await answerTo(reads[read])).status).toBe(200);
    });
});

describe("a transaction of the application's own inside a request's", () => {
    beforeEach(() => handles["the server's pool"]());

    it.each(["a request's transaction", "a drizzle transaction"])("is not said to be unsent when %s is lost with it", async (outer) => {
        const work = async (tx: { execute: (query: typeof statement) => PromiseLike<unknown> }) => {
            await tx.execute(statement);
            server.fail("commit", "reset");
            const inner: unknown = await db.transaction((own) => own.execute(statement)).catch((error: unknown) => error);
            // The restart that took the one takes the other.
            server.fail("select", "reset");
            await Promise.resolve(tx.execute(statement)).catch(() => undefined);
            throw inner;
        };
        const request = outer === "a request's transaction" ? inTransaction(db, work) : db.transaction(work);
        await expect(request).rejects.toMatchObject(UNKNOWN);
    });

    it.each(["a request's transaction", "a drizzle transaction"])("is told apart from %s, which was rolled back", async (outer) => {
        const work = async (tx: { execute: (query: typeof statement) => PromiseLike<unknown> }) => {
            await tx.execute(statement);
            server.fail("commit", "reset");
            await db.transaction((own) => own.execute(statement));
        };
        const request = outer === "a request's transaction" ? inTransaction(db, work) : db.transaction(work);
        // The unknown outcome it ended with is the cause: `namingKey` goes by that.
        await expect(request).rejects.toMatchObject({ ...UNKNOWN, message: expect.stringMatching(/^(?!.*[Tt]his write).*Look .*before sending/), cause: UNKNOWN });
    });

    it.each(Object.keys(doors))("is not what %s lost at its own COMMIT says", async (door) => {
        server.fail("commit", "reset");
        const failure: unknown = await doors[door]().catch((error: unknown) => error);
        expect(failure).toMatchObject(UNKNOWN);
        expect(failure).not.toMatchObject({ cause: UNKNOWN });
    });
});
