/**
 * What a push removes besides rows is said in words (`schema/plan-removals.ts`).
 * A column's hand-made collation went as `ALTER COLUMN "note" TYPE text`, on a
 * column that was text already.
 */
import { PGlite } from "@electric-sql/pglite";
import { COLUMN_SETTINGS_SQL, describePlanRemovals, type LiveColumnSetting } from "../src/schema/plan-removals";

const NOTE: LiveColumnSetting = { schema: "public", table: "orders", column: "note", default: "'a, b'::text", collation: "\"C\"" };

it("names each DEFAULT, NOT NULL, COLLATE and COMMENT that goes", () => {
    const plan = [
        `ALTER TABLE "public"."orders" ALTER COLUMN "note" DROP NOT NULL, ALTER COLUMN "note" DROP DEFAULT, ALTER COLUMN "note" TYPE text;`,
        `COMMENT ON TABLE "public"."orders" IS NULL;`,
        `COMMENT ON COLUMN "public"."orders"."note" IS '';`
    ].join("\n");
    expect(describePlanRemovals(plan, [NOTE]).map(line => line.split(":")[0])).toEqual([
        "public.orders.note loses its NOT NULL",
        "public.orders.note loses its DEFAULT 'a, b'",
        "public.orders.note loses its COLLATE \"C\"",
        "public.orders loses its COMMENT",
        "public.orders.note loses its COMMENT"
    ]);
});

it("says nothing of a change that removes none", () => {
    const plan = [
        `ALTER TABLE "public"."orders" ALTER COLUMN "note" SET NOT NULL, ALTER COLUMN "note" SET DEFAULT 'DROP DEFAULT', ALTER COLUMN "note" TYPE text COLLATE "C";`,
        `ALTER TABLE "public"."orders" ALTER COLUMN "qty" TYPE bigint;`,
        `COMMENT ON TABLE "public"."orders" IS 'x';`
    ].join("\n");
    expect(describePlanRemovals(plan, [NOTE])).toEqual([]);
});

it("reads the settings from the catalogue", async () => {
    const db = new PGlite();
    await db.exec(`CREATE DOMAIN public.email AS text CHECK (value LIKE '%@%'); CREATE TABLE public.orders (id int, mail public.email, note text COLLATE "C" DEFAULT 'a', plain text, name name)`);
    const { rows } = await db.query<LiveColumnSetting>(COLUMN_SETTINGS_SQL);
    await db.close();
    const orders = { schema: "public", table: "orders" };
    expect(rows.sort((a, b) => a.column.localeCompare(b.column))).toEqual([
        { ...orders, column: "mail", default: null, collation: null, domain: "email" },
        { ...orders, column: "note", default: "'a'::text", collation: "\"C\"", domain: null }
    ]);
    const plan = (type: string) => `ALTER TABLE "public"."orders" ALTER COLUMN "mail" TYPE ${type};`;
    expect(describePlanRemovals(plan("text"), rows).join()).toContain("stops being of the domain email");
    expect(describePlanRemovals(plan(`"public"."email"`), rows)).toEqual([]);
});
