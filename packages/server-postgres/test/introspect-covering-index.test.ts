/**
 * A covering index (`… INCLUDE (slug)`) survives `schema introspect`.
 *
 * The catalogue query built an index's columns from all of `indkey`, which
 * lists the INCLUDE columns after the keys, so `("when" DESC) INCLUDE (slug)`
 * came back as the two-key `[desc("when"), "slug"]` with no `include`. The
 * derived name changed with it, and the next push or boot created a different
 * index and dropped the covering one, with no plan line about INCLUDE. Now the
 * first `indnkeyatts` entries are the keys and the rest the `include`.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";

import { readSchemaMetadata } from "../src/schema/introspect-db-queries";
import { generateSchemaModules } from "../src/schema/introspect-db-logic";
import { readExistingSchema, planTableSchemaEnsure } from "../src/schema/ensure-tables";
import { evaluateSchemaModules } from "./helpers/introspect-generation";

const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => {
        const result = await db.query<T>(statement, values);
        return { rows: result.rows };
    }
});

describe("a covering index read from the catalogue", () => {
    let db: PGlite;

    beforeEach(async () => {
        db = new PGlite();
        await db.waitReady;
    });

    afterEach(async () => {
        await db.close();
    });

    it("keeps its INCLUDE columns out of its keys, and a boot over the pulled table creates no second index", async () => {
        await db.exec(`
            CREATE TABLE public.events (id integer PRIMARY KEY, "when" timestamptz, slug text, note text);
            ALTER TABLE public.events ENABLE ROW LEVEL SECURITY;
            CREATE INDEX events_when_covering ON public.events ("when" DESC) INCLUDE (slug);
        `);

        const pulledMetadata = await readSchemaMetadata(queryable(db), "public", { forGeneration: true });
        const row = pulledMetadata.indexDefinitions?.find(index => index.table_name === "events");
        expect({ keys: row?.column_names, include: row?.include_names }).toEqual({ keys: ["when"], include: ["slug"] });

        const generation = generateSchemaModules({ metadata: pulledMetadata });
        const [pulled] = evaluateSchemaModules(generation.tables.map(table => table.schemaModule));
        expect(pulled.config.indexes).toEqual([
            { columns: [{ column: "when", direction: "desc" }], include: ["slug"], reason: expect.stringContaining("carried over from") }
        ]);

        // The same index under the name Corabase derives, at most: never a second one beside it.
        const again = planTableSchemaEnsure(compileSchema([pulled]), await readExistingSchema(queryable(db), ["public"]));
        expect(again.actions.filter(action => action.kind === "create-index")).toEqual([]);
    });
});
