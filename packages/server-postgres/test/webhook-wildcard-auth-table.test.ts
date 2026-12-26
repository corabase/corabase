/**
 * A webhook on `*` leaves the accounts out wherever the project keeps them.
 *
 * `defineAuthTable` puts a users table in `public` unless told otherwise, so
 * the schema says nothing: a webhook on every table sent each account's
 * address, roles and metadata to its receiver.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { col, defineAuthTable, defineTable } from "@corabase/types";
import { initializeCorabaseBackend, _resetCorabaseMock } from "@corabase/server";
import type { HonoEnv } from "../../server/src/api/types";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) await cleanup();
    _resetCorabaseMock();
});

describe("a webhook on every table", () => {
    it.each([[undefined], ["app"]])("does not send the accounts of an auth table in schema %s, unless it names the table", async (schema) => {
        const orders = defineTable("orders", {
            columns: { id: col.text().primaryKey(), total: col.integer() },
            rls: [{ operation: "all", roles: ["admin"] }]
        });
        // The project's own, in Corabase's schema and with a name like the ones older releases gave theirs.
        const shipments = defineTable("shipments", { schema: "cora", columns: { id: col.text().primaryKey() }, rls: [{ operation: "all", roles: ["admin"] }] });
        const notes = defineTable("_auth_log", { columns: { id: col.text().primaryKey() }, rls: [{ operation: "all", roles: ["admin"] }] });
        const members = defineAuthTable("members", {
            ...(schema ? { schema } : {}),
            columns: { id: col.uuid().primaryKey().defaultRandom(), email: col.text().notNull(), roles: col.text().array() },
            rls: [{ operation: "all", roles: ["admin"] }]
        });
        const db = new PGlite();
        await db.waitReady;
        await db.exec(`CREATE SCHEMA cora; CREATE TABLE "public"."orders" ("id" text PRIMARY KEY, "total" int); CREATE TABLE "cora"."shipments" ("id" text PRIMARY KEY); CREATE TABLE "public"."_auth_log" ("id" text PRIMARY KEY);`);
        const app = new Hono<HonoEnv>();
        const backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [orders, shipments, notes, members],
            database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
            auth: { allowRegistration: true, jwtSecret: "webhook-auth-table-test-jwt-secret-32ch!" },
            // The job queue holds the deliveries as rows, so nothing is sent.
            jobs: { enabled: true }
        });
        cleanups.push(async () => {
            await backend.shutdown(1_000);
            await db.close();
        });

        const registered = await app.request("/api/auth/register", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email: "founder@example.com", password: "StrongPassword123!" })
        });
        expect(registered.status).toBe(201);
        const account = await registered.json() as { tokens: { accessToken: string } };
        const send = (method: string, path: string, body?: unknown) => app.request(path, {
            method,
            headers: { "Content-Type": "application/json", Authorization: `Bearer ${account.tokens.accessToken}` },
            ...(body === undefined ? {} : { body: JSON.stringify(body) })
        });
        for (const [name, table] of [["everything", "*"], ["accounts", "members"]] as const) {
            const created = await send("POST", "/api/admin/webhooks", { name, table, events: ["*"], url: "https://example.com/hook" });
            expect(created.status).toBe(201);
        }

        expect((await send("POST", "/api/data/orders", { id: "o1", total: 1 })).status).toBe(201);
        for (const table of ["shipments", "_auth_log"]) expect((await send("POST", `/api/data/${table}`, { id: "x1" })).status).toBe(201);
        const made = await send("POST", "/api/data/members", { email: "member@example.com" });
        expect(made.status).toBe(201);
        // The deliveries are queued after the commit, without holding the answer.
        await new Promise(resolve => setTimeout(resolve, 100));

        const { rows } = await db.query<{ name: string; table: string }>(`
            SELECT DISTINCT w.name, j.payload->'payload'->>'table' AS "table"
              FROM cora.jobs j JOIN cora.webhooks w ON w.id::text = j.payload->>'webhookId'
             ORDER BY 1, 2`);
        expect(rows).toEqual([
            { name: "accounts", table: "members" },
            { name: "everything", table: "_auth_log" },
            { name: "everything", table: "orders" },
            { name: "everything", table: "shipments" }
        ]);
    });
});
