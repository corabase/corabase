/**
 * E2E: what a database says when it is up and cannot take the write.
 *
 * Read-only after a failover, out of disk, a lock nobody gave up, a statement
 * it stopped: each is an answer of its own, a 503 since the same request works
 * once the database is itself again. A failover answered every write 409
 * `READ_ONLY_TRANSACTION` and blamed a hook; the other three were a bare 500.
 *
 * Requires Docker.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { createServer } from "node:http";
import pg from "pg";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import type { LegacyCollectionConfig, LegacyPostgresProperties } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter } from "../../src/PostgresAdapter.js";
import { createPostgresDatabaseConnection } from "../../src/connection.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import type { HonoEnv } from "../../../server/src/api/types.js";
import { tablesFrom } from "../helpers/tables.js";

const JWT_SECRET = "database-states-e2e-secret-that-is-long-enough-0123456789";
const SERVICE_KEY = "database-states-e2e-service-key-0123456789abcdef";

const properties: LegacyPostgresProperties = {
    id: { name: "ID", type: "string", isId: "uuid" },
    title: { name: "Title", type: "string" }
};
const notesCollection: LegacyCollectionConfig = { name: "Notes", slug: "notes", table: "notes", properties };
/** Its rows cannot be read without its hook writing. */
const loggedCollection: LegacyCollectionConfig = {
    name: "Logged",
    slug: "logged",
    table: "logged",
    properties,
    callbacks: {
        afterRead: async ({ row, context }) => {
            await context.data.notes.create({ title: "read" });
            return row;
        }
    }
};

/** SQL of the application's own, set once there is a database. */
let runSql: (title: string) => Promise<unknown>;

/** As an application reads it: the database's code, on the error or on what it wraps. */
const sqlStateOf = (error: unknown): unknown =>
    error instanceof Error ? ("code" in error ? error.code : sqlStateOf(error.cause)) : undefined;

/** Writes a note from the hook its title names, through the data API or with SQL of its own. */
const hookedCollection: LegacyCollectionConfig = {
    name: "Hooked",
    slug: "hooked",
    table: "hooked",
    properties,
    callbacks: {
        beforeSave: async ({ values, context }) => {
            const [hook, state] = String(values.title).split(" ");
            if (hook === "before") await context.data.notes.create({ title: state });
            return values;
        },
        afterSave: async ({ values, context }) => {
            const [hook, state] = String(values.title).split(" ");
            if (hook === "after") await context.data.notes.create({ title: state });
            if (hook === "sql") await runSql(state);
            // Its own answer to a transaction undone for another's sake.
            if (hook === "retry") {
                await context.data.notes.create({ title: state }).catch(async (error: unknown) => {
                    if (sqlStateOf(error) !== state) throw error;
                    await context.data.notes.create({ title: `again after ${state}` });
                });
            }
        }
    }
};

describe("a database that is up and cannot take the write", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let connection: ReturnType<typeof createPostgresDatabaseConnection>;
    let backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    const app = new Hono<HonoEnv>();
    const originalNodeEnv = process.env.NODE_ENV;

    async function send(method: string, path: string, body?: unknown, headers: Record<string, string> = { Authorization: `Bearer ${SERVICE_KEY}` }) {
        const response = await app.request(path, {
            method,
            headers: { "Content-Type": "application/json", ...headers },
            ...(body !== undefined && { body: JSON.stringify(body) })
        });
        const text = await response.text();
        const parsed: { error?: { code?: string; message?: string } } = text ? JSON.parse(text) : {};
        return { status: response.status, code: parsed.error?.code, message: parsed.error?.message, retry: response.headers.get("Retry-After") !== null };
    }

    /** A setting of the database's own, on every connection from now on. */
    async function setOnDatabase(setting: string): Promise<void> {
        await admin.query(`ALTER DATABASE ${admin.escapeIdentifier(new URL(container.connectionString).pathname.slice(1))} ${setting}`);
        await admin.query("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = current_database() AND pid <> pg_backend_pid()");
        await new Promise(resolve => setTimeout(resolve, 200));
    }

    beforeAll(async () => {
        process.env.NODE_ENV = "production";
        container = await startPgContainer();
        admin = new pg.Client({ connectionString: container.connectionString });
        await admin.connect();
        connection = createPostgresDatabaseConnection({ connectionString: container.connectionString, poolConfig: { max: 4 }, env: {} });
        runSql = title => connection.db.execute(sql`INSERT INTO notes (title) VALUES (${title})`);
        backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            ...tablesFrom([notesCollection, loggedCollection, hookedCollection]),
            database: createPostgresAdapter({ connection: connection.db, connectionString: container.connectionString }),
            auth: { jwtSecret: JWT_SECRET, serviceKey: SERVICE_KEY, allowRegistration: true }
        });
        expect((await send("POST", "/api/data/notes", { title: "before" })).status).toBe(201);
        await admin.query("INSERT INTO logged (title) VALUES ('one')");
        await admin.query(`
            CREATE FUNCTION fail_as_told() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW.title ~ '^[0-9A-Z]{5}$' THEN
                    RAISE EXCEPTION 'could not extend file "base/1/2": No space left on device' USING ERRCODE = NEW.title;
                END IF;
                RETURN NEW;
            END $$;
            CREATE TRIGGER fail_as_told BEFORE INSERT ON notes FOR EACH ROW EXECUTE FUNCTION fail_as_told();
        `);
    }, 180_000);

    afterEach(async () => {
        await setOnDatabase("RESET default_transaction_read_only");
    });

    afterAll(async () => {
        await backend?.shutdown(1_000).catch(() => {});
        process.env.NODE_ENV = originalNodeEnv;
        _resetCorabaseMock();
        await connection?.pool.end().catch(() => {});
        await admin?.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it("read-only: every write is a 503 that says so, reads are served, and /health carries it as a notice", async () => {
        expect((await backend.healthCheck()).notices).toBeUndefined();
        await setOnDatabase("SET default_transaction_read_only = on");
        const readOnly = { status: 503, code: "DATABASE_READ_ONLY", retry: true, message: expect.stringMatching(/accepts no writes/) };
        const { message, ...rest } = await send("POST", "/api/data/notes", { title: "x" });
        expect({ message, ...rest }).toEqual(readOnly);
        expect(message).not.toMatch(/afterRead/);
        expect(await send("POST", "/api/data/_batch", { operations: [{ op: "create", table: "notes", values: { title: "x" } }] })).toEqual(readOnly);
        expect(await send("POST", "/api/auth/register", { email: "ada@example.com", password: "Correct-Horse-9" }, {})).toEqual(readOnly);
        expect((await send("GET", "/api/data/notes")).status).toBe(200);
        expect(await backend.healthCheck()).toMatchObject({ healthy: true, notices: ["database_read_only"] });
    });

    it("a hook that writes in a read is still the 409 that names it", async () => {
        expect(await send("GET", "/api/data/logged")).toMatchObject({ status: 409, code: "READ_ONLY_TRANSACTION", message: expect.stringMatching(/^An `afterRead` callback/) });
    });

    it.each([
        ["out of disk", "53100", "DATABASE_DISK_FULL"],
        ["a lock not given up in time", "55P03", "DATABASE_LOCK_TIMEOUT"],
        ["a statement stopped for running too long", "57014", "DATABASE_STATEMENT_TIMEOUT"],
        ["a deadlock", "40P01", "DATABASE_DEADLOCK"],
        ["a transaction that cannot be put in order with another", "40001", "DATABASE_SERIALIZATION_FAILURE"]
    ])("%s: a 503 with a code of its own, and nothing of the database's text", async (_name, sqlState, code) => {
        const answer = await send("POST", "/api/data/notes", { title: sqlState });
        expect(answer).toMatchObject({ status: 503, code, retry: true });
        expect(answer.message).not.toMatch(/base\/1\/2|insert into/i);
    });

    it.each(["before", "after", "sql"])("a write a hook makes (%s) and the database cannot take answers the same, not as the hook's refusal", async (hook) => {
        const states = [["57014", 503, "DATABASE_STATEMENT_TIMEOUT"], ["57P01", 503, "DATABASE_UNAVAILABLE"], ["40P01", 503, "DATABASE_DEADLOCK"]] as const;
        for (const [sqlState, status, code] of states) {
            const answer = await send("POST", "/api/data/hooked", { title: `${hook} ${sqlState}` });
            expect(answer).toMatchObject({ status, code });
            expect(answer.code).not.toBe("CALLBACK_REJECTED");
            expect(answer.message).not.toMatch(/base\/1\/2|insert into|params/i);
        }
        expect((await admin.query("SELECT 1 FROM hooked")).rowCount).toBe(0);
    });

    it.each(["40P01", "40001"])("a hook that tries again by itself still reads %s", async (sqlState) => {
        expect((await send("POST", "/api/data/hooked", { title: `retry ${sqlState}` })).status).toBe(201);
        expect((await admin.query("SELECT 1 FROM notes WHERE title = $1", [`again after ${sqlState}`])).rowCount).toBe(1);
        await admin.query("DELETE FROM hooked");
    });

    it("a real deadlock: the batch is undone whole, and good when it is sent again under the same key", async () => {
        const { rows } = await admin.query<{ id: string }>("INSERT INTO notes (title) VALUES ('first'), ('second') RETURNING id");
        const [first, second] = rows.map(row => row.id);
        const batch = {
            operations: [
                { op: "update", table: "notes", id: second, values: { title: "second, by the request" } },
                { op: "update", table: "notes", id: first, values: { title: "first, by the request" } }
            ]
        };
        const headers = { Authorization: `Bearer ${SERVICE_KEY}`, "Idempotency-Key": "deadlocked" };
        const titles = async () => (await admin.query<{ title: string }>("SELECT title FROM notes WHERE id = ANY($1::uuid[]) ORDER BY title", [rows.map(row => row.id)])).rows.map(row => row.title);

        await admin.query("BEGIN");
        await admin.query("UPDATE notes SET title = 'first, by another' WHERE id = $1", [first]);
        const answer = send("POST", "/api/data/_batch", batch, headers);
        await expect.poll(async () => (await admin.query("SELECT 1 FROM pg_locks WHERE NOT granted")).rowCount).toBeGreaterThan(0);
        await admin.query("UPDATE notes SET title = 'second, by another' WHERE id = $1", [second]);
        await admin.query("COMMIT");

        expect(await answer).toMatchObject({ status: 503, code: "DATABASE_DEADLOCK", retry: true });
        expect(await titles()).toEqual(["first, by another", "second, by another"]);
        expect((await send("POST", "/api/data/_batch", batch, headers)).status).toBe(200);
        expect(await titles()).toEqual(["first, by the request", "second, by the request"]);
    });

    it("/health says the disk was full for a while after a write was refused for it", async () => {
        await send("POST", "/api/data/notes", { title: "53100" });
        expect(await backend.healthCheck()).toMatchObject({ healthy: true, notices: ["database_disk_full"] });
    });
});
