/**
 * Schema changes Postgres refuses, or applies and leaves broken, while a policy,
 * a view or a sequence is in the picture: through `cora db push` and through
 * `cora db generate` + `cora db migrate`, with the real Atlas.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
