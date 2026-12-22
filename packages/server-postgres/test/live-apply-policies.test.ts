/**
 * A live schema apply leaves the database, and what the server answers, as a
 * restart from the edited source would.
 *
 * `POST /api/admin/schema/apply` commits the edit, runs its DDL and swaps the
 * served tables. What decides a table's policies is more than its rules: a
 * `tenant` compiles to a restrictive gate, a many-to-many to a junction table
 * with derived policies, and a posture to policies or none. An apply that
 * skips writing them answers `applied: true` over a table that is withheld
 * (503) or, with `rlsRequired: false`, open across tenants.
 *
 * Each case applies an edit through the real boot and driver, records the
 * policies, the row-level security switch and the request role's grants, and
 * what three callers are answered, then starts the server again from a copy of
 * the edited source (a new path, so nothing is read from the module cache) on
 * the same database and compares.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { TablePatch } from "@corabase/types";

import { liveApplyProject, type Answer, type Observed } from "./helpers/live-apply-stand";

const TIMEOUT = 120_000;

const MEMBER_RULES = "[{ operations: [\"select\", \"insert\", \"update\", \"delete\"], access: \"authenticated\" }]";

/** `posts` and `tags`, with what a case varies about `posts`. */
function schemaFiles(posts: { rls?: string; extra?: string } = {}): Record<string, string> {
    return {
        "index.ts": "export { posts } from \"./posts\";\nexport { tags } from \"./tags\";\n",
        "posts.ts": [
            ...(posts.extra?.includes("rel.")
                ? ["import { defineTable, col, rel } from \"@corabase/types\";", "import { tags } from \"./tags\";"]
                : ["import { defineTable, col } from \"@corabase/types\";"]),
            "",
            "export const posts = defineTable(\"posts\", {",
            "    columns: { id: col.serial().primaryKey(), title: col.text(), org_id: col.text().notNull() },",
            ...(posts.extra ? [`    ${posts.extra},`] : []),
            `    rls: ${posts.rls ?? MEMBER_RULES}`,
            "});",
            ""
        ].join("\n"),
        "tags.ts": [
            "import { defineTable, col } from \"@corabase/types\";",
            "",
            "export const tags = defineTable(\"tags\", {",
            "    columns: { id: col.serial().primaryKey(), label: col.text() },",
            "    rls: [{ operation: \"select\", access: \"authenticated\" }]",
            "});",
            ""
        ].join("\n")
    };
}

const TENANT: TablePatch = { op: "setOption", table: "posts", option: "tenant", value: { field: "org_id", from: { claim: "org_id" } } };

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
});

const project = (files: Record<string, string>) => liveApplyProject(files, cleanups);

const firstOf = (text: string): unknown => {
    const row: unknown = JSON.parse(text);
    return Array.isArray(row) ? row[0] : row;
};
const titles = (answer: Answer): unknown[] => (Array.isArray(answer.titles) ? answer.titles.map(firstOf) : [answer.titles]);
const policyNames = (observed: Observed, table: string): string[] =>
    (observed.catalogue as { relname: string; policyname: string | null }[])
        .flatMap(row => (row.relname === table && row.policyname ? [row.policyname] : []));

describe("a live apply writes every policy the edit changes, as a restart would", () => {
    it.each([
        ["the default", undefined],
        ["rlsRequired: false", "rlsRequired: false"]
    ])("adds a tenant: only the caller's organization is served (%s)", async (_name, extra) => {
        const p = await project(schemaFiles({ extra }));
        await p.seed();
        const applied = await p.apply(TENANT);
        const live = await p.observe();
        expect(titles(live.answers.noOrg)).toEqual([]);
        expect(titles(live.answers.orgA)).toEqual(["a"]);
        expect(titles(live.answers.admin)).toEqual(["a", "b"]);
        expect(applied).toMatchObject({ applied: true, policies: { status: "applied", tables: ["posts"] }, serving: { status: "now" } });
        await p.restart();
        expect(await p.observe()).toEqual(live);
    }, TIMEOUT);

    it("changes the claim a tenant is read from", async () => {
        const p = await project(schemaFiles({ extra: "tenant: { field: \"org_id\", from: { claim: \"team\" } }" }));
        await p.seed();
        expect(titles((await p.observe()).answers.orgA)).toEqual([]);
        const applied = await p.apply(TENANT);
        const live = await p.observe();
        expect(titles(live.answers.orgA)).toEqual(["a"]);
        expect(applied.policies).toMatchObject({ status: "applied", tables: ["posts"] });
        await p.restart();
        expect(await p.observe()).toEqual(live);
    }, TIMEOUT);

    it("adds a many-to-many: the junction gets its policies and its grant", async () => {
        const p = await project(schemaFiles());
        await p.seed();
        const applied = await p.apply({ op: "addRelation", table: "posts", name: "tags", relation: { kind: "manyToMany", target: "tags" } });
        await p.db.exec("INSERT INTO posts_tags (post_id, tag_id) SELECT p.id, t.id FROM posts p, tags t WHERE p.title = 'a'");
        const live = await p.observe("?include=tags");
        expect(policyNames(live, "posts_tags").length).toBeGreaterThan(0);
        expect(live.answers.noOrg.status).toBe(200);
        expect(JSON.stringify(live.answers.noOrg)).toContain("urgent");
        expect(applied.policies).toMatchObject({ status: "applied", tables: ["posts"] });
        await p.restart();
        expect(await p.observe("?include=tags")).toEqual(live);
    }, TIMEOUT);

    it("rewrites a junction's policies when the rules they follow change on the other table", async () => {
        const p = await project(schemaFiles({ extra: "relations: { tags: rel.manyToMany(() => tags) }" }));
        await p.seed();
        await p.apply({ op: "setRls", table: "tags", rls: "admin-only" });
        const live = await p.observe("?include=tags");
        await p.restart();
        expect(await p.observe("?include=tags")).toEqual(live);
    }, TIMEOUT);

    it.each(["unmanaged", "external"])("moves a table from \"%s\" to \"admin-only\"", async (posture) => {
        const p = await project(schemaFiles({ rls: JSON.stringify(posture) }));
        // What an external table's owner wrote: Corabase never drops it.
        await p.db.exec("ALTER TABLE posts ENABLE ROW LEVEL SECURITY; CREATE POLICY owned_elsewhere ON posts FOR SELECT USING (org_id = 'org-a');");
        await p.seed();
        const applied = await p.apply({ op: "setRls", table: "posts", rls: "admin-only" });
        const live = await p.observe();
        expect(policyNames(live, "posts")).toEqual(expect.arrayContaining(["owned_elsewhere", "posts_default_admin_read"]));
        expect(titles(live.answers.admin)).toEqual(["a", "b"]);
        expect(titles(live.answers.noOrg)).toEqual(["a"]);
        expect(applied.policies).toMatchObject({ status: "applied", tables: ["posts"] });
        await p.restart();
        expect(await p.observe()).toEqual(live);
    }, TIMEOUT);

    it.each(["unmanaged", "external"] as const)("moves a table to \"%s\": its policies stay, and are not reported as applied", async (posture) => {
        const p = await project(schemaFiles());
        await p.db.exec("CREATE POLICY owned_elsewhere ON posts FOR SELECT USING (org_id = 'org-a');");
        await p.seed();
        const before = await p.observe();
        const applied = await p.apply({ op: "setRls", table: "posts", rls: posture });
        const live = await p.observe();
        expect(live.catalogue).toEqual(before.catalogue);
        expect(applied.applied).toBe(true);
        expect(applied.policies).toBeUndefined();
        await p.restart();
        expect(await p.observe()).toEqual(live);
    }, TIMEOUT);

    it("says so when a policy cannot be created, and serves no row it would keep out", async () => {
        const p = await project(schemaFiles());
        await p.seed();
        const applied = await p.apply({
            op: "setRls", table: "posts",
            rls: [
                { operation: "select", access: "authenticated" },
                { operation: "select", mode: "restrictive", using: "no_such_function(org_id)" }
            ]
        });
        expect(applied.policies).toMatchObject({ status: "failed", tables: ["posts"], error: expect.stringContaining("no_such_function") });
        expect(applied.summary).not.toMatch(/Applied the RLS policies/);
        const live = await p.observe();
        expect(titles(live.answers.noOrg)).not.toContain("a");
        expect(titles(live.answers.noOrg)).not.toContain("b");
    }, TIMEOUT);

    it("names a policy that stays in force when its named rule is removed", async () => {
        const p = await project(schemaFiles({ rls: "[{ name: \"members_read\", operation: \"select\", access: \"authenticated\" }]" }));
        await p.seed();
        const applied = await p.apply({ op: "setRls", table: "posts", rls: "admin-only" });
        const live = await p.observe();
        expect(policyNames(live, "posts")).toContain("members_read");
        expect(applied.classified.changes.map(change => change.detail).join("\n"))
            .toContain("\"members_read\" stays in the database and keeps deciding who reaches the rows, until `cora db push --prune-policies` drops it.");
        await p.restart();
        expect(await p.observe()).toEqual(live);
    }, TIMEOUT);
});
