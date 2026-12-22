/**
 * Schema changes Postgres refuses, or applies and leaves broken, while a policy,
 * a view or a sequence is in the picture: through `cora db push` and through
 * `cora db generate` + `cora db migrate`, with the real Atlas.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { CliProjects, type CliProject } from "./cli-project.js";

let projects: CliProjects;
beforeAll(async () => { projects = await CliProjects.start(); }, 60_000);
afterAll(async () => { await projects?.stop(); }, 30_000);

const OWNED = `[{ operation: "all", ownerField: "owner" }]`;
const items = (columns: string, rls = OWNED) => `export const items = defineTable("items", { columns: { ${columns} }, rls: ${rls} });`;
const view = (columns: string, query: string) => `export const seen = defineView("seen", { columns: { id: col.integer().primaryKey(), ${columns} }, query: "${query}" });`;
const ID = "id: col.integer().primaryKey()";

/** The two ways a schema reaches a database. */
const DOORS: [string, (project: CliProject, name: string) => Promise<unknown>][] = [
    ["push", project => project.cora("db", "push", "--allow-destructive")],
    ["migrate", async (project, name) => {
        await project.cora("db", "generate", name);
        await project.cora("db", "migrate");
    }]
];

describe.each(DOORS)("through db %s", (door, apply) => {
    it("drops, then retypes, a column a policy and a view read", async () => {
        const project = await projects.create(`dependents_${door}`);
        const { client } = project;
        project.schema(`${items(`${ID}, owner: col.varchar({ length: 40 }), author: col.text()`)}\n${view("owner: col.text()", "SELECT id, owner FROM items")}`);
        await apply(project, "init");
        await client.query("INSERT INTO items VALUES (1, 'ana', 'ana')");

        project.schema(`${items(`${ID}, owner: col.text(), author: col.text()`)}\n${view("owner: col.text()", "SELECT id, owner FROM items")}`);
        await apply(project, "retype");
        expect((await client.query("SELECT owner FROM seen")).rows).toEqual([{ owner: "ana" }]);

        project.schema(`${items(`${ID}, author: col.text()`, `[{ operation: "all", ownerField: "author" }]`)}\n${view("author: col.text()", "SELECT id, author FROM items")}`);
        await apply(project, "drop");
        expect((await client.query("SELECT author FROM seen")).rows).toEqual([{ author: "ana" }]);
        const { rows } = await client.query("SELECT qual FROM pg_policies WHERE tablename = 'items' AND policyname NOT LIKE '%default_admin%'");
        expect(rows).toHaveLength(1);
        expect(rows[0].qual).toContain("author");
        // Nothing left to do, and the next migration can still be written.
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
        if (door === "migrate") await project.cora("db", "generate", "again");
    });

    it.each([
        ["identity", "id: col.integer().primaryKey().generatedByDefaultAsIdentity()"],
        ["serial", "id: col.serial().primaryKey()"]
    ])("turns an existing integer key into %s that counts on from its rows", async (kind, key) => {
        const project = await projects.create(`sequence_${kind}_${door}`);
        project.schema(items(`${ID}, n: col.integer()`, `"admin-only"`));
        await apply(project, "init");
        await project.client.query("INSERT INTO items SELECT i, i FROM generate_series(1, 7) i");
        project.schema(items(`${key}, n: col.integer()`, `"admin-only"`));
        await apply(project, "key");
        expect((await project.client.query("INSERT INTO items (n) VALUES (0) RETURNING id")).rows).toEqual([{ id: 8 }]);
    });
});

it("stops before it applies anything when somebody else's view reads the column", async () => {
    const project = await projects.create("dependents_foreign");
    project.schema(items(`${ID}, owner: col.text(), note: col.text()`));
    await project.cora("db", "push");
    await project.client.query("CREATE VIEW report AS SELECT owner FROM items");
    project.schema(items(`${ID}, note: col.text(), extra: col.text()`, `"admin-only"`));

    expect(await project.cora("db", "push", "--dry-run")).toContain("The view public.report reads a column this push drops");
    const push = await project.tryCora("db", "push", "--allow-destructive");
    expect(push.exitCode).toBe(1);
    expect(push.output).toContain("The view public.report");
    const { rows } = await project.client.query("SELECT attname FROM pg_attribute WHERE attrelid = 'items'::regclass AND attnum > 0 AND NOT attisdropped ORDER BY attnum");
    expect(rows.map(row => row.attname)).toEqual(["id", "owner", "note"]);
});

it("keeps the UNIQUEs the schema does not state, asks before one it stated goes, and says what else goes", async () => {
    const project = await projects.create("undeclared_unique");
    const { client } = project;
    await client.query(`
        CREATE TABLE items (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, a text COLLATE "C", b text UNIQUE, UNIQUE (a, b), CONSTRAINT one_a UNIQUE (a),
            EXCLUDE USING btree (id WITH =));
        COMMENT ON COLUMN items.a IS 'how many';
    `);
    const report = await project.cora("schema", "introspect", "--no-data-inference");
    for (const said of ["items.items_a_b_key", "items.items_id_excl", "items.id: the key is GENERATED ALWAYS", "items.a: the column is COLLATE", "removes the COMMENT"]) {
        expect(report).toContain(said);
    }
    const uniques = async () => (await client.query("SELECT conname FROM pg_constraint WHERE conrelid = 'items'::regclass AND contype IN ('u', 'x') ORDER BY 1")).rows.map(row => row.conname);

    // Not a word about `a` being unique.
    project.schema(items("id: col.bigint({ mode: \"number\" }).primaryKey().generatedByDefaultAsIdentity(), a: col.text(), b: col.text().unique()", `"admin-only"`));
    const push = await project.cora("db", "push");
    expect(push).toContain(`public.items.a loses its COLLATE "C"`);
    expect(push).toContain("public.items.a loses its COMMENT");
    expect(await uniques()).toEqual(["items_a_b_key", "items_b_key", "items_id_excl", "one_a"]);

    project.schema(items("id: col.bigint({ mode: \"number\" }).primaryKey().generatedByDefaultAsIdentity(), a: col.text(), b: col.text()", `"admin-only"`));
    const refused = await project.tryCora("db", "push");
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain(`loses UNIQUE "items_b_key"`);
    await project.cora("db", "push", "--allow-destructive");
    expect(await uniques()).toEqual(["items_a_b_key", "items_id_excl", "one_a"]);
});

describe("a push that cannot finish", () => {
    const docs = (columns: string, fields: string, rls: string) =>
        `export const docs = defineTable("docs", { columns: { ${ID}, owner: col.text(), ${columns} }, search: { fields: ${fields} }, rls: ${rls} });`;
    const OPEN = `[{ operation: "all", access: "authenticated" }]`;

    it("stops before it applies anything when a search block was edited, and the dry run says so", async () => {
        const project = await projects.create("search_edit");
        const { client } = project;
        const quals = async () => (await client.query("SELECT qual FROM pg_policies WHERE tablename = 'docs' AND policyname NOT LIKE '%default_admin%'")).rows.map(row => row.qual).join();
        project.schema(docs("a: col.text(), b: col.text()", `["a"]`, OPEN));
        await project.cora("db", "push");
        const before = await quals();

        // The block alone: Atlas has nothing to plan, which read as "No changes".
        project.schema(docs("a: col.text(), b: col.text()", `["a", "b"]`, OPEN));
        const dry = await project.cora("db", "push", "--dry-run");
        expect(dry).not.toContain("No changes");
        expect(dry).toContain(`ALTER TABLE "public"."docs" DROP COLUMN "search_vector";`);

        // With a rule tightened beside it: all or nothing.
        project.schema(docs("a: col.text(), b: col.text(), c: col.text()", `["a", "b"]`, OWNED));
        const refused = await project.tryCora("db", "push");
        expect(refused.exitCode).toBe(1);
        expect(refused.output).toContain("None of the planned changes was applied");
        expect(await quals()).toBe(before);
        expect((await client.query("SELECT 1 FROM pg_attribute WHERE attrelid = 'docs'::regclass AND attname = 'c'")).rows).toEqual([]);

        await client.query(`ALTER TABLE "public"."docs" DROP COLUMN "search_vector"`);
        await project.cora("db", "push");
        expect(await quals()).toContain("owner");
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    });

    it("puts a tightened rule in force when a later step fails, and says what stays applied", async () => {
        const project = await projects.create("late_failure");
        const { client } = project;
        project.schema(items(`${ID}, owner: col.text()`, OPEN));
        await project.cora("db", "push");

        fs.mkdirSync(path.join(project.dir, "sql"), { recursive: true });
        fs.writeFileSync(path.join(project.dir, "sql", "010_broken.sql"), "SELECT no_such_function();\n");
        project.schema(items(`${ID}, owner: col.text(), n: col.integer()`));
        const failed = await project.tryCora("db", "push");
        expect(failed.exitCode).toBe(1);
        expect(failed.output).toContain("no_such_function");
        expect(failed.output).toMatch(/What it had already applied stays:[\s\S]*planned statement[\s\S]*policies/);
        const { rows } = await client.query("SELECT qual FROM pg_policies WHERE tablename = 'items' AND policyname NOT LIKE '%default_admin%'");
        expect(rows.map(row => row.qual).join()).toContain("owner");
    });

    it("does not say that nothing was applied after it built an index", async () => {
        const project = await projects.create("prebuilt");
        const authors = `export const authors = defineTable("authors", { columns: { ${ID} }, rls: "admin-only" });`;
        const books = (kind: string, column = "") => `${authors}\nexport const books = defineTable("books", { columns: { ${ID}, s: ${kind}${column} }, relations: { author: rel.belongsTo(() => authors) }, rls: "admin-only" });`;
        project.schema(books("col.text()"));
        await project.cora("db", "push");
        const { rows: [{ name }] } = await project.client.query("SELECT indexname AS name FROM pg_indexes WHERE tablename = 'books' AND indexdef LIKE '%(author_id)%'");
        await project.client.query(`DROP INDEX "${name}"`);
        project.schema(books("col.jsonb()"));
        const failed = await project.tryCora("db", "push");
        expect(failed.exitCode).toBe(1);
        expect(failed.output).not.toContain("nothing in this push was applied");
        expect(failed.output.replace(/\s+/g, " ")).toContain(`What it had already applied stays: the index public.${name}`);
    });
});
