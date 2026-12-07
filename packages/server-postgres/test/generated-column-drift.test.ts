/**
 * `ADD COLUMN IF NOT EXISTS` is a no-op against a column that is already
 * there, so a `.generatedAlwaysAs()` added to a live column — or removed from
 * one — used to be ignored in silence. Boot now says so, with the statement
 * that resolves it, and changes nothing: replacing a stored column's values is
 * not a thing to do unattended.
 */
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, sql } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { ensureTables, readExistingSchema, planTableSchemaEnsure } from "../src/schema/ensure-tables";
import { generatedColumnDriftMessage } from "../src/schema/column-type-drift";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(text: string, params?: unknown[]) => {
        const result = await db.query<T>(text, params);
        return { rows: result.rows };
    }
});

function orders(generated: boolean) {
    return compileSchema([defineTable("orders", {
        columns: {
            id: col.integer().primaryKey(),
            subtotal: col.numeric(),
            tax: col.numeric(),
            total: generated
                ? col.numeric().generatedAlwaysAs(sql`COALESCE(subtotal, 0) + COALESCE(tax, 0)`)
                : col.numeric()
        },
        rls: "admin-only"
    })]);
}

describe("generated-column drift", () => {
    let db: PGlite;
    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });
    afterEach(async () => {
        await db.close();
    });

    it("reports a stored column now declared generated, and leaves it alone", async () => {
        const client = queryable(db);
        await ensureTables(client, orders(false));
        await db.query("INSERT INTO public.orders (id, subtotal, tax, total) VALUES (1, 10, 2, 99)");

        const plan = planTableSchemaEnsure(orders(true), await readExistingSchema(client, ["public"]));
        expect(plan.generatedColumnDrift).toEqual([expect.objectContaining({
            table: "public.orders", column: "total", declared: "generated", type: "NUMERIC"
        })]);
        expect(plan.statements.join("\n")).not.toMatch(/DROP COLUMN/i);

        const logged: string[] = [];
        await ensureTables(client, orders(true), message => logged.push(message));
        expect(logged.some(message => message.includes("DROP COLUMN \"total\", ADD COLUMN \"total\" NUMERIC GENERATED ALWAYS AS"))).toBe(true);
        // Nothing was converted: the stored value is still there.
        const { rows } = await db.query<{ total: string }>("SELECT total FROM public.orders");
        expect(Number(rows[0].total)).toBe(99);

        // The remedy the warning prints does what it says.
        await db.exec(generatedColumnDriftMessage(plan.generatedColumnDrift![0]).split("\n").slice(-1)[0]);
        const after = await db.query<{ total: string }>("SELECT total FROM public.orders");
        expect(Number(after.rows[0].total)).toBe(12);
        const settled = planTableSchemaEnsure(orders(true), await readExistingSchema(client, ["public"]));
        expect(settled.generatedColumnDrift).toBeUndefined();
    });

    it("reports a generated column now declared ordinary, with DROP EXPRESSION", async () => {
        const client = queryable(db);
        await ensureTables(client, orders(true));

        const plan = planTableSchemaEnsure(orders(false), await readExistingSchema(client, ["public"]));
        expect(plan.generatedColumnDrift).toEqual([expect.objectContaining({ column: "total", declared: "stored" })]);
        const remedy = generatedColumnDriftMessage(plan.generatedColumnDrift![0]);
        expect(remedy).toContain("ALTER COLUMN \"total\" DROP EXPRESSION;");
    });

    it("adds a generated column after the columns it reads, whatever the declaration order", async () => {
        // Boot creates the table and then adds its columns one statement at a
        // time; the expression is resolved when the column is added, so a
        // generated column declared first used to fail with 42703.
        const tables = compileSchema([defineTable("lines", {
            columns: {
                id: col.integer().primaryKey(),
                amount: col.numeric().generatedAlwaysAs(sql`COALESCE(qty, 0) * COALESCE(price, 0)`),
                qty: col.integer(),
                price: col.numeric()
            },
            rls: "admin-only"
        })]);
        const outcome = await ensureTables(queryable(db), tables);
        expect(outcome.failures).toEqual([]);
        await db.exec("INSERT INTO public.lines (id, qty, price) VALUES (1, 3, 2.5)");
        const { rows } = await db.query<{ amount: string }>("SELECT amount FROM public.lines");
        expect(Number(rows[0].amount)).toBe(7.5);
    });

    it("says nothing when the declaration and the database agree", async () => {
        const client = queryable(db);
        await ensureTables(client, orders(true));
        const plan = planTableSchemaEnsure(orders(true), await readExistingSchema(client, ["public"]));
        expect(plan.generatedColumnDrift).toBeUndefined();
    });
});
