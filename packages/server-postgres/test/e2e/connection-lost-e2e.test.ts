/**
 * E2E: a database restart under writes is some failed requests, not a dead server.
 *
 * pg-pool takes its own `error` listener off a client it hands out, and a pg
 * client whose connection drops emits `error`. A request's transaction holds
 * its client through the time between two statements, so an ordinary restart
 * of Postgres, or one `pg_terminate_backend`, reached a client with nobody
 * listening: an uncaught exception, and the process was gone with every
 * request it was serving.
 *
 * What runs here is the real boot and the data router against a real
 * Postgres, on the server's own pool and on one the application made.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { connect, createServer as createTcpServer, type Socket } from "node:net";
import pg from "pg";
import { sql, type SQL } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { Hono } from "hono";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection, keepPoolThroughLostConnections } from "../../src/connection.js";
import { runPipelinedTransaction } from "../../src/pipelined-transaction.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import { tablesFrom } from "../helpers/tables.js";

const JWT_SECRET = "connection-lost-e2e-secret-that-is-long-enough-0123456789";
const SERVICE_KEY = "connection-lost-e2e-service-key-0123456789abcdef";
const POOL_MAX = 6;

const notesCollection: LegacyCollectionConfig = {
    name: "Notes",
    slug: "notes",
    table: "notes",
    properties: {
        id: { name: "ID", type: "string", isId: "uuid" },
        title: { name: "Title", type: "string" }
    }
};

const pause = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

describe.each([
    ["the server's own pool", (url: string) => createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: POOL_MAX }, env: {} })],
    ["a pool the application made", (url: string) => {
        const pool = new pg.Pool({ connectionString: url, max: POOL_MAX });
        return { pool, db: drizzle(pool) };
    }]
])("the database drops its connections under writes, on %s", (_name, open) => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof open>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;
    /** What would have ended the process. */
    const fatal: string[] = [];
    const onFatal = (error: Error) => fatal.push(error.message);

    async function write(title: string): Promise<{ status: number; code: unknown }> {
        const response = await app.request("/api/data/notes", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_KEY}` },
            body: JSON.stringify({ title })
        });
        const body: { error?: { code?: string } } = await response.json();
        return { status: response.status, code: body.error?.code };
    }

    /** End every connection to the database but the one asking. */
    async function terminateAll(): Promise<void> {
        await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()");
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        process.on("uncaughtException", onFatal);
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        connection = open(container.connectionString);
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            ...tablesFrom([notesCollection]),
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY }
        });
        expect((await write("before")).status).toBe(201);
    }, 180_000);

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
        process.off("uncaughtException", onFatal);
    }, 60_000);

    it("keeps serving: each write is stored, or answered with what is known of it, and the next one succeeds", async () => {
        const answers: { title: string; status: number; code: unknown }[] = [];
        let writing = true;
        const writers = Array.from({ length: 8 }, async (_, writer) => {
            for (let n = 0; writing; n++) {
                const title = `w${writer}-${n}`;
                answers.push({ title, ...await write(title) });
            }
        });
        for (let round = 0; round < 12; round++) {
            await pause(60);
            await terminateAll();
        }
        await pause(60);
        writing = false;
        await Promise.all(writers);

        expect(fatal).toEqual([]);
        const refused = answers.filter(answer => answer.status !== 201);
        expect(refused.length).toBeGreaterThan(0);
        expect(refused.filter(answer => answer.status !== 503 && answer.code !== "WRITE_OUTCOME_UNKNOWN")).toEqual([]);

        expect((await write("after")).status).toBe(201);
        const { rows } = await admin.query<{ title: string }>("SELECT title FROM notes");
        const stored = new Set(rows.map(row => row.title));
        expect(answers.filter(answer => answer.status === 201 && !stored.has(answer.title))).toEqual([]);
        // A 503 says the request was not served.
        expect(answers.filter(answer => answer.status === 503 && stored.has(answer.title))).toEqual([]);
    }, 60_000);

    it("gets back every connection it took, those of live queries too", async () => {
        const stops = Array.from({ length: 12 }, (_, limit) => backend.driver.listenCollection?.({
            path: "notes", limit: limit + 1, onUpdate: () => undefined, onError: () => undefined
        }));
        try {
            // Each round used to cost the pool the connections whose BEGIN met the end of their session.
            for (let round = 0; round < 12; round++) {
                await Promise.all(Array.from({ length: 4 }, (_, n) => write(`live-${round}-${n}`)));
                await pause(60 + round * 5);
                await terminateAll();
            }
        } finally {
            for (const stop of stops) stop?.();
        }
        // The last round's idle connections are told of their end a moment later.
        await pause(200);
        await vi.waitFor(() => expect(connection.pool.totalCount - connection.pool.idleCount).toBe(0), { timeout: 15_000 });
        expect((await write("all back")).status).toBe(201);
    }, 60_000);

    it("adds no listener per request", async () => {
        for (let n = 0; n < 30; n++) expect((await write(`listener-${n}`)).status).toBe(201);
        const client = await connection.pool.connect();
        try {
            expect(client.listenerCount("error")).toBe(1);
        } finally {
            client.release();
        }
    }, 60_000);
});

describe("a transaction holds a connection the database drops", () => {
    let container: PgContainer;
    let admin: pg.Client;

    /**
     * A pool with no timeout of its own, as an application's has, through a
     * relay that passes on everything the server says but not that it hung up.
     */
    async function poolBehindRelay(): Promise<{ pool: pg.Pool; close: () => Promise<void> }> {
        const sockets: Socket[] = [];
        const relay = createTcpServer({ allowHalfOpen: true }, near => {
            const far = connect({ host: "localhost", port: container.port, allowHalfOpen: true });
            sockets.push(near, far);
            for (const socket of [near, far]) socket.on("error", () => undefined);
            near.on("data", data => far.write(data));
            far.on("data", data => near.write(data));
        });
        await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
        const address = relay.address();
        if (address === null || typeof address === "string") throw new Error("the relay has no port");
        const url = new URL(container.connectionString);
        url.hostname = "127.0.0.1";
        url.port = String(address.port);
        const pool = new pg.Pool({ connectionString: url.toString(), max: 1 });
        keepPoolThroughLostConnections(pool);
        return {
            pool,
            close: async () => {
                for (const socket of sockets) socket.destroy();
                await pool.end();
                await new Promise(resolve => relay.close(resolve));
            }
        };
    }

    async function terminateOthers(): Promise<void> {
        await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()");
    }

    type Work = (tx: { execute: (query: SQL) => PromiseLike<unknown> }) => Promise<void>;
    /** With what each says of a statement the database ended: drizzle's own reports its ROLLBACK instead. */
    const holds: [string, (pool: pg.Pool, work: Work) => Promise<void>, object][] = [
        ["a request's transaction", (pool, work) => runPipelinedTransaction(drizzle(pool), pool, [], undefined, work), { code: "DATABASE_UNAVAILABLE", cause: { cause: { code: "57P01" } } }],
        ["db.transaction", (pool, work) => drizzle(pool).transaction(work), { message: expect.stringContaining("rollback") }]
    ];

    beforeAll(async () => {
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
    }, 180_000);

    afterAll(async () => {
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it.each(holds)("%s: fails when it drops between two statements, and the client leaves the pool", async (_name, hold) => {
        const { pool, close } = await poolBehindRelay();
        try {
            await expect(hold(pool, async tx => {
                await tx.execute(sql`SELECT 1`);
                await terminateOthers();
                await pause(100);
                await tx.execute(sql`SELECT 2`);
            })).rejects.toThrow();
            await vi.waitFor(() => expect(pool.totalCount).toBe(0), { timeout: 5_000 });
            expect((await pool.query<{ one: number }>("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
        } finally {
            await close();
        }
    }, 20_000);

    it.each(holds)("%s: fails at once when it drops during a statement, though the close never arrives", async (_name, hold, told) => {
        const { pool, close } = await poolBehindRelay();
        try {
            const started = Date.now();
            const held = hold(pool, async tx => {
                await tx.execute(sql`SELECT 1`);
                await tx.execute(sql`SELECT pg_sleep(30)`);
            });
            const refused = expect(held).rejects.toMatchObject(told);
            await pause(200);
            await terminateOthers();
            await refused;
            expect(Date.now() - started).toBeLessThan(5_000);
            await vi.waitFor(() => expect(pool.totalCount).toBe(0), { timeout: 5_000 });
            expect((await pool.query<{ one: number }>("SELECT 1 AS one")).rows).toEqual([{ one: 1 }]);
        } finally {
            await close();
        }
    }, 20_000);
});
