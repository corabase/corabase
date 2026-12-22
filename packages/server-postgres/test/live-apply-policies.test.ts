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
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import type { TablePatch } from "@corabase/types";
import { initializeCorabaseBackend } from "@corabase/server";

import { createPostgresAdapter } from "../src/PostgresAdapter";
import { generateAccessToken } from "../../server/src/auth/jwt";
import type { HonoEnv } from "../../server/src/api/types";
import type { AuthRepository } from "../../server/src/auth/interfaces";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const JWT_SECRET = "live-apply-policies-test-jwt-secret-0123456789";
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

interface Applied {
    applied: boolean;
    policies?: { status: string; tables: string[]; error?: string; message?: string };
    serving?: { status: string };
    classified: { changes: { detail: string }[] };
    summary: string;
}
interface Answer { status: number; titles: string[] | string }
interface Observed { catalogue: unknown[]; grants: unknown[]; answers: Record<string, Answer> }

const cleanups: (() => Promise<void> | void)[] = [];
afterEach(async () => {
    while (cleanups.length > 0) await cleanups.pop()!();
});

/** A project on disk, its database, and the server running it. */
async function project(files: Record<string, string>, prepare?: (db: PGlite) => Promise<void>) {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-apply-policies-")));
    const root = path.join(base, "project");
    const schemaDir = path.join(root, "backend", "schema");
    fs.mkdirSync(schemaDir, { recursive: true });
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(schemaDir, name), text);
    fs.writeFileSync(path.join(root, "corabase.json"), "{}\n");
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: root, stdio: "pipe" });
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");

    const db = new PGlite();
    await db.waitReady;
    await prepare?.(db);

    const boot = async (dir: string) => {
        const app = new Hono<HonoEnv>();
        const backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            schemaDir: dir,
            database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } }),
            cronPersistence: false,
            // No housekeeping beside the requests: PGlite is one connection.
            ownership: { cronScheduler: false },
            auth: { jwtSecret: JWT_SECRET }
        });
        return { app, backend };
    };
    let running = await boot(schemaDir);
    cleanups.push(async () => {
        await running.backend.shutdown(500);
        await db.close();
        fs.rmSync(base, { recursive: true, force: true });
        process.env.NODE_ENV = originalNodeEnv;
    });

    const accounts = running.backend.auth?.authRepository as AuthRepository | undefined;
    if (!accounts) throw new Error("the boot set up no auth repository");
    const signIn = async (name: string, roles: string[], claims?: Record<string, unknown>) => {
        const user = await accounts.createUser({ email: `${name}@live-apply-policies.test`, emailVerified: true });
        await accounts.setUserRoles(user.id, roles);
        return generateAccessToken(user.id, roles, "aal1", claims);
    };
    const callers = {
        admin: await signIn("admin", ["admin"]),
        orgA: await signIn("org-a", [], { org_id: "org-a" }),
        noOrg: await signIn("no-org", [])
    };
    const get = async (token: string, url: string): Promise<Answer> => {
        const res = await running.app.request(url, { headers: { authorization: `Bearer ${token}` } });
        const text = await res.text();
        if (res.status !== 200) {
            const refused: { error?: { code?: string } } = JSON.parse(text);
            return { status: res.status, titles: refused.error?.code ?? text };
        }
        const body: { data: Record<string, unknown>[] } = JSON.parse(text);
        return { status: res.status, titles: body.data.map(row => JSON.stringify([row.title, row.tags])).sort() };
    };

    return {
        db,
        schemaDir,
        async seed() {
            await db.exec("INSERT INTO posts (title, org_id) VALUES ('a', 'org-a'), ('b', 'org-b'); INSERT INTO tags (label) VALUES ('urgent');");
        },
        async apply(...patches: TablePatch[]): Promise<Applied> {
            const res = await running.app.request("/api/admin/schema/apply", {
                method: "POST",
                headers: { authorization: `Bearer ${callers.admin}`, "content-type": "application/json" },
                body: JSON.stringify({ patches })
            });
            const text = await res.text();
            if (res.status !== 200) throw new Error(`apply answered ${res.status}: ${text}`);
            return JSON.parse(text) as Applied;
        },
        async observe(query = ""): Promise<Observed> {
            const catalogue = await db.query(`
                SELECT c.relname, c.relrowsecurity, p.policyname, p.permissive, p.roles::text, p.cmd, p.qual, p.with_check
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                  LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
                 WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1, 3`);
            const grants = await db.query(`
                SELECT c.relname, has_table_privilege('cora_user', c.oid, 'SELECT') AS reads, has_table_privilege('cora_user', c.oid, 'INSERT') AS writes
                  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
                 WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1`);
            const answers: Record<string, Answer> = {};
            for (const [who, token] of Object.entries(callers)) answers[who] = await get(token, `/api/data/posts${query}`);
            return { catalogue: catalogue.rows, grants: grants.rows, answers };
        },
        /** Start again from the edited source, on the same database. */
        async restart() {
            await running.backend.shutdown(500);
            const copy = path.join(base, "restarted");
            fs.cpSync(root, copy, { recursive: true });
            running = await boot(path.join(copy, "backend", "schema"));
        }
    };
}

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
