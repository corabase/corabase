/**
 * E2E: the connection lost while a write commits is an answer of its own.
 *
 * `503 DATABASE_UNAVAILABLE` says the request was not served, and invites the
 * caller to send it again. Said of a write whose COMMIT had reached Postgres,
 * it was untrue, and the second attempt stored a second row.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import pg from "pg";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { startLostAnswerRelay, type LostAnswerRelay } from "./lost-answer-relay.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import { tablesFrom } from "../helpers/tables.js";

const JWT_SECRET = "outcome-unknown-e2e-secret-that-is-long-enough-0123456789";
const SERVICE_KEY = "outcome-unknown-e2e-service-key-0123456789abcdef";
const COMMIT = /commit\0/i;

const notesCollection: LegacyCollectionConfig = {
    name: "Notes",
    slug: "notes",
    table: "notes",
    properties: {
        id: { name: "ID", type: "string", isId: "uuid" },
        title: { name: "Title", type: "string" }
    }
};

/** What the hook of the table below does, set by each test. */
let inHook: (write: (title: string) => Promise<unknown>) => Promise<unknown>;

const hookedCollection: LegacyCollectionConfig = {
    ...notesCollection,
    name: "Hooked",
    slug: "hooked",
    table: "hooked",
    callbacks: {
        afterSave: async ({ context }) => {
            await inHook((title) => context.data.notes.create({ title }));
        }
    }
};

describe("a write whose connection is lost while it commits", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let relay: LostAnswerRelay;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;

    interface Answer { status: number; code?: string; message?: string; details?: unknown; retryAfter: string | null }

    async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${SERVICE_KEY}` }): Promise<Answer> {
        const response = await app.request(path, {
            method,
            headers: { "Content-Type": "application/json", ...headers },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        const parsed: { error?: { code?: string; message?: string; details?: unknown } } = text ? JSON.parse(text) : {};
        return { status: response.status, code: parsed.error?.code, message: parsed.error?.message, details: parsed.error?.details, retryAfter: response.headers.get("Retry-After") };
    }

    async function titled(title: string, table: "notes" | "hooked" = "notes"): Promise<number> {
        const { rows } = await admin.query<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE title = $1`, [title]);
        return rows[0].n;
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "test";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        relay = await startLostAnswerRelay(container.connectionString);
        connection = createPostgresDatabaseConnection({ connectionString: relay.url, poolConfig: { max: 4 }, env: {} });
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            ...tablesFrom([notesCollection, hookedCollection]),
            database: createPostgresAdapter({ connection: connection.db, connectionString: relay.url }),
            auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY, allowRegistration: true }
        });
        expect((await send("POST", "/api/data/notes", { title: "before" })).status).toBe(201);
    }, 180_000);

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        _resetCorabaseMock();
        process.env.NODE_ENV = originalNodeEnv;
        await connection?.pool.end().catch(() => {});
        await relay?.close();
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    const keyed = (key: string) => ({ Authorization: `Bearer ${SERVICE_KEY}`, "Idempotency-Key": key });
    const unknown = {
        status: 504,
        code: "WRITE_OUTCOME_UNKNOWN",
        message: expect.stringMatching(/not known whether it was stored/),
        retryAfter: "5"
    };

    it("a create, its COMMIT sent with the statement", async () => {
        relay.loseAnswerTo(COMMIT);
        expect(await send("POST", "/api/data/notes", { title: "one" })).toEqual(unknown);
        expect(await titled("one")).toBe(1);
    });

    it("the same when the COMMIT never arrived: the server cannot tell the two apart", async () => {
        relay.loseAnswerTo(COMMIT, { deliver: false });
        expect(await send("POST", "/api/data/notes", { title: "undelivered" })).toEqual(unknown);
        expect(await titled("undelivered")).toBe(0);
    });

    it("a bulk create, its COMMIT a statement of its own", async () => {
        relay.loseAnswerTo(COMMIT);
        expect(await send("POST", "/api/data/notes/bulk", { rows: [{ title: "bulk" }, { title: "bulk" }] })).toEqual(unknown);
        expect(await titled("bulk")).toBe(2);
    });

    it("a batch", async () => {
        relay.loseAnswerTo(COMMIT);
        expect(await send("POST", "/api/data/_batch", { operations: [
            { op: "create", table: "notes", values: { title: "batch" } },
            { op: "create", table: "notes", values: { title: "batch" } }
        ] })).toEqual(unknown);
        expect(await titled("batch")).toBe(2);
    });

    it("lost before the COMMIT was sent: nothing was stored, and the answer is the retryable 503", async () => {
        relay.loseAnswerTo(/insert into/i);
        expect(await send("POST", "/api/data/notes/bulk", { rows: [{ title: "early" }, { title: "early" }] }))
            .toMatchObject({ status: 503, code: "DATABASE_UNAVAILABLE", retryAfter: "5" });
        expect(await titled("early")).toBe(0);
    });

    it("with a hook that wrote through context.data", async () => {
        inHook = async (write) => {
            await write("from the hook");
            relay.loseAnswerTo(COMMIT);
        };
        expect(await send("POST", "/api/data/hooked", { title: "hooked" })).toEqual(unknown);
        expect([await titled("hooked", "hooked"), await titled("from the hook")]).toEqual([1, 1]);
    });

    it("lost under a hook's write, which the hook let pass: nothing was stored", async () => {
        inHook = async (write) => {
            relay.loseAnswerTo(/insert into "(public"\.")?notes"/i);
            await write("let pass").catch(() => undefined);
        };
        expect(await send("POST", "/api/data/hooked", { title: "undone" })).toMatchObject({ status: 503, code: "DATABASE_UNAVAILABLE" });
        expect([await titled("undone", "hooked"), await titled("let pass")]).toEqual([0, 0]);
    });

    it("a transaction of the application's own", async () => {
        relay.loseAnswerTo(COMMIT);
        await expect(connection.db.transaction((tx) => tx.execute(sql`INSERT INTO notes (id, title) VALUES (gen_random_uuid(), 'own')`)))
            .rejects.toMatchObject({ statusCode: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        expect(await titled("own")).toBe(1);
    });

    it("one that a hook opened: the request is undone, and says that something may be stored", async () => {
        inHook = async () => {
            relay.loseAnswerTo(COMMIT);
            await connection.db.transaction((tx) => tx.execute(sql`INSERT INTO notes (id, title) VALUES (gen_random_uuid(), 'own in a hook')`));
        };
        expect(await send("POST", "/api/data/hooked", { title: "around it" })).toEqual({
            ...unknown, message: expect.stringMatching(/not known whether what it wrote was stored.*Look/)
        });
        expect([await titled("around it", "hooked"), await titled("own in a hook")]).toEqual([0, 1]);
    });

    it("one that a hook opened, under a key: the key is not offered, and sent again it runs all of it again", async () => {
        let lose = true;
        inHook = async () => {
            if (lose) relay.loseAnswerTo(COMMIT);
            lose = false;
            await connection.db.transaction((tx) => tx.execute(sql`INSERT INTO notes (id, title) VALUES (gen_random_uuid(), 'beside the key')`));
        };
        const first = await send("POST", "/api/data/hooked", { title: "under a key" }, keyed("beside"));
        expect(first).toMatchObject({ status: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        expect(first.details).toBeUndefined();
        expect(first.message).not.toMatch(/done once/);
        expect(first.message).toMatch(/Look .*before sending.*same `Idempotency-Key`.*again/);

        expect(await send("POST", "/api/data/hooked", { title: "under a key" }, keyed("beside"))).toMatchObject({ status: 201 });
        expect([await titled("under a key", "hooked"), await titled("beside the key")]).toEqual([1, 2]);
    });

    it("a statement that a hook sent on its own connection, under a key: the key is not offered", async () => {
        inHook = async () => {
            relay.loseAnswerTo(/'by itself'/);
            await connection.db.execute(sql`INSERT INTO notes (id, title) VALUES (gen_random_uuid(), 'by itself')`);
        };
        const answer = await send("POST", "/api/data/hooked", { title: "around a statement" }, keyed("by-itself"));
        expect(answer).toMatchObject({ status: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        expect(answer.details).toBeUndefined();
        expect([await titled("around a statement", "hooked"), await titled("by itself")]).toEqual([0, 1]);
    });

    it("the request's own, its hook writing through context.data, under a key: offered, and it is done once", async () => {
        let lose = true;
        inHook = async (write) => {
            await write("with the key");
            if (lose) relay.loseAnswerTo(COMMIT);
            lose = false;
        };
        expect(await send("POST", "/api/data/hooked", { title: "keyed" }, keyed("within")))
            .toEqual({ ...unknown, details: { idempotencyKey: "within" } });
        expect(await send("POST", "/api/data/hooked", { title: "keyed" }, keyed("within"))).toMatchObject({ status: 201 });
        expect([await titled("keyed", "hooked"), await titled("with the key")]).toEqual([1, 1]);
    });

    it("a list of statements run as one", async () => {
        const list = (title: string) => backend.driver.admin?.executeSqlTransaction?.([`INSERT INTO notes (id, title) VALUES (gen_random_uuid(), '${title}')`]);
        relay.loseAnswerTo(COMMIT);
        await expect(list("listed")).rejects.toMatchObject({ statusCode: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        relay.loseAnswerTo(/insert into notes/i);
        await expect(list("unlisted")).rejects.toMatchObject({ statusCode: 503, code: "DATABASE_UNAVAILABLE" });
        expect([await titled("listed"), await titled("unlisted")]).toEqual([1, 0]);
    });

    it("lost while reading: the 503 it always was", async () => {
        // Only the request's: the server asks the database things of its own meanwhile.
        relay.loseAnswerTo(/select[^]*notes/i);
        expect(await send("GET", "/api/data/notes")).toMatchObject({ status: 503, code: "DATABASE_UNAVAILABLE" });
    });

    it("lost at the COMMIT of reads from one moment: the same 503", async () => {
        const lost = relay.lost();
        relay.loseAnswerTo(COMMIT);
        expect(await send("GET", "/api/data/notes")).toMatchObject({ status: 503, code: "DATABASE_UNAVAILABLE", retryAfter: "5" });
        expect(relay.lost()).toBe(lost + 1);
    });

    it.each([
        ["its account's COMMIT", "ada@example.com", COMMIT],
        ["its session, a statement that commits by itself", "bob@example.com", /insert into "cora"\."refresh_tokens"/i]
    ])("a sign-up, on %s", async (_name, email, pattern) => {
        relay.loseAnswerTo(pattern);
        expect(await send("POST", "/api/auth/register", { email, password: "Correct-Horse-9" }, {})).toEqual(unknown);
        const { rows } = await admin.query("SELECT 1 FROM cora.users WHERE email = $1", [email]);
        expect(rows).toHaveLength(1);
    });
});
