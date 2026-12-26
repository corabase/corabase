/**
 * A `search` block added to a table too large for the boot to rewrite.
 *
 * The boot's connection allows one statement 30 s. On a table whose rewrite
 * takes longer, every start locked the table for those 30 s, failed, and was
 * started again: a deployment that never came up, on a table nobody could read.
 *
 * The size is a claim in the statistics here (a table of a billion rows), so
 * the answer does not depend on how fast this machine is.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTables } from "../src/schema/ensure-tables";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const columns = { id: col.integer().primaryKey(), title: col.text(), body: col.text() };
const plain = defineTable("articles", { columns, rls: "admin-only" });
const searched = (search: NonNullable<Parameters<typeof defineTable>[1]["search"]> = { fields: ["title", "body"] }) =>
    defineTable("articles", { columns: { ...columns, summary: col.text() }, search, rls: "admin-only" });

describe("a search block on a table too large for the boot", () => {
    let db: PGlite;
    let sent: string[];
    /** Refuses a statement that adds a search column, as Postgres does when its time is up. */
    let timesOut = false;
    beforeEach(async () => {
        db = new PGlite({ extensions: { pg_trgm } });
        await db.waitReady;
        sent = [];
        timesOut = false;
        await db.exec("SET statement_timeout = '30s'");
        await boot(plain);
        await db.exec("INSERT INTO articles SELECT i, 'title ' || i, repeat('words of the body ', 20) FROM generate_series(1, 200) i; ANALYZE articles");
    }, 60_000);
    afterEach(async () => { await db.close(); });

    const boot = async (def: AnyTableDef) => {
        sent = [];
        return ensureTables({
            query: async <T,>(text: string) => {
                sent.push(text);
                if (timesOut && /ADD COLUMN[^;]*GENERATED ALWAYS/.test(text)) {
                    throw Object.assign(new Error("canceling statement due to statement timeout"), { code: "57014" });
                }
                return { rows: (await db.query<T>(text)).rows };
            }
        }, compileSchema([def]), undefined, { databaseExtensions: [], deferIndexBuilds: true });
    };
    const aBillionRows = () => db.exec("UPDATE pg_class SET reltuples = 1e9 * greatest(relpages, 1) WHERE relname = 'articles'");
    const columnNames = async () => (await db.query<{ attname: string }>(
        "SELECT attname FROM pg_attribute WHERE attrelid = 'articles'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum"
    )).rows.map(row => row.attname);
    const rewrites = () => sent.filter(text => /GENERATED ALWAYS/.test(text) && /ALTER TABLE/.test(text));

    it("is left out without locking the table, and everything else is applied", async () => {
        await aBillionRows();
        const outcome = await boot(searched());

        expect(rewrites()).toEqual([]);
        expect(await columnNames()).toEqual(["id", "title", "body", "summary"]);
        expect(outcome.withheldSearch).toEqual([{ slug: "articles", table: "public.articles", columns: ["search_vector"], refused: true, message: expect.stringContaining("`cora db push`") }]);
        // Nothing is left behind that would need the column.
        expect(outcome.actions.filter(action => action.target.includes("search_vector"))).toEqual([]);
        expect(outcome.deferredIndexes).toEqual([]);
        expect(outcome.failures).toEqual([]);
    }, 60_000);

    it("is applied to a table it fits on", async () => {
        const outcome = await boot(searched());
        expect(outcome.withheldSearch).toBeUndefined();
        expect(await columnNames()).toContain("search_vector");
        expect(outcome.deferredIndexes).toHaveLength(1);
    }, 60_000);

    it("is applied to a table of any size where a statement may take as long as it needs", async () => {
        await aBillionRows();
        await db.exec("SET statement_timeout = 0");
        expect((await boot(searched())).withheldSearch).toBeUndefined();
        expect(await columnNames()).toContain("search_vector");
    }, 60_000);

    it("is left out when the time runs out all the same", async () => {
        timesOut = true;
        const outcome = await boot(searched());
        expect(outcome.withheldSearch).toMatchObject([{ slug: "articles", refused: true }]);
        expect(outcome.deferredIndexes).toEqual([]);
    }, 60_000);

    it("keeps a search that is there when only its fuzzy column does not fit", async () => {
        await boot(searched());
        await aBillionRows();
        const outcome = await boot(searched({ fields: ["title", "body"], fuzzy: true }));
        expect(rewrites()).toEqual([]);
        expect(outcome.withheldSearch).toMatchObject([{ slug: "articles", columns: ["search_vector_text"], refused: false }]);
    }, 60_000);
});

describe("a search of that table", () => {
    let stand: PgliteStand;
    // The stand creates no search column, as such a boot leaves it.
    beforeEach(async () => {
        const shelves = defineTable("shelves", {
            columns: { id: col.integer().primaryKey() },
            relations: { articles: rel.hasMany((): AnyTableDef => articles, { foreignKey: "id" }) },
            rls: "admin-only"
        });
        const articles = searched();
        stand = await pgliteStand([articles, shelves], "INSERT INTO articles VALUES (1, 'one', 'a body', NULL); INSERT INTO shelves VALUES (1)");
    }, 60_000);
    afterEach(() => stand.close());

    it("is refused with what to run, on every door, and the table serves", async () => {
        stand.registry.withholdSearch("articles", "Run `cora db push`.");
        for (const path of ["articles?searchString=one", "articles?searchString=one&orderBy=_score:desc", "articles/count?searchString=one",
            "articles/aggregate?select=count()&searchString=one", "shelves/1/articles?searchString=one"]) {
            const { status, body } = await stand.rest(ADMIN, path);
            expect({ path, status, message: body.error?.message }).toEqual({ path, status: 503, message: "Run `cora db push`." });
        }
        expect((await stand.rest(ADMIN, "articles")).body.data).toHaveLength(1);
    }, 60_000);
});
