/**
 * What Studio's table settings (`PATCH /api/admin/db/tables/:table`) do to a
 * table the project declares in code.
 *
 * The settings are a `cora.table_meta` row, read only where the tables come
 * from the database. A declared table runs on its declaration: no save turns
 * its history off, now or at the next boot. The list the settings are drawn
 * from must therefore say what the declaration says — it answered from the
 * row, so a table declared with `history: true` was shown as keeping none.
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

    it("keeps recording history after any save, and after a restart", async () => {
        for (const meta of [
            // What the Settings tab sends when nothing, or a description, changed.
            { exposed: true },
            { exposed: true, description: "Edited" },
            // What it sends when the switch was flipped.
            { exposed: true, historyEnabled: false }
        ]) {
            const before = await entries();
            await send("PATCH", "/api/admin/db/tables/notes", { schema: "public", meta });
            await send("PATCH", "/api/data/notes/1", { body: JSON.stringify(meta) });
            expect(await entries()).toBe(before + 1);
        }

        await shutdown();
        await boot();
        const before = await entries();
        await send("PATCH", "/api/data/notes/1", { body: "after a restart" });
        expect(await entries()).toBe(before + 1);
    });

    it("still lists the declaration once a row was saved for it", async () => {
        await send("PATCH", "/api/admin/db/tables/notes", { schema: "public", meta: { exposed: false, historyEnabled: false, description: "Edited" } });
        expect(await listed("notes")).toMatchObject({
            declared: true,
            served: true,
            exposed: true,
            meta: { exposed: true, description: "Declared notes", historyEnabled: true, softDeleteColumn: "deleted_at" }
        });
    });
});
