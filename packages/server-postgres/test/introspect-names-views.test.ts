/**
 * `schema introspect` says which views it did not carry over. They were in
 * neither the generated files nor the "Not carried over" list, so the run read
 * as complete while `/api/data/<view>` answered 404.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";

import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { generateSchemaModules } from "../src/schema/introspect-db-logic";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows })
});

describe("the views of an introspected schema", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterEach(async () => {
        await db.close();
    });

    it("are listed as not carried over, with how to serve one", async () => {
        await db.exec(`
            CREATE TABLE public.orders (id integer PRIMARY KEY, total numeric NOT NULL CHECK (total > 0));
            CREATE VIEW public.big_orders AS SELECT * FROM public.orders WHERE total > 100;
            CREATE MATERIALIZED VIEW public.order_totals AS SELECT sum(total) AS total FROM public.orders;
        `);
        const { leftBehind } = generateSchemaModules({
            metadata: await readSchemaMetadata(queryable(db), "public", { forGeneration: true })
        });

        const views = leftBehind.filter(item => item.kind === "view");
        expect(views.map(item => item.name)).toEqual(["big_orders", "order_totals"]);
        expect(views[0].why).toContain("defineView");
        // No SQL: a plain view recreated from a draft would read past the table's policies.
        expect(views.every(item => item.sql === undefined)).toBe(true);

        expect(leftBehind.find(item => item.kind === "check")?.why).toContain("this database keeps enforcing it");
    });
});
