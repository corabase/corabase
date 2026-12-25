/**
 * `.rollup()` is kept by Postgres triggers on the child table
 * (`src/schema/plan/rollup-trigger.ts`). Pinned here, on PGlite, through the
 * boot-time ensure: the aggregate after an insert, an update, a move to
 * another parent, a delete, a soft delete and a child that starts or stops
 * matching `where`; that it never crosses tenants; that a caller who may not
 * touch the parent still moves it; that a second boot plans nothing; that a
 * rollup declared on a table with rows is backfilled; and that one no longer
 * declared is swept.
 */
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, policy, rel } from "@corabase/types";
import { compileSchema, tableDefsFromDescriptors } from "@corabase/common";
import { ensureTables, readExistingSchema, planTableSchemaEnsure } from "../src/schema/ensure-tables";
import { generatePostgresTriggersDdl } from "../src/schema/generate-postgres-ddl-logic";
import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { generateSchemaModules } from "../src/schema/introspect-db-logic";
import { describeTables } from "../src/schema/introspect-tables";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(sql: string, params?: unknown[]) => {
        const result = await db.query<T>(sql, params);
        return { rows: result.rows };
    }
});

const notCancelled = policy.compare(policy.field("status"), "neq", policy.literal("cancelled"));
const settled = policy.and(notCancelled, policy.or(
    policy.compare(policy.field("paymentStatus"), "eq", policy.literal("paid")),
    policy.compare(policy.field("status"), "eq", policy.literal("delivered"))
));

function shop(withRollups = true, softDelete = true) {
    const customers = defineTable("customers", {
        columns: {
            id: col.integer().primaryKey(),
            name: col.text(),
            ...(withRollups
                ? {
                    orderCount: col.integer().notNull().rollup("orders", { count: true, where: notCancelled }),
                    lifetimeValue: col.numeric().notNull().rollup("orders", { sum: "total", where: settled }),
                    lastOrderAt: col.timestamp({ withTimezone: true }).rollup("orders", { max: "orderedAt" })
                }
                : {})
        },
        relations: { orders: rel.hasMany(() => orders) },
        rls: "admin-only"
    });
    const orders = defineTable("orders", {
        columns: {
            id: col.integer().primaryKey(),
            status: col.text().notNull().default("pending"),
            paymentStatus: col.text().notNull().default("unpaid"),
            total: col.numeric(),
            orderedAt: col.timestamp({ withTimezone: true }),
            deletedAt: col.timestamp({ withTimezone: true }),
            notes: col.text()
        },
        relations: { customer: rel.belongsTo(() => customers) },
        ...(softDelete ? { softDelete: { field: "deletedAt" } } : {}),
        rls: "admin-only"
    });
    return compileSchema([customers, orders]);
}

interface Totals { id: number; order_count: number; lifetime_value: string; last_order_at: string | null }

describe("rollups are kept by the database", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterEach(async () => {
        await db.close();
    });

    const totals = async (): Promise<Record<number, [number, number, string | null]>> => {
        const { rows } = await db.query<Totals>("SELECT id, order_count, lifetime_value, last_order_at FROM public.customers ORDER BY id");
        return Object.fromEntries(rows.map(r => [r.id, [Number(r.order_count), Number(r.lifetime_value), r.last_order_at === null ? null : new Date(r.last_order_at).toISOString()]]));
    };

    it("counts, sums and maxes through insert, update, reparent, filter transitions, soft delete and delete", async () => {
        const outcome = await ensureTables(queryable(db), shop());
        expect(outcome.failures).toEqual([]);
        await db.exec("INSERT INTO public.customers (id, name) VALUES (1, 'a'), (2, 'b')");
        expect(await totals()).toEqual({ 1: [0, 0, null], 2: [0, 0, null] });

        await db.exec(`INSERT INTO public.orders (id, customer_id, total, payment_status, ordered_at) VALUES
            (10, 1, 100, 'paid', '2026-01-01T00:00:00Z'),
            (11, 1, 50, 'unpaid', '2026-02-01T00:00:00Z'),
            (12, 2, 7, 'paid', '2026-03-01T00:00:00Z')`);
        expect(await totals()).toEqual({ 1: [2, 100, "2026-02-01T00:00:00.000Z"], 2: [1, 7, "2026-03-01T00:00:00.000Z"] });

        // An update that changes nothing the rollups read recomputes nothing.
        await db.exec("UPDATE public.orders SET notes = 'x'");
        expect(await totals()).toEqual({ 1: [2, 100, "2026-02-01T00:00:00.000Z"], 2: [1, 7, "2026-03-01T00:00:00.000Z"] });

        // Starts matching `settled`.
        await db.exec("UPDATE public.orders SET status = 'delivered' WHERE id = 11");
        expect((await totals())[1]).toEqual([2, 150, "2026-02-01T00:00:00.000Z"]);

        // Stops matching both filters.
        await db.exec("UPDATE public.orders SET status = 'cancelled' WHERE id = 10");
        expect((await totals())[1]).toEqual([1, 50, "2026-02-01T00:00:00.000Z"]);

        // Moves to the other customer: both are recomputed.
        await db.exec("UPDATE public.orders SET customer_id = 2 WHERE id = 11");
        expect(await totals()).toEqual({ 1: [0, 0, "2026-01-01T00:00:00.000Z"], 2: [2, 57, "2026-03-01T00:00:00.000Z"] });

        // A soft-deleted child stops counting, and counts again when restored.
        await db.exec("UPDATE public.orders SET deleted_at = now() WHERE id = 12");
        expect((await totals())[2]).toEqual([1, 50, "2026-02-01T00:00:00.000Z"]);
        await db.exec("UPDATE public.orders SET deleted_at = NULL WHERE id = 12");
        expect((await totals())[2]).toEqual([2, 57, "2026-03-01T00:00:00.000Z"]);

        await db.exec("DELETE FROM public.orders WHERE customer_id = 2");
        expect(await totals()).toEqual({ 1: [0, 0, "2026-01-01T00:00:00.000Z"], 2: [0, 0, null] });

        await db.exec("DELETE FROM public.orders");
        expect(await totals()).toEqual({ 1: [0, 0, null], 2: [0, 0, null] });
    });

    it("plans nothing on a second boot, backfills a rollup added to a table with rows, and sweeps one removed", async () => {
        const client = queryable(db);
        await ensureTables(client, shop(false));
        await db.exec("INSERT INTO public.customers (id) VALUES (1)");
        await db.exec("INSERT INTO public.orders (id, customer_id, total, payment_status) VALUES (10, 1, 5, 'paid'), (11, 1, 6, 'paid')");

        const added = await ensureTables(client, shop());
        expect(added.failures).toEqual([]);
        expect(added.actions.filter(a => a.kind === "backfill-rollup").map(a => a.target)).toEqual([
            "public.customers.order_count", "public.customers.lifetime_value", "public.customers.last_order_at"
        ]);
        expect((await totals())[1]).toEqual([2, 11, null]);

        const again = planTableSchemaEnsure(shop(), await readExistingSchema(client, ["public"]));
        expect(again.actions).toEqual([]);

        // Removed from the table: its triggers and functions go, the column stays.
        const removed = planTableSchemaEnsure(shop(false), await readExistingSchema(client, ["public"]));
        expect(removed.actions.map(a => a.kind)).toEqual(["drop-rollup"]);
        await ensureTables(client, shop(false));
        const { rows } = await db.query<{ n: number }>(
            "SELECT count(*)::int AS n FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'cora' AND p.proname LIKE 'rollup\\_%'"
        );
        expect(rows[0].n).toBe(0);
        await db.exec("ALTER TABLE public.customers DROP COLUMN order_count");
        await db.exec("INSERT INTO public.orders (id, customer_id) VALUES (12, 1)");
    });

    // 0.43 locked the parent FOR UPDATE and kept the same totals. Recomputing
    // them would lock the child table on the first boot after the upgrade.
    it("replaces the function 0.43 installed without recomputing what it kept", async () => {
        const client = queryable(db);
        await ensureTables(client, shop());
        const { rows } = await db.query<{ name: string; definition: string; comment: string }>(
            "SELECT p.proname AS name, pg_get_functiondef(p.oid) AS definition, obj_description(p.oid, 'pg_proc') AS comment FROM pg_proc p " +
            "JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = 'cora' AND starts_with(p.proname, 'rollup_') ORDER BY 1"
        );
        // The hashes 0.43.1 wrote for these three.
        const hashes: Record<string, string> = {
            rollup_customers_order_count: "95e01ff4e7d8d7c2",
            rollup_customers_lifetime_value: "1dfef56b23b01de9",
            rollup_customers_last_order_at: "946ee20f4c39ff04"
        };
        for (const row of rows) {
            await db.exec(row.definition.replaceAll("FOR NO KEY UPDATE", "FOR UPDATE"));
            const comment = row.comment.replace(/"hash":"[0-9a-f]+"/, `"hash":"${hashes[row.name]}"`);
            await db.exec(`COMMENT ON FUNCTION cora.${row.name}() IS '${comment.replaceAll("'", "''")}'`);
        }

        const upgrade = await ensureTables(client, shop());
        expect(upgrade.failures).toEqual([]);
        expect(new Set(upgrade.actions.map(a => a.kind))).toEqual(new Set(["create-function"]));
        const after = await db.query<{ definition: string }>(
            "SELECT pg_get_functiondef(p.oid) AS definition FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace " +
            "WHERE n.nspname = 'cora' AND starts_with(p.proname, 'rollup_')"
        );
        expect(after.rows).toHaveLength(3);
        for (const row of after.rows) expect(row.definition).toContain("FOR NO KEY UPDATE");
        expect(planTableSchemaEnsure(shop(), await readExistingSchema(client, ["public"])).actions).toEqual([]);
    });

    it("writes the parent for a caller who may only insert the child", async () => {
        await ensureTables(queryable(db), shop());
        await db.exec("INSERT INTO public.customers (id) VALUES (1)");
        await db.exec("CREATE ROLE clerk NOLOGIN");
        await db.exec("GRANT USAGE ON SCHEMA public TO clerk");
        await db.exec("GRANT INSERT, UPDATE, SELECT ON public.orders TO clerk");
        await db.exec("CREATE POLICY clerk_orders ON public.orders FOR ALL TO clerk USING (true) WITH CHECK (true)");
        await db.exec("SET ROLE clerk");
        await db.exec("INSERT INTO public.orders (id, customer_id, total, payment_status) VALUES (10, 1, 9, 'paid')");
        await expect(db.exec("UPDATE public.customers SET name = 'x'")).rejects.toThrow(/permission denied/);
        await db.exec("RESET ROLE");
        expect((await totals())[1]).toEqual([1, 9, null]);
    });

    it("never counts a child towards a parent of another tenant", async () => {
        const accounts = defineTable("accounts", {
            columns: {
                id: col.integer().primaryKey(),
                orgId: col.text().notNull(),
                memberCount: col.integer().notNull().rollup("members", { count: true })
            },
            relations: { members: rel.hasMany(() => members, { foreignKey: "account_id" }) },
            tenant: { field: "orgId", from: { claim: "org_id" } },
            rls: "admin-only"
        });
        const members = defineTable("members", {
            columns: { id: col.integer().primaryKey(), orgId: col.text().notNull() },
            relations: { account: rel.belongsTo(() => accounts) },
            tenant: { field: "orgId", from: { claim: "org_id" } },
            rls: "admin-only"
        });
        await ensureTables(queryable(db), compileSchema([accounts, members]));
        await db.exec("INSERT INTO public.accounts (id, org_id) VALUES (1, 'a')");
        await db.exec("INSERT INTO public.members (id, org_id, account_id) VALUES (1, 'a', 1), (2, 'b', 1)");
        const { rows } = await db.query<{ member_count: number }>("SELECT member_count FROM public.accounts");
        expect(rows).toEqual([{ member_count: 1 }]);
    });

    it("finds the parent by a sourceKey, whether it is given by SQL name or by key", async () => {
        const team = defineTable("team", {
            columns: {
                id: col.integer().primaryKey(),
                // Each stored under the other's key.
                code: col.text("label").notNull().unique(),
                label: col.text("code"),
                motto: col.text("motto_text").unique(),
                byCode: col.integer("by_code").notNull().rollup("coded", { count: true }),
                byMotto: col.integer("by_motto").notNull().rollup("mottoed", { count: true })
            },
            relations: {
                coded: rel.hasMany(() => person, { foreignKey: "team_code", sourceKey: "label" }),
                mottoed: rel.hasMany(() => person, { foreignKey: "team_motto", sourceKey: "motto" })
            },
            rls: "admin-only"
        });
        const person = defineTable("person", {
            columns: { id: col.integer().primaryKey(), teamCode: col.text(), teamMotto: col.text() },
            rls: "admin-only"
        });
        expect((await ensureTables(queryable(db), compileSchema([team, person]))).failures).toEqual([]);
        await db.exec(`
            INSERT INTO team (id, label, code, motto_text) VALUES (1, 'c1', 'c2', 'm1'), (2, 'c2', 'c1', 'm2');
            INSERT INTO person VALUES (1, 'c1', 'm1'), (2, 'c1', 'm2'), (3, 'c2', 'm2');`);
        expect((await db.query("SELECT id, by_code, by_motto FROM team ORDER BY id")).rows)
            .toEqual([{ id: 1, by_code: 2, by_motto: 1 }, { id: 2, by_code: 1, by_motto: 2 }]);
    });

    it("writes the same statements into triggers.sql, which a replay applies cleanly", async () => {
        const ddl = generatePostgresTriggersDdl(shop());
        expect(ddl).toContain("CREATE OR REPLACE FUNCTION cora.rollup_customers_order_count() RETURNS trigger");
        expect(ddl).toContain("SECURITY DEFINER SET search_path = pg_catalog, pg_temp");
        await ensureTables(queryable(db), shop());
        await db.exec(ddl);
        await db.exec(ddl);
        const again = planTableSchemaEnsure(shop(), await readExistingSchema(queryable(db), ["public"]));
        expect(again.actions).toEqual([]);
    });

    it("introspects the `where` by the keys the child gets, not the ones it was declared with", async () => {
        const team = defineTable("team", {
            columns: {
                id: col.integer().primaryKey(),
                adults: col.integer().notNull().rollup("people", { count: true, where: policy.and(
                    policy.compare(policy.field("firstName"), "neq", policy.literal("ghost")), policy.raw("{years} >= 18")
                ) })
            },
            relations: { people: rel.hasMany(() => person) },
            rls: "admin-only"
        });
        const person = defineTable("person", {
            columns: { id: col.integer().primaryKey(), firstName: col.text("first_nm"), years: col.integer("age_y") },
            relations: { team: rel.belongsTo(() => team) },
            rls: "admin-only"
        });
        await ensureTables(queryable(db), compileSchema([team, person]));
        const metadata = await readSchemaMetadata(queryable(db), "public", { forGeneration: true });
        const read = describeTables(metadata, { purpose: "generate" }).tables;
        expect(read.find(table => table.table === "team")?.columns.find(column => column.key === "adults")?.rollup?.where).toEqual(policy.and(
            policy.compare(policy.field("firstNm"), "neq", policy.literal("ghost")), policy.raw("{ageY} >= 18")
        ));
    });

    it("introspects as the rollup, prints `.rollup()`, and leaves its triggers out of the left-behind report", async () => {
        const client = queryable(db);
        // Introspection cannot see a soft-delete column for what it is, so the
        // fixture declares none: the round trip is then exact.
        await ensureTables(client, shop(true, false));
        const metadata = await readSchemaMetadata(client, "public", { forGeneration: true });
        const described = describeTables(metadata, { purpose: "generate" });
        const customers = described.tables.find(t => t.table === "customers");
        expect(customers?.columns.filter(c => c.rollup).map(c => [c.column, c.readOnly, c.rollup])).toEqual([
            ["order_count", true, { relation: "orders", aggregate: "count", where: notCancelled }],
            ["lifetime_value", true, { relation: "orders", aggregate: "sum", field: "total", where: settled }],
            ["last_order_at", true, { relation: "orders", aggregate: "max", field: "orderedAt" }]
        ]);
        expect(described.leftBehind.filter(item => item.name.includes("rollup"))).toEqual([]);

        // Compiled again from what introspection describes, it plans exactly
        // the rollups the database holds.
        const roundTrip = compileSchema(tableDefsFromDescriptors(described.tables));
        const again = planTableSchemaEnsure(roundTrip, await readExistingSchema(client, ["public"]));
        expect(again.actions.filter(a => a.kind.includes("rollup") || a.target.startsWith("cora.rollup"))).toEqual([]);

        const printed = generateSchemaModules({ metadata }).tables.find(t => t.table === "customers")?.schemaModule ?? "";
        expect(printed).toContain("orderCount: col.integer().notNull().rollup(\"orders\", { count: true, where: { kind: \"compare\"");
        expect(printed).toContain("lastOrderAt: col.timestamp({ withTimezone: true }).rollup(\"orders\", { max: \"orderedAt\" })");
        expect(printed).not.toContain(".readOnly()");
    });
});
