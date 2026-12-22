/**
 * Boots the project an eval agent wrote, on an in-process Postgres, and talks to it over
 * HTTP the way a client does.
 *
 * Everything a grader asserts goes through the real server: the tables in
 * `project/backend/schema` are compiled, provisioned with their policies, and served by
 * the same boot a deployment runs. A grader therefore says what must be true of the
 * running API and never how the source should look.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { Hono } from "hono";
import { PGlite } from "@electric-sql/pglite";
import { isTableDef, isViewDef, type AnyTableDef, type AnyViewDef, type AuthAdapter } from "@corabase/types";
import { configureJwt, initializeCorabaseBackend } from "@corabase/server";
import type { HonoEnv } from "../../../server/src/api/types";
import { createPostgresAdapter } from "../../src/PostgresAdapter";
import { pgliteNodePg } from "../helpers/spg-b-pglite-node-pg";

export const PROJECT = path.resolve(__dirname, "../../../../project");

export const projectFile = (file: string) => path.join(PROJECT, file);

/** A module of the project; a missing one fails the test with the path it was asked for. */
export function projectModule(file: string): Record<string, unknown> {
    const found = ["", ".ts", ".tsx", "/index.ts"].map(ext => projectFile(file) + ext).find(f => fs.existsSync(f) && fs.statSync(f).isFile());
    if (!found) throw new Error(`The project has no ${file}`);
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require(found);
}

export interface Caller { uid: string; roles?: string[]; isAnonymous?: boolean; claims?: Record<string, unknown> }

/** The caller, carried in the bearer token itself: identity is the fixture here, not the subject. */
const tokenOf = (caller: Caller) => Buffer.from(JSON.stringify(caller)).toString("base64url");

const testAuth: AuthAdapter = {
    id: "harness",
    verifyRequest: async (request: Request) => {
        const token = /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1];
        if (!token) return null;
        const caller: Caller = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
        const roles = caller.roles ?? [];
        return {
            uid: caller.uid, email: `${caller.uid}@example.com`, roles, isAdmin: roles.includes("admin"),
            isAnonymous: caller.isAnonymous === true, claims: caller.claims
        };
    },
    getCapabilities: () => ({
        hasBuiltInAuthRoutes: false, emailPasswordLogin: false, registrationEnabled: false, passwordReset: false,
        adminPasswordReset: false, sessionManagement: false, profileUpdate: false, emailVerification: false,
        magicLink: false, anonymousLogin: false, enabledProviders: []
    })
};

export interface Answer { status: number; body: any; text: string }

export interface Project {
    /** A request as `caller`, or as nobody. A body is sent as JSON unless it is a string or a form. */
    call(caller: Caller | null, method: string, url: string, body?: unknown, headers?: Record<string, string>): Promise<Answer>;
    /** `GET /api/data/<table>` as rows. */
    rows(caller: Caller | null, tableAndQuery: string): Promise<Record<string, any>[]>;
    /** The database as its owner, past every policy: what is really stored. */
    sql<T = Record<string, any>>(text: string, params?: unknown[]): Promise<T[]>;
    backend: Awaited<ReturnType<typeof initializeCorabaseBackend>>;
    close(): Promise<void>;
}

export const ADMIN: Caller = { uid: "root", roles: ["admin"] };

export async function bootProject(options: {
    /** `backend/functions/<name>.ts` files to mount. */
    functions?: string[];
    /** Serve files from a local directory under the project's `backend/storage.ts`. */
    storage?: boolean;
} = {}): Promise<Project> {
    // Signs the tokens that read a private file; the built-in auth would have set it.
    configureJwt({ secret: "harness-secret-harness-secret-harness" });
    const schema = projectModule("backend/schema");
    const tables = Object.values(schema).filter((v): v is AnyTableDef | AnyViewDef => isTableDef(v) || isViewDef(v));
    const functions = Object.fromEntries((options.functions ?? []).map(name => [name, projectModule(`backend/functions/${name}`).default]));
    const hooks = fs.existsSync(projectFile("backend/hooks.ts")) ? projectModule("backend/hooks").hooks : undefined;
    const storageDir = options.storage ? fs.mkdtempSync(path.join(os.tmpdir(), "harness-storage-")) : undefined;

    const db = new PGlite();
    await db.waitReady;
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables,
        ...(schema.defaultRls ? { defaultRls: schema.defaultRls } : {}),
        ...(hooks ? { hooks } : {}),
        ...(options.functions ? { functions } : {}),
        ...(storageDir ? {
            storage: { type: "local", basePath: storageDir },
            storageAuthorize: projectModule("backend/storage").storageAuthorize
        } : {}),
        auth: testAuth,
        // Keeping run history starts a sweep at boot, which here would share the one
        // connection with the first request and could abort its transaction.
        cronPersistence: false,
        database: createPostgresAdapter({ connection: pgliteNodePg(db), rls: { grants: "managed" } })
    } as never);

    const call: Project["call"] = async (caller, method, url, body, headers = {}) => {
        const json = body !== undefined && typeof body !== "string" && !(body instanceof FormData);
        const res = await app.request(url, {
            method,
            headers: {
                ...(caller ? { authorization: `Bearer ${tokenOf(caller)}` } : {}),
                ...(json ? { "content-type": "application/json" } : {}),
                ...headers
            },
            ...(body === undefined ? {} : { body: json ? JSON.stringify(body) : body as string | FormData })
        });
        const text = await res.text();
        // Nothing here should break the server, so say what did where the report shows it.
        if (res.status >= 500) console.error(`${method} ${url}: ${res.status} ${text.slice(0, 1000)}`);
        let parsed: unknown = text;
        try { parsed = JSON.parse(text); } catch { /* not JSON: the text is the body */ }
        return { status: res.status, body: parsed, text };
    };

    return {
        call,
        rows: async (caller, tableAndQuery) => {
            const answer = await call(caller, "GET", `/api/data/${tableAndQuery}`);
            if (answer.status !== 200) throw new Error(`GET ${tableAndQuery}: ${answer.status} ${answer.text.slice(0, 400)}`);
            return answer.body.data;
        },
        sql: async (text, params) => (await db.query(text, params)).rows as never,
        backend,
        close: async () => {
            await backend.shutdown(1_000);
            await db.close();
            if (storageDir) fs.rmSync(storageDir, { recursive: true, force: true });
        }
    };
}
