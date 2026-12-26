/**
 * What Studio's table settings (`PATCH /api/admin/db/tables/:table`) do to a
 * table the project declares in code.
 *
 * The settings are a `cora.table_meta` row, read only where the tables come
 * from the database. A declared table runs on its declaration, so a save is
 * refused with a 409 that names the declaration: it answered 200 and saved a
 * row nothing reads. A row left from before the table was declared changes
 * nothing either, now or at the next boot, and the list the settings are drawn
 * from says what the declaration says. A table the project's code leaves out is
 * not served at all, so its settings are refused too.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable } from "@corabase/types";
import type { HonoEnv } from "../../server/src/api/types";
import { initializeCorabaseBackend } from "@corabase/server";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const JWT_SECRET = "declared-settings-test-jwt-secret-32chars!!";

const notes = defineTable("notes", {
    description: "Declared notes",
    history: true,
    softDelete: { field: "deletedAt" },
    columns: {
        id: col.integer().primaryKey(),
        body: col.text(),
        stamp: col.text().readOnly(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    rls: [{ operations: ["select", "insert", "update", "delete"], access: "public" }]
});

const plain = defineTable("plain", {
    columns: { id: col.integer().primaryKey(), body: col.text() },
    rls: [{ operations: ["select", "insert", "update", "delete"], access: "public" }]
});

interface Listed {
    name: string;
    declared?: boolean;
    exposed: boolean;
    served: boolean;
    meta: Record<string, unknown> | null;
}

describe("the settings of a table declared in code", () => {
    let db: PGlite;
    let app: Hono<HonoEnv>;
    let shutdown: () => Promise<void>;
    let headers: Record<string, string> = {};
    const credentials = { email: "owner@example.com", password: "StrongPassword123!" };

    async function boot(): Promise<void> {
        app = new Hono<HonoEnv>();
        const backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [notes, plain],
            history: true,
            database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
            auth: { allowRegistration: true, jwtSecret: JWT_SECRET }
        });
        shutdown = () => backend.shutdown(1_000);
    }

    async function send(method: string, path: string, body?: unknown): Promise<Response> {
        const res = await app.request(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
        if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
        return res;
    }

    async function entries(): Promise<number> {
        const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM cora.entity_history");
        return rows[0].n;
    }

    async function listed(name: string): Promise<Listed> {
        const { tables } = await (await send("GET", "/api/admin/db/tables")).json() as { tables: Listed[] };
        const table = tables.find(entry => entry.name === name);
        if (!table) throw new Error(`${name} is not listed`);
        return table;
    }

    beforeAll(async () => {
        db = new PGlite();
        await db.waitReady;
        await boot();
        const res = await app.request("/api/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...credentials, displayName: "Owner" })
        });
        const { tokens } = await res.json() as { tokens: { accessToken: string } };
        headers = { "Content-Type": "application/json", Authorization: `Bearer ${tokens.accessToken}` };
        await send("POST", "/api/data/notes", { id: 1, body: "first" });
    });

    afterAll(async () => {
        await shutdown();
        await db.close();
    });

    it("lists what the declaration says, before anything was saved", async () => {
        expect(await listed("notes")).toMatchObject({
            declared: true,
            served: true,
            exposed: true,
            meta: { description: "Declared notes", historyEnabled: true, softDeleteColumn: "deleted_at", readonlyColumns: ["stamp"] }
        });
        expect(await listed("plain")).toMatchObject({ declared: true, meta: { historyEnabled: false, softDeleteColumn: null, readonlyColumns: [] } });
    });

    async function refusal(method: string, path: string, body: unknown): Promise<{ status: number; message: string }> {
        const res = await app.request(path, { method, headers, body: JSON.stringify(body) });
        const { error } = await res.json() as { error: { message: string } };
        return { status: res.status, message: error.message };
    }

    async function savedSettings(): Promise<number> {
        const { rows } = await db.query<{ n: number }>("SELECT count(*)::int AS n FROM cora.table_meta");
        return rows[0].n;
    }

    it("refuses to save settings for it, and names its declaration", async () => {
        for (const meta of [{ exposed: true }, { description: "Edited" }, { historyEnabled: false }]) {
            const { status, message } = await refusal("PATCH", "/api/admin/db/tables/notes", { schema: "public", meta });
            expect(status).toBe(409);
            expect(message).toContain("defineTable(\"notes\", …) in backend/schema");
        }
        expect((await refusal("PATCH", "/api/admin/db/tables/notes", { meta: { exposed: false }, dryRun: true })).status).toBe(409);
        expect(await savedSettings()).toBe(0);
    });

    it("runs none of a request it refuses", async () => {
        const rls = async () => (await db.query<{ on: boolean }>("SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.notes'::regclass")).rows[0].on;
        expect(await rls()).toBe(true);
        expect((await refusal("PATCH", "/api/admin/db/tables/notes", { rlsEnabled: false, meta: { exposed: true } })).status).toBe(409);
        expect(await rls()).toBe(true);
    });

    it("refuses them through a create and a rename as well", async () => {
        const columns = [{ name: "id", type: "integer", primaryKey: true }];
        expect((await refusal("POST", "/api/admin/db/tables", { name: "notes", columns, meta: { slug: "n" } })).message).toContain("defineTable(\"notes\", …)");
        await send("POST", "/api/admin/db/tables", { name: "scratch", columns });
        expect((await refusal("PATCH", "/api/admin/db/tables/scratch", { renameTo: "plain", meta: { exposed: true } })).status).toBe(409);
    });

    it("refuses those of a table no code declares, which nothing serves", async () => {
        const columns = [{ name: "id", type: "integer", primaryKey: true }];
        const saves: [string, string, Record<string, unknown>][] = [
            ["PATCH", "/api/admin/db/tables/scratch", { rlsEnabled: false, meta: { exposed: true } }],
            ["POST", "/api/admin/db/tables", { name: "draft", columns, meta: { description: "Mine" } }]
        ];
        for (const [method, path, body] of saves) {
            const { status, message } = await refusal(method, path, body);
            expect(status).toBe(409);
            expect(message).toContain("is not declared in backend/schema");
        }
        expect(await savedSettings()).toBe(0);
        const { rows } = await db.query<{ table: string, rls: boolean }>(
            "SELECT relname AS table, relrowsecurity AS rls FROM pg_class WHERE relname IN ('scratch', 'draft')");
        expect(rows).toEqual([{ table: "scratch", rls: true }]);

        // Nor is a row left from before the project declared its tables shown as in force.
        await db.query("INSERT INTO cora.table_meta (schema_name, table_name, exposed, description) VALUES ('public', 'scratch', true, 'Old')");
        expect(await listed("scratch")).toMatchObject({ declared: false, served: false, exposed: false, meta: null });
    });

    it("keeps recording history over a row saved before it was declared, and after a restart", async () => {
        await db.query("INSERT INTO cora.table_meta (schema_name, table_name, exposed, history_enabled, description) VALUES ('public', 'notes', false, false, 'Edited')");
        for (const restart of [false, true]) {
            if (restart) {
                await shutdown();
                await boot();
            }
            const before = await entries();
            await send("PATCH", "/api/data/notes/1", { body: `restarted: ${restart}` });
            expect(await entries()).toBe(before + 1);
        }
    });

    it("lists the declaration, whatever that row says", async () => {
        expect(await listed("notes")).toMatchObject({
            declared: true,
            served: true,
            exposed: true,
            meta: { exposed: true, description: "Declared notes", historyEnabled: true, softDeleteColumn: "deleted_at" }
        });
    });
});
