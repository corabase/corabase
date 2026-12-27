/**
 * A name declared in a table reaches SQL that runs as the owner of the
 * database, and the schema editors take one over the wire. No name may end the
 * quotes, the message or the block it is written into.
 */
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { pg_trgm } from "@electric-sql/pglite/contrib/pg_trgm";
import { unaccent } from "@electric-sql/pglite/contrib/unaccent";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { generatePostgresDdl } from "../src/schema/generate-postgres-ddl-logic";
import { planTableSchemaEnsure, readExistingSchema } from "../src/schema/ensure-tables";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { buildTableSearchColumnSpec, SEARCH_STAMP_PREFIX, searchStampGuards } from "../src/schema/search-column";
import { vectorDimensionGuard } from "../src/schema/vector-index";
import { quoteIdent } from "../src/schema/plan/quote-ident";
import { queryable } from "./helpers/adopted-database";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { vector } = require(path.resolve(__dirname, "../../cli/node_modules/@electric-sql/pglite-pgvector")) as {
    vector: NonNullable<ConstructorParameters<typeof PGlite>[0]> extends infer Options ? Options extends { extensions?: infer E } ? NonNullable<E>[string] : never : never
};

const searched = (column: string) => compileSchema([defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    rls: [{ operation: "select", access: "public" }],
    search: { fields: ["title"], column, fuzzy: true }
})]);

const NAMES = [
    `title" IS NULL; DROP TABLE public.victim; --`,
    `x'; DROP TABLE public.victim; --`,
    `x"); DROP TABLE public.victim; --`,
    `100% "sure"`
];

it.each(NAMES)("a search column called %s is a column, and runs nothing", async name => {
    for (const by of ["boot", "file"]) {
        const db = new PGlite({ extensions: { pg_trgm, unaccent } });
        for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
        await db.exec("CREATE TABLE victim (id int); CREATE TABLE posts (id int PRIMARY KEY, title text)");
        if (by === "boot") {
            for (const { sql } of planTableSchemaEnsure(searched(name), await readExistingSchema(queryable(db), ["public"])).actions) await db.exec(sql);
        } else {
            await db.exec("DROP TABLE posts");
            await db.exec(generatePostgresDdl(searched(name)));
            const spec = buildTableSearchColumnSpec(searched(name)[0].descriptor)!;
            for (const guard of searchStampGuards(spec)) await db.exec(guard);
            await db.exec(`COMMENT ON COLUMN posts.${quoteIdent(name)} IS '${SEARCH_STAMP_PREFIX}older'`);
            await expect(db.exec(searchStampGuards(spec)[0])).rejects.toThrow(`the generated column "${name}" was built`);
        }
        expect((await db.query("SELECT to_regclass('public.victim')::text AS victim")).rows).toEqual([{ victim: "victim" }]);
        expect((await db.query("SELECT attname FROM pg_attribute WHERE attrelid = 'posts'::regclass AND attname = $1", [name])).rows).toHaveLength(1);
        await db.close();
    }
});

it.each(["100%", "maker's", `say "hi"`])("the width guard of a vector column called %s says what is wrong", async column => {
    const db = new PGlite({ extensions: { vector } });
    await db.exec(`CREATE EXTENSION vector; CREATE TABLE docs (id int PRIMARY KEY, ${quoteIdent(column)} vector(2)); INSERT INTO docs VALUES (1, '[1,2]')`);
    const guard = vectorDimensionGuard({ schema: "public", table: "docs", column, dimensions: 3, modifiers: "" } as Parameters<typeof vectorDimensionGuard>[0]);
    await expect(db.exec(guard)).rejects.toThrow(`public.docs."${column}" declares 3 dimensions but the column is vector(2)`);
    await db.exec("DELETE FROM docs");
    await db.exec(guard);
    await db.close();
});

it("a name that would end a generated block is refused", () => {
    expect(() => quoteIdent("x$cora_vector$; DROP TABLE users; --")).toThrow("$cora_");
});
