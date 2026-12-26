/**
 * Two tables with one SQL name in different schemas.
 *
 * The planner kept its tables by bare name, so the second replaced the first:
 * `public.items` was in no plan, got no table and no policies, and nothing
 * said so — the drift and protection checks read the same plan.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { createServer } from "node:http";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { planSchema } from "../src/schema/plan/plan-schema";
import { renderDrizzleSchema } from "../src/schema/plan/render-drizzle";
import { checkPolicyDrift, formatPolicyDrift } from "../src/security/policy-drift";
import { findServedTableProtection } from "../src/security/served-table-protection";
import { initializeCorabaseBackend, type HonoEnv } from "@corabase/server";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { policyStand, runAs } from "./helpers/policy-stand";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const JWT_SECRET = "same-name-two-schemas-test-jwt-secret-0123456789";

const owners = defineTable("owners", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { items: rel.hasMany(() => items, { foreignKey: "owner_id" }) },
    rls: "admin-only"
});
const items: AnyTableDef = defineTable("items", {
    columns: { id: col.integer().primaryKey(), userId: col.text("user_id"), status: col.enum(["new", "old"]) },
    relations: { owner: rel.belongsTo(() => owners) },
    rls: [{ operation: "select", ownerField: "userId" }]
});
const archived = defineTable("archived_items", {
    schema: "archive",
    table: "items",
    columns: { id: col.integer().primaryKey(), userId: col.text("user_id"), status: col.enum(["gone"]) },
    relations: { owner: rel.belongsTo(() => owners) },
    rls: [{ operation: "select", roles: ["auditor"] }]
});

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

describe.each([
    ["public first", [owners, items, archived]],
    ["public last", [archived, owners, items]]
])("two tables named items, %s", (_order, defs: AnyTableDef[]) => {
    it("are both created, each with its own policies", async () => {
        const stand = await policyStand(defs);
        db = stand.db;
        expect(stand.result).toMatchObject({ failures: [], skipped: [], tablesSecured: 3 });
        await db.exec(`
            INSERT INTO public.items (id, user_id, status) VALUES (1, 'u1', 'new'), (2, 'u2', 'old');
            INSERT INTO archive.items (id, user_id, status) VALUES (3, 'u1', 'gone');
        `);
        const read = async (table: string, roles: string[]) =>
            (await runAs(stand.db, { uid: "u1", roles }, `SELECT id FROM ${table} ORDER BY id`)).map(row => row.id);
        expect(await read("public.items", ["user"])).toEqual([1]);
        expect(await read("archive.items", ["user"])).toEqual([]);
        expect(await read("archive.items", ["auditor"])).toEqual([3]);

        expect((await ensureTablePolicies(stand.connection, stand.compiled)).unchanged).toBe(3);
    }, 60_000);

    it("are both watched: neither loses its policies or its RLS in silence", async () => {
        const stand = await policyStand(defs);
        db = stand.db;
        const client = { query: async <R>(text: string, values?: unknown[]) => ({ rows: (await stand.db.query<R>(text, values)).rows }) };
        expect(formatPolicyDrift(await checkPolicyDrift(client, stand.compiled))).toBe("");
        for (const table of ["public.items", "archive.items"]) {
            await db.exec(`ALTER TABLE ${table} DISABLE ROW LEVEL SECURITY`);
            expect(formatPolicyDrift(await checkPolicyDrift(client, stand.compiled))).toContain(table);
            const { unprotected } = await findServedTableProtection(
                async text => (await stand.db.query<Record<string, unknown>>(text)).rows, stand.compiled);
            expect(unprotected.map(found => found.qualified)).toEqual([table]);
            await db.exec(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY`);
        }
    }, 60_000);

    it("have a variable each in the generated file, and the relations name the right one", () => {
        const plan = planSchema(compileSchema(defs), { databaseExtensions: [] });
        const variables = [...plan.tables, ...plan.enums].map(entry => entry.varName);
        expect(new Set(variables).size).toBe(variables.length);
        expect(plan.tables.map(table => [table.qualified, table.varName]).sort()).toEqual([
            ["archive.items", "archiveItems"], ["public.items", "items"], ["public.owners", "owners"]
        ]);
        expect(plan.relations.filter(relation => relation.tableVar === "owners" && relation.key === "items").map(r => r.targetVar)).toEqual(["items"]);
        expect(plan.relations.filter(relation => relation.tableVar === "archiveItems").map(r => [r.key, r.targetVar])).toEqual([["owner", "owners"]]);
        const file = renderDrizzleSchema(plan);
        for (const variable of variables) expect(file.match(new RegExp(`export const ${variable} =`, "g"))).toHaveLength(1);
    });
});

describe("two declared junctions of one name", () => {
    it("are each the junction of the table beside it", () => {
        const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
        const links = (name: string, schema: string) => defineTable(name, {
            schema, table: "items_tags",
            columns: { item_id: col.integer().primaryKey(), tag_id: col.integer().primaryKey() },
            rls: "admin-only"
        });
        const tagged = defineTable("archived_items", {
            schema: "archive", table: "items",
            columns: { id: col.integer().primaryKey() },
            relations: { tags: rel.manyToMany(() => tags, { through: "items_tags", sourceKey: "item_id", targetKey: "tag_id" }) },
            rls: "admin-only"
        });
        const plan = planSchema(compileSchema([tags, links("items_tags", "public"), links("archived_items_tags", "archive"), tagged]), { databaseExtensions: [] });
        expect(plan.tables.map(table => table.qualified).sort())
            .toEqual(["archive.items", "archive.items_tags", "public.items_tags", "public.tags"]);
        expect(plan.relations.find(relation => relation.key === "tags")?.targetVar).toBe("archiveItemsTags");
    });
});

describe("a server given both", () => {
    it("serves the first and refuses the other, rather than answering one from the other's rows", async () => {
        db = new PGlite();
        await db.waitReady;
        const app = new Hono<HonoEnv>();
        const backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            tables: [owners, items, archived],
            database: createPostgresAdapter({ connection: pgliteNodePg(db) }),
            cronPersistence: false,
            ownership: { cronScheduler: false },
            auth: { jwtSecret: JWT_SECRET, allowRegistration: true }
        });
        try {
            await db.exec(`
                INSERT INTO public.items (id, user_id, status) VALUES (1, 'u1', 'new');
                INSERT INTO archive.items (id, user_id, status) VALUES (3, 'u1', 'gone');
            `);
            const registered = await app.request("/api/auth/register", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ email: "owner@same-name.test", password: "StrongPassword123!" })
            });
            const { tokens }: { tokens: { accessToken: string } } = await registered.json();
            const get = async (slug: string) => {
                const response = await app.request(`/api/data/${slug}`, {
                    headers: { Authorization: `Bearer ${tokens.accessToken}` }
                });
                return { status: response.status, body: await response.json() };
            };
            expect(await get("items")).toMatchObject({ status: 200, body: { data: [{ id: 1 }] } });
            expect(await get("archived_items")).toMatchObject({ status: 503, body: { error: { code: "TABLE_WITHHELD" } } });
        } finally {
            await backend.shutdown(500);
        }
    }, 120_000);
});

describe("one junction name for the links of two tables named alike", () => {
    it("is refused, as for any two links that would share a junction", () => {
        const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
        const withTags = (name: string, schema: string) => defineTable(name, {
            schema, table: "items",
            columns: { id: col.integer().primaryKey() },
            relations: { tags: rel.manyToMany(() => tags, { through: "items_tags", sourceKey: "item_id", targetKey: "tag_id" }) },
            rls: "admin-only"
        });
        const defs = [tags, withTags("items", "public"), withTags("archived_items", "archive")];
        expect(() => planSchema(compileSchema(defs))).toThrow(/items_tags.*archive\.items/s);
    });
});
