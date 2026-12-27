/**
 * A `"` inside a name. The generated SQL wrote names between bare quotes, so an
 * adopted column called `size 5"` ended its own name early: `schema.sql` did
 * not parse, and a name with a `;` after the quote ran its rest as SQL.
 */
import fs from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable, rel } from "@corabase/types";

import { RLS_BOOTSTRAP_SQL } from "../src/schema/rls-bootstrap-sql";
import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { setUpdatedAtFunction, triggerStatements } from "../src/schema/plan/updated-at-trigger";
import { introspectAndPlan } from "./helpers/adopted-database";

const HOSTILE = `x" TEXT); CREATE TABLE pwned (id int); --`;

const tablesOf = async (db: PGlite) =>
    (await db.query<{ name: string }>("SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY 1")).rows.map(row => row.name);
const columnsOf = async (db: PGlite, table: string) =>
    (await db.query<{ name: string }>("SELECT column_name AS name FROM information_schema.columns WHERE table_name = $1 ORDER BY ordinal_position", [table])).rows.map(row => row.name);

it("a database made from an adopted schema has its columns, and nothing a name spelled", async () => {
    const adopted = new PGlite();
    const fresh = new PGlite();
    await adopted.exec(`CREATE TABLE parts (id int PRIMARY KEY, "size 5""" text, "${HOSTILE.replace(/"/g, "\"\"")}" text)`);
    const { plan } = await introspectAndPlan(adopted);
    await fresh.exec(RLS_BOOTSTRAP_SQL);
    await fresh.exec(renderPostgresDdl(plan));
    expect(await tablesOf(fresh)).toEqual(["parts"]);
    expect(await columnsOf(fresh, "parts")).toEqual(["id", `size 5"`, HOSTILE]);
    await Promise.all([adopted.close(), fresh.close()]);
});

it("a key, a foreign key, a unique and a stamp's trigger on such columns are made too", async () => {
    const db = new PGlite();
    const owners = defineTable("owners", { columns: { id: col.integer(`own"er`).primaryKey() }, rls: "admin-only" });
    const parts = defineTable("parts", {
        columns: { a: col.integer(`a"`).primaryKey(), b: col.integer(`b"`).primaryKey(), code: col.text(`co"de`).unique(), at: col.timestamp(`a"t`, { withTimezone: true }).onUpdateNow() },
        relations: { owner: rel.belongsTo(() => owners, { localKey: `ow"ner` }) },
        indexes: [{ columns: ["code", "at"], reason: "listing" }],
        rls: "admin-only"
    });
    const plan = planSchema(compileSchema([owners, parts]), { databaseExtensions: [] });
    await db.exec(RLS_BOOTSTRAP_SQL);
    await db.exec(renderPostgresDdl(plan));
    await db.exec(setUpdatedAtFunction());
    for (const statement of plan.tables.flatMap(table => table.triggers).flatMap(triggerStatements)) await db.exec(statement);
    expect((await columnsOf(db, "parts")).sort()).toEqual([`a"`, `a"t`, `b"`, `co"de`, `ow"ner`]);
    const { rows } = await db.query<{ type: string }>("SELECT contype::text AS type FROM pg_constraint WHERE conrelid = 'parts'::regclass AND contype IN ('p', 'f', 'u') ORDER BY 1");
    expect(rows.map(row => row.type)).toEqual(["f", "p", "u"]);
    await db.close();
});

/** The modules under `src/schema` that write SQL the database runs. */
const WRITERS = [
    ...fs.readdirSync(path.join(__dirname, "../src/schema/plan")).filter(name => name.endsWith(".ts")).map(name => `plan/${name}`),
    "generate-postgres-ddl-logic.ts", "table-index.ts", "vector-index.ts", "search-column.ts", "search-too-large.ts", "reconcile-schema.ts",
    "generated-column-conflicts.ts", "classify-change.ts", "undeclarable-constraints.ts", "ensure-policies.ts", "deferred-index-build.ts", "push-index-prebuild.ts", "push-kept-spellings.ts"
];
/**
 * A keyword that takes a name a database may spell with a quote, and the name
 * between bare quotes. A table, a schema and an enum type are not among them:
 * one with a quote in its name is refused before any SQL is written.
 */
const BARE_NAME = /\b(?:COLUMN|CONSTRAINT|POLICY|KEY)(?: IF (?:NOT )?EXISTS)? \(?"\$\{/;

it("no writer of SQL puts a column, a constraint or a policy between bare quotes", () => {
    expect(WRITERS.length).toBeGreaterThan(20);
    const bare = WRITERS.flatMap(name => fs.readFileSync(path.join(__dirname, "../src/schema", name), "utf-8").split("\n")
        .map((line, index) => ({ at: `${name}:${index + 1}`, line: line.trim() }))
        .filter(({ line }) => BARE_NAME.test(line) && !/^(?:\*|\/\/)/.test(line)));
    expect(bare).toEqual([]);
});
