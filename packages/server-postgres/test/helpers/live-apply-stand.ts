/**
 * A project on disk, its databases, and the server running it: a real boot over
 * PGlite whose schema is edited through `POST /api/admin/schema/apply`, and
 * restarted from a copy of the edited source (a new path, so nothing is read
 * from the module cache) on the same databases.
 *
 * What a live apply leaves is compared with what the restart leaves.
 */
import { execFileSync } from "node:child_process";
import { createServer } from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import type { TablePatch } from "@corabase/types";
import { initializeCorabaseBackend } from "@corabase/server";

import { createPostgresAdapter } from "../../src/PostgresAdapter";
import { adapterToBootstrapper } from "../../../server/src/boot/driver";
import { generateAccessToken } from "../../../server/src/auth/jwt";
import type { HonoEnv } from "../../../server/src/api/types";
import type { AuthRepository } from "../../../server/src/auth/interfaces";
import { pgliteNodePg } from "./spg-b-pglite-node-pg";

const JWT_SECRET = "live-apply-policies-test-jwt-secret-0123456789";

export interface Applied {
    applied: boolean;
    applyError?: string;
    policies?: { status: string; tables: string[]; error?: string; message?: string };
    serving?: { status: string; message?: string };
    classified: { changes: { detail: string }[] };
    statements: string[];
    summary: string;
}
export interface Answer { status: number; titles: string[] | string }
export interface Observed { catalogue: unknown[]; grants: unknown[]; answers: Record<string, Answer> }

export interface StandOptions {
    /** Run on the database before the first boot. */
    prepare?: (db: PGlite) => Promise<void>;
    /** Whether the request role is granted the declared tables or the whole schema. */
    grants?: "managed" | "schema";
    /** The key of a second database, for the tables that name it. */
    second?: string;
}

const POLICIES_SQL = `
    SELECT c.relname, c.relrowsecurity, p.policyname, p.permissive, p.roles::text, p.cmd, p.qual, p.with_check
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      LEFT JOIN pg_policies p ON p.schemaname = n.nspname AND p.tablename = c.relname
     WHERE n.nspname = 'public' AND c.relkind = 'r' ORDER BY 1, 3`;

const GRANTS_SQL = `
    SELECT c.relname, has_table_privilege('cora_user', c.oid, 'SELECT') AS reads, has_table_privilege('cora_user', c.oid, 'INSERT') AS writes
      FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v', 'm') ORDER BY 1`;

/** Everything of the project's in `public`: columns, constraints, indexes, triggers and views, one line each. */
const STRUCTURE_SQL = `
    SELECT 'column ' || c.relname || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod)
           || CASE WHEN a.attnotnull THEN ' not null' ELSE '' END || coalesce(' default ' || pg_get_expr(d.adbin, d.adrelid), '') AS line
      FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
     WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'v', 'm') AND a.attnum > 0 AND NOT a.attisdropped
    UNION ALL SELECT 'constraint ' || conrelid::regclass || ' ' || conname || ' ' || pg_get_constraintdef(oid)
      FROM pg_constraint WHERE connamespace = 'public'::regnamespace AND conrelid <> 0
    UNION ALL SELECT 'index ' || indexdef FROM pg_indexes WHERE schemaname = 'public'
    UNION ALL SELECT 'trigger ' || pg_get_triggerdef(t.oid) FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
     WHERE c.relnamespace = 'public'::regnamespace AND NOT t.tgisinternal
    UNION ALL SELECT 'view ' || c.relname || ' ' || pg_get_viewdef(c.oid) || coalesce(c.reloptions::text, '')
      FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('v', 'm')
     ORDER BY 1`;

/** A project from these schema files, booted. `cleanups` gets what ends it. */
export async function liveApplyProject(
    files: Record<string, string>,
    cleanups: (() => Promise<void> | void)[],
    options: StandOptions = {}
) {
    const originalNodeEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "live-apply-")));
    let root = path.join(base, "project");
    const schemaDir = () => path.join(root, "backend", "schema");
    fs.mkdirSync(schemaDir(), { recursive: true });
    const write = (sources: Record<string, string>) => {
        for (const [name, text] of Object.entries(sources)) fs.writeFileSync(path.join(schemaDir(), name), text);
    };
    const git = (...args: string[]) => execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.com", ...args], { cwd: root, stdio: "pipe" });
    write(files);
    fs.writeFileSync(path.join(root, "corabase.json"), "{}\n");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "init");

    const db = new PGlite();
    await db.waitReady;
    await options.prepare?.(db);
    const secondDb = options.second ? new PGlite() : undefined;
    await secondDb?.waitReady;

    const adapterOf = (pglite: PGlite) => createPostgresAdapter({ connection: pgliteNodePg(pglite), rls: { grants: options.grants ?? "managed" } });
    const boot = async (dir: string) => {
        const app = new Hono<HonoEnv>();
        const backend = await initializeCorabaseBackend({
            app,
            server: createServer(),
            schemaDir: dir,
            ...(secondDb && options.second
                ? { bootstrappers: [adapterToBootstrapper(adapterOf(db), "(default)", true), adapterToBootstrapper(adapterOf(secondDb), options.second, false)] }
                : { database: adapterOf(db) }),
            cronPersistence: false,
            // No housekeeping beside the requests: PGlite is one connection.
            ownership: { cronScheduler: false },
            auth: { jwtSecret: JWT_SECRET }
        });
        return { app, backend };
    };
    let running = await boot(schemaDir());
    let restarts = 0;
    cleanups.push(async () => {
        await running.backend.shutdown(500);
        await db.close();
        await secondDb?.close();
        fs.rmSync(base, { recursive: true, force: true });
        process.env.NODE_ENV = originalNodeEnv;
    });

    const accounts = running.backend.auth?.authRepository as AuthRepository | undefined;
    if (!accounts) throw new Error("the boot set up no auth repository");
    const signIn = async (name: string, roles: string[], claims?: Record<string, unknown>) => {
        const user = await accounts.createUser({ email: `${name}@live-apply.test`, emailVerified: true });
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
    const post = async (route: string, body: Record<string, unknown>): Promise<{ status: number; text: string }> => {
        const res = await running.app.request(`/api/admin/schema/${route}`, {
            method: "POST",
            headers: { authorization: `Bearer ${callers.admin}`, "content-type": "application/json" },
            body: JSON.stringify(body)
        });
        return { status: res.status, text: await res.text() };
    };

    return {
        db,
        secondDb,
        async seed() {
            await db.exec("INSERT INTO posts (title, org_id) VALUES ('a', 'org-a'), ('b', 'org-b'); INSERT INTO tags (label) VALUES ('urgent');");
        },
        /** Change the source by hand, beside the running server, and commit it. */
        editByHand(sources: Record<string, string>) {
            write(sources);
            git("add", "-A");
            git("commit", "-qm", "by hand");
        },
        post,
        async apply(...patches: TablePatch[]): Promise<Applied> {
            const { status, text } = await post("apply", { patches });
            if (status !== 200) throw new Error(`apply answered ${status}: ${text}`);
            return JSON.parse(text) as Applied;
        },
        get: (who: keyof typeof callers, url: string) => get(callers[who], url),
        /** The columns, constraints, indexes, triggers and views of a database's `public`. */
        async structure(of: PGlite = db): Promise<string[]> {
            return (await of.query<{ line: string }>(STRUCTURE_SQL)).rows.map(row => row.line);
        },
        async policies(of: PGlite = db): Promise<unknown[]> { return (await of.query(POLICIES_SQL)).rows; },
        async grants(of: PGlite = db): Promise<{ relname: string; reads: boolean; writes: boolean }[]> {
            return (await of.query<{ relname: string; reads: boolean; writes: boolean }>(GRANTS_SQL)).rows;
        },
        async observe(query = ""): Promise<Observed> {
            const answers: Record<string, Answer> = {};
            const catalogue = (await db.query(POLICIES_SQL)).rows;
            const grants = (await db.query(GRANTS_SQL)).rows;
            for (const [who, token] of Object.entries(callers)) answers[who] = await get(token, `/api/data/posts${query}`);
            return { catalogue, grants, answers };
        },
        /** Start again from the edited source, on the same databases. Later edits are of the copy it starts from. */
        async restart() {
            await running.backend.shutdown(500);
            const copy = path.join(base, `restarted-${++restarts}`);
            fs.cpSync(root, copy, { recursive: true });
            root = copy;
            running = await boot(schemaDir());
        }
    };
}
