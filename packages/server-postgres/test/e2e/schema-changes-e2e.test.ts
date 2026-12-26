/**
 * Schema changes Postgres refuses, or applies and leaves broken, while a policy,
 * a view or a sequence is in the picture: through `cora db push` and through
 * `cora db generate` + `cora db migrate`, with the real Atlas.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { CliProjects, type CliProject } from "./cli-project.js";
import { PGVECTOR_IMAGE } from "./pg-setup.js";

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

it.each(DOORS)("removes a generated column with the column it reads, through db %s", async (door, apply) => {
    const project = await projects.create(`generated_gone_${door}`);
    const lower = (of: string) => `col.text().generatedAlwaysAs(sql\`lower(${of})\`)`;
    project.schema(items(`${ID}, y: ${lower("b")}, a: col.text(), b: col.varchar({ length: 9 }), x: ${lower("a")}`, `"admin-only"`));
    await apply(project, "init");
    // One goes with a column that is dropped, one with a column that is retyped.
    project.schema(items(`${ID}, b: col.text()`, `"admin-only"`));
    await apply(project, "gone");
    expect((await project.client.query("SELECT string_agg(attname, ',' ORDER BY attname) AS columns FROM pg_attribute WHERE attrelid = 'items'::regclass AND attnum > 0 AND NOT attisdropped")).rows).toEqual([{ columns: "b,id" }]);
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    if (door === "migrate") await project.cora("db", "generate", "again");
});

it.each(DOORS)("adds a label to an enum and uses it at once, through db %s", async (door, apply) => {
    const project = await projects.create(`label_${door}`, { login: `label_${door}_app` });
    const orders = (labels: string, more: string, rls = `"admin-only"`) => items(`${ID}, state: col.enum([${labels}])${more}`, rls);
    project.schema(orders(`"new", "paid"`, `.default("new")`));
    await apply(project, "init");
    await project.client.query("INSERT INTO items (id) VALUES (1)");
    project.schema(orders(`"new", "it's sent", "paid"`, `.default("it's sent"), note: col.text()`,
        `[{ operation: "select", access: "public" }, { operation: "update", using: "state = 'it''s sent'", withCheck: "true" }]`));
    await apply(project, "label");
    await project.client.query("INSERT INTO items (id) VALUES (2)");
    expect((await project.client.query("SELECT id, state::text FROM items ORDER BY items.state")).rows).toEqual([{ id: 1, state: "new" }, { id: 2, state: "it's sent" }]);
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    if (door === "migrate") {
        await project.cora("db", "generate", "again");
        expect((await project.client.query("SELECT count(*)::int AS n FROM cora.atlas_schema_revisions WHERE version ~ '^[0-9]+$'")).rows).toEqual([{ n: 3 }]);
    }
});

it("names a migration older than the first this database ran, which Atlas never runs", async () => {
    const project = await projects.create("migration_older");
    const dir = path.join(project.dir, "drizzle", "migrations");
    const rehash = () => execFileSync(path.join(__dirname, "../../node_modules/.bin/atlas"), ["migrate", "hash", "--dir", "file://drizzle/migrations"], { cwd: project.dir });
    project.schema(items(`${ID}`, `"admin-only"`));
    await project.cora("db", "generate", "init");
    expect(await project.cora("db", "migrate")).not.toContain("not run");
    fs.writeFileSync(path.join(dir, "20200101000000_by_hand.sql"), "CREATE TABLE by_hand (id int);\n");
    rehash();
    const said = await project.cora("db", "migrate");
    expect(said).toMatch(/1 migration was not run.*20200101000000_by_hand\.sql/s);
    // As it says to: under a later version it runs.
    const next = /mv (\S+) (\S+)/.exec(said);
    fs.renameSync(path.join(project.dir, next?.[1] ?? ""), path.join(project.dir, next?.[2] ?? ""));
    rehash();
    expect(await project.cora("db", "migrate")).not.toContain("not run");
    expect((await project.client.query("SELECT to_regclass('by_hand') IS NOT NULL AS made")).rows).toEqual([{ made: true }]);
});

it("names none on a database baselined past them", async () => {
    const project = await projects.create("migration_baselined");
    project.schema(items(`${ID}`, `"admin-only"`));
    await project.cora("db", "generate", "init");
    project.schema(items(`${ID}, note: col.text()`, `"admin-only"`));
    await project.cora("db", "generate", "note");
    await project.cora("db", "push");
    const newest = fs.readdirSync(path.join(project.dir, "drizzle", "migrations")).filter(name => name.endsWith(".sql")).sort().at(-1)?.split("_")[0] ?? "";
    expect(await project.cora("db", "migrate", "--baseline", newest)).not.toContain("not run");
    expect(await project.cora("db", "migrate")).not.toContain("not run");
});

it("says how to have a migration written again that an older release wrote with the label in it", async () => {
    const project = await projects.create("label_older");
    const orders = (labels: string, first: string) => project.schema(items(`${ID}, state: col.enum([${labels}]).default("${first}")`, `"admin-only"`));
    orders(`"new"`, "new");
    await project.cora("db", "generate", "init");
    orders(`"new", "sent"`, "sent");
    await project.cora("db", "generate", "label");
    const dir = path.join(project.dir, "drizzle", "migrations");
    const [labels, rest] = fs.readdirSync(dir).filter(name => name.endsWith(".sql")).sort().slice(1).map(name => path.join(dir, name));
    fs.writeFileSync(rest, fs.readFileSync(labels, "utf-8") + fs.readFileSync(rest, "utf-8"));
    fs.unlinkSync(labels);
    const rehash = () => execFileSync(path.join(__dirname, "../../node_modules/.bin/atlas"), ["migrate", "hash", "--dir", "file://drizzle/migrations"], { cwd: project.dir });
    rehash();
    const failed = await project.tryCora("db", "migrate");
    expect(failed.exitCode).toBe(1);
    expect(failed.output).toContain("it uses a label it adds to");
    expect(failed.output).toContain(`rm drizzle/migrations/${path.basename(rest)}`);
    fs.unlinkSync(rest);
    rehash();
    await project.cora("db", "generate", "label");
    await project.cora("db", "migrate");
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
});

it("says that an added label stays when the rest of the push fails", async () => {
    const project = await projects.create("label_fails");
    project.schema(items(`${ID}, state: col.enum(["new"])`, `"admin-only"`));
    await project.cora("db", "push");
    await project.client.query("INSERT INTO items (id) VALUES (1)");
    project.schema(items(`${ID}, state: col.enum(["new", "sent"]).default("sent"), note: col.text().notNull()`, `"admin-only"`));
    const failed = await project.tryCora("db", "push");
    expect(failed.exitCode).toBe(1);
    expect(failed.output).toContain("rolled back, but for the enum label(s)");
    project.schema(items(`${ID}, state: col.enum(["new", "sent"]).default("sent"), note: col.text()`, `"admin-only"`));
    await project.cora("db", "push");
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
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

it("keeps what the schema does not state, and asks before a UNIQUE it stated goes", async () => {
    const project = await projects.create("undeclared_unique");
    const { client } = project;
    await client.query(`
        CREATE TABLE items (id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, a text COLLATE "C", b text UNIQUE, UNIQUE (a, b), CONSTRAINT one_a UNIQUE (a),
            EXCLUDE USING btree (id WITH =));
        COMMENT ON COLUMN items.a IS 'how many';
    `);
    const report = await project.cora("schema", "introspect", "--no-data-inference");
    for (const said of ["items.items_a_b_key", "items.items_id_excl", "items.id: the column is GENERATED ALWAYS", "items.a: the column is COLLATE", "leaves the COMMENT"]) {
        expect(report).toContain(said);
    }
    const uniques = async () => (await client.query("SELECT conname FROM pg_constraint WHERE conrelid = 'items'::regclass AND contype IN ('u', 'x') ORDER BY 1")).rows.map(row => row.conname);

    // Not a word about `a` being unique.
    project.schema(items("id: col.bigint({ mode: \"number\" }).primaryKey().generatedByDefaultAsIdentity(), a: col.text(), b: col.text().unique()", `"admin-only"`));
    const push = await project.cora("db", "push");
    // Nor of its collation, its comment or the key's ALWAYS: they stay.
    expect(push).not.toContain("loses its");
    expect((await client.query(`SELECT a.attname, a.attidentity, col_description(a.attrelid, a.attnum) AS comment, a.attcollation::regcollation::text AS collation
        FROM pg_attribute a WHERE a.attrelid = 'items'::regclass AND a.attname IN ('id', 'a') ORDER BY 1`)).rows).toEqual([
        { attname: "a", attidentity: "", comment: "how many", collation: "\"C\"" }, { attname: "id", attidentity: "a", comment: null, collation: "-" }
    ]);
    expect(await uniques()).toEqual(["items_a_b_key", "items_b_key", "items_id_excl", "one_a"]);

    project.schema(items("id: col.bigint({ mode: \"number\" }).primaryKey().generatedByDefaultAsIdentity(), a: col.text(), b: col.text()", `"admin-only"`));
    const refused = await project.tryCora("db", "push");
    expect(refused.exitCode).toBe(1);
    expect(refused.output).toContain(`loses UNIQUE "items_b_key"`);
    await project.cora("db", "push", "--allow-destructive");
    expect(await uniques()).toEqual(["items_a_b_key", "items_id_excl", "one_a"]);
});

it("keeps the storage parameters somebody tuned a table and its indexes with", async () => {
    const project = await projects.create("tuned");
    const { client } = project;
    const columns = "id: col.integer().primaryKey(), a: col.text().unique(), b: col.text()";
    const table = (more: string) => `export const items = defineTable("items", { columns: { ${columns}${more} }, indexes: [{ columns: ["b"] }], rls: "admin-only" });`;
    project.schema(table(""));
    await project.cora("db", "push");
    await client.query(`
        ALTER TABLE items SET (fillfactor = 70, autovacuum_vacuum_scale_factor = 0.02, toast.autovacuum_vacuum_threshold = 77);
        CREATE INDEX "by hand" ON items (a, b) WITH (fillfactor = 50);
        DO $$ DECLARE i record; BEGIN
            FOR i IN SELECT indexrelid::regclass AS name FROM pg_index WHERE indrelid = 'items'::regclass LOOP EXECUTE format('ALTER INDEX %s SET (fillfactor = 60)', i.name); END LOOP;
        END $$;
    `);
    const tuned = async () => (await client.query("SELECT c.relname, c.reloptions, i.indexrelid FROM pg_class c LEFT JOIN pg_index i ON i.indexrelid = c.oid WHERE c.oid = 'items'::regclass OR i.indrelid = 'items'::regclass ORDER BY 1")).rows;
    const before = await tuned();
    expect(before).toHaveLength(5);

    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    project.schema(table(", c: col.integer()"));
    await project.cora("db", "push");
    expect(await tuned()).toEqual(before);
    expect((await client.query("SELECT 1 FROM pg_attribute WHERE attrelid = 'items'::regclass AND attname = 'c'")).rows).toHaveLength(1);
});

it("leaves an enum another application's table is of, when the last column of ours goes", async () => {
    const project = await projects.create("shared_enum", { login: "shared_enum_app" });
    project.schema(items(`${ID}, title: col.text(), mood: col.enum(["ok", "bad"])`, `"admin-only"`));
    await project.cora("db", "push");
    const { rows: [{ type }] } = await project.client.query("SELECT atttypid::regtype::text AS type FROM pg_attribute WHERE attrelid = 'items'::regclass AND attname = 'mood'");
    await project.client.query(`CREATE TABLE crm (mood ${type}, moods ${type}[]); INSERT INTO crm VALUES ('ok', '{bad}')`);
    project.schema(items(`${ID}, title: col.text(), note: col.text()`, `"admin-only"`));
    const pushed = await project.cora("db", "push", "--allow-destructive");
    expect(pushed).toContain(`"public"."${type}" stays: crm`);
    expect(pushed).not.toContain("DROP TYPE");
    expect((await project.client.query(`SELECT mood::text, moods::text, (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute
        WHERE attrelid = 'items'::regclass AND attnum > 0 AND NOT attisdropped) AS ours FROM crm`)).rows).toEqual([{ mood: "ok", moods: "{bad}", ours: "id,title,note" }]);
    expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
});

describe("a vector column that is no longer declared", () => {
    let withVector: CliProjects;
    beforeAll(async () => { withVector = await CliProjects.start({ image: PGVECTOR_IMAGE }); }, 60_000);
    afterAll(async () => { await withVector?.stop(); }, 30_000);

    const vectors = (more: string) => items(`${ID}, title: col.text()${more}`, `"admin-only"`);
    const EMBEDDINGS = ", kept: col.vector({ dimensions: 3 }), gone: col.vector({ dimensions: 3 })";
    const state = async ({ client }: CliProject) => (await client.query(`
        SELECT (SELECT string_agg(attname, ',' ORDER BY attnum) FROM pg_attribute WHERE attrelid = 'items'::regclass AND attnum > 0 AND NOT attisdropped) AS columns,
               (SELECT count(*)::int FROM pg_indexes WHERE tablename = 'items' AND indexdef LIKE '%hnsw%') AS ann,
               (SELECT count(*)::int FROM items) AS rows`)).rows[0];

    it.each(DOORS)("goes with the change beside it, through db %s", async (door, apply) => {
        const project = await withVector.create(`vector_gone_${door}`,
            // Making pgvector in the scratch database, for a migration that names it, takes a superuser. A push does not need it.
            door === "push" ? { login: "vector_gone_app" } : {});
        await project.client.query("CREATE EXTENSION vector");
        project.schema(vectors(EMBEDDINGS));
        await apply(project, "init");
        await project.client.query("INSERT INTO items (id, kept, gone) VALUES (1, '[1,2,3]', '[1,2,3]')");
        project.schema(vectors(", kept: col.vector({ dimensions: 3 }), note: col.text()"));
        if (door === "push") {
            const refused = await project.tryCora("db", "push");
            expect(refused.exitCode).toBe(1);
            expect(refused.output).toMatch(/DROP COLUMN "gone"/);
            expect(await project.cora("db", "push", "--dry-run")).toMatch(/DROP COLUMN "gone"/);
        }
        await apply(project, "gone");
        expect(await state(project)).toEqual({ columns: "id,title,kept,note", ann: 1, rows: 1 });
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    });

    it("does not stop the next migration, nor does a column of another of pgvector's types", async () => {
        const project = await withVector.create("vector_again");
        await project.client.query("CREATE EXTENSION vector");
        const half = `, half: col.custom({ dataType: "halfvec(3)" })`;
        project.schema(vectors(EMBEDDINGS + half));
        await project.cora("db", "generate", "init");
        await project.cora("db", "migrate");
        project.schema(vectors(`${EMBEDDINGS}${half}, note: col.text()`));
        await project.cora("db", "generate", "note");
        await project.cora("db", "migrate");
        expect(await state(project)).toMatchObject({ columns: expect.stringContaining("note") });
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    });

    it("and is something else now stops the push, which says how to change it", async () => {
        const project = await withVector.create("vector_retyped");
        await project.client.query("CREATE EXTENSION vector");
        project.schema(vectors(EMBEDDINGS));
        await project.cora("db", "push");
        project.schema(vectors(", kept: col.vector({ dimensions: 3 }), gone: col.text()"));
        const refused = await project.tryCora("db", "push", "--allow-destructive");
        expect(refused.exitCode).toBe(1);
        expect(refused.output).toContain("public.items.gone is a vector in the database");
    });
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

    it("says that an index it built stays, and builds none for a change that cannot be made", async () => {
        const project = await projects.create("prebuilt");
        const authors = `export const authors = defineTable("authors", { columns: { ${ID} }, rls: "admin-only" });`;
        const books = (kind: string, column = "") => `${authors}\nexport const books = defineTable("books", { columns: { ${ID}, s: ${kind}${column} }, relations: { author: rel.belongsTo(() => authors) }, rls: "admin-only" });`;
        project.schema(books("col.text()"));
        await project.cora("db", "push");
        const { rows: [{ name }] } = await project.client.query("SELECT indexname AS name FROM pg_indexes WHERE tablename = 'books' AND indexdef LIKE '%(author_id)%'");
        await project.client.query(`DROP INDEX "${name}"`);
        await project.client.query("INSERT INTO books (id, s) VALUES (1, 'longer than four')");

        // A change no database could make: it stops before anything is built.
        project.schema(books("col.jsonb()"));
        const impossible = await project.tryCora("db", "push");
        expect(impossible.exitCode).toBe(1);
        expect(impossible.output).toContain("none of the planned changes was applied");
        expect(impossible.output).not.toContain("What it had already applied stays");
        expect((await project.client.query("SELECT 1 FROM pg_indexes WHERE indexname = $1", [name])).rows).toEqual([]);

        // One this table's rows refuse, which only the apply can find out.
        project.schema(books("col.varchar({ length: 4 })"));
        const failed = await project.tryCora("db", "push", "--allow-destructive");
        expect(failed.exitCode).toBe(1);
        expect(failed.output).toContain("value too long");
        expect(failed.output).not.toContain("nothing in this push was applied");
        expect(failed.output.replace(/\s+/g, " ")).toContain(`What it had already applied stays: the index public.${name}`);
    });
});

describe("what Atlas has no model of", () => {
    const TYPES = `
        CREATE EXTENSION citext; CREATE SCHEMA ext; CREATE EXTENSION "uuid-ossp" SCHEMA ext; CREATE EXTENSION hstore SCHEMA ext;
        CREATE SCHEMA other; CREATE TYPE other.level AS ENUM ('lo', 'hi'); CREATE TYPE other.unused AS ENUM ('x'); CREATE TABLE other.theirs (id int);
        CREATE DOMAIN email AS citext CHECK (value LIKE '%@%'); CREATE TYPE span AS RANGE (subtype = int4);`;
    const column = (type: string) => `col.custom({ dataType: "${type}" })`;
    const people = (more = "") => items(`${ID}, name: ${column("citext")}, mail: ${column("public.email")}, attrs: ${column("ext.hstore")},
        level: ${column("other.level")}, span: ${column("span")}, token: col.uuid().default(sql\`ext.uuid_generate_v4()\`)${more}`, `"admin-only"`);

    it.each(DOORS)("plans tables with extensions, domains and types of other schemas, through db %s", async (door, apply) => {
        const project = await projects.create(`foreign_types_${door}`);
        const { client } = project;
        await client.query(TYPES);
        project.schema(people());
        await apply(project, "init");
        await client.query("INSERT INTO items (id, name, mail, level) VALUES (1, 'Ana', 'a@b', 'hi')");
        await expect(client.query("INSERT INTO items (id, mail) VALUES (2, 'no')")).rejects.toThrow(/email_check/);

        project.schema(people(", note: col.text()"));
        await apply(project, "more");
        // Dropped with its only use in the file: the live table still has it.
        project.schema(items(`${ID}, name: ${column("citext")}, note: col.text()`, `"admin-only"`));
        await apply(project, "fewer");
        expect((await client.query("SELECT id FROM items WHERE name = 'ANA'")).rows).toEqual([{ id: 1 }]);
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
        const { rows } = await client.query("SELECT to_regclass('other.theirs') IS NOT NULL AND to_regtype('other.level') IS NOT NULL AND to_regtype('ext.hstore') IS NOT NULL AND to_regtype('email') IS NOT NULL AS kept");
        expect(rows).toEqual([{ kept: true }]);
    });

    it("plans beside an enum of another schema named like a column, and takes it up when a column is of it", async () => {
        const project = await projects.create("namesake_enum");
        await project.client.query("CREATE SCHEMA shop; CREATE TYPE shop.status AS ENUM ('x'); CREATE TABLE shop.sales (s shop.status)");
        const orders = (more = "") => items(`${ID}, status: col.text()${more}`, `"admin-only"`);
        project.schema(orders());
        await project.cora("db", "push");
        project.schema(orders(", n: col.integer()"));
        await project.cora("db", "push");
        project.schema(orders(`, n: col.integer(), shop: ${column("shop.status")}`));
        await project.cora("db", "push");
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
        project.schema(orders());
        await project.cora("db", "push", "--allow-destructive");
        const { rows } = await project.client.query("SELECT to_regtype('shop.status') IS NOT NULL AS kept, (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'items'::regclass AND attnum > 0 AND NOT attisdropped) AS columns");
        expect(rows).toEqual([{ kept: true, columns: 2 }]);
    });

    it("pushes what introspect wrote, and leaves the domain, said or not", async () => {
        const project = await projects.create("domain_introspected");
        await project.client.query("CREATE DOMAIN email AS text CHECK (value LIKE '%@%'); CREATE TABLE people (id int PRIMARY KEY, mail email)");
        expect(await project.cora("schema", "introspect", "--no-data-inference")).toContain("of the domain email");
        await project.cora("db", "push");
        expect((await project.client.query("SELECT atttypid::regtype::text AS type FROM pg_attribute WHERE attrelid = 'people'::regclass AND attname = 'mail'")).rows).toEqual([{ type: "email" }]);
        const file = path.join(project.dir, "schema", "people.ts");
        fs.writeFileSync(file, fs.readFileSync(file, "utf-8").replace("mail: col.text()", `mail: ${column("email")}`));
        await project.cora("db", "push");
        expect(await project.cora("db", "push", "--dry-run")).toContain("No changes");
    });

    it("leaves a partitioned table alone, says so, and changes the one beside it", async () => {
        const project = await projects.create("partitioned");
        const { client } = project;
        await client.query(`
            CREATE TABLE events (id bigint, at date NOT NULL, v text, PRIMARY KEY (id, at)) PARTITION BY RANGE (at);
            CREATE TABLE events_2020 PARTITION OF events FOR VALUES FROM ('2020-01-01') TO ('2021-01-01');
            CREATE INDEX events_by_v ON events (v); CREATE TABLE plain (id int PRIMARY KEY)`);
        const output = await project.cora("schema", "introspect", "--no-data-inference");
        expect(output).toContain("PARTITION BY RANGE (at)");
        const file = path.join(project.dir, "schema", "plain.ts");
        fs.writeFileSync(file, fs.readFileSync(file, "utf-8").replace("columns: {", "columns: { note: col.text(),"));
        expect(await project.cora("db", "push", "--dry-run")).toContain("public.events is partitioned");
        expect(await project.cora("db", "push")).toContain("public.events is partitioned");
        const { rows } = await client.query(`
            SELECT (SELECT relkind = 'p' AND relrowsecurity FROM pg_class WHERE oid = 'events'::regclass) AS events,
                   to_regclass('events_by_v') IS NOT NULL AS index,
                   EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = 'plain'::regclass AND attname = 'note') AS plain`);
        expect(rows).toEqual([{ events: true, index: true, plain: true }]);
    });

    it("says which type the scratch database could not be given", async () => {
        const host = await projects.create("types_refused_host");
        // An extension the scratch database's own role may not create.
        await host.client.query("CREATE ROLE planner LOGIN PASSWORD 'planner'");
        await host.client.query("CREATE DATABASE planner OWNER planner");
        const dev = new URL(host.url);
        dev.username = dev.password = dev.pathname = "planner";
        const saved = process.env.CORABASE_ATLAS_DEV_URL;
        process.env.CORABASE_ATLAS_DEV_URL = dev.toString();
        try {
            const project = await projects.create("types_refused");
            await project.client.query("CREATE EXTENSION citext");
            project.schema(items(`${ID}, name: ${column("citext")}`, `"admin-only"`));
            const failed = await project.tryCora("db", "push");
            expect(failed.exitCode).toBe(1);
            expect(failed.output).toMatch(/could not be given[\s\S]*extension citext: /);
        } finally {
            if (saved === undefined) delete process.env.CORABASE_ATLAS_DEV_URL;
            else process.env.CORABASE_ATLAS_DEV_URL = saved;
        }
    });
});
