/**
 * Who may call each route is what `backend/endpoints.md` says, for every route
 * the server mounts: each is called as nobody, with a revoked key, as a person
 * with no role, with a key holding every scope but the declared one, and with a
 * key holding only that one.
 *
 * A new route fails here until its row in that page's table names a gate, and
 * fails again when it answers to somebody the gate leaves out.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { BUILT_IN_SCOPES, KEY_MANAGEMENT_SCOPES } from "@corabase/types";
import { everySurface, routesOf, type LiveRoute } from "./helpers/every-surface";
import { PASSWORD, SERVICE_KEY, type SurfaceStand } from "./helpers/surface-stand";

const PAGE = path.resolve(__dirname, "../../../website/src/content/docs/docs/backend/endpoints.md");

/** Anyone; a signed-in caller; or a holder of the scopes, the last being what the refusal names. */
type Gate = "open" | "signed-in" | string[];

/** Routes the page leaves out, and gates its one word cannot say. */
const DECLARED_HERE: Record<string, Gate> = {
    // The hosting platform's own doors: its token, or nothing.
    "POST /api/admin/mcp": "signed-in",
    "GET /api/admin/mcp": "signed-in",
    "GET /api/admin/apps/mcp": "signed-in",
    "POST /api/auth/platform-signin": "open",
    "POST /api/auth/platform-revoke": "open",
    // No session to end: the stateless transport's answer to everybody.
    "DELETE /mcp": "open",
    "DELETE /api/admin/mcp": "open",
    "DELETE /api/admin/apps/mcp": "open",
    "GET /.well-known/oauth-protected-resource/mcp": "open",
    // The stand sets `enableSwagger: true`, which is the public document.
    "GET /api/docs": "open",
    "GET /api/swagger": "open",
    // A login in progress is a token of its own, and the first admin is claimed by an account.
    "POST /api/auth/mfa/challenge": "signed-in",
    "POST /api/auth/mfa/challenge/verify": "signed-in",
    "POST /api/admin/bootstrap": "signed-in",
    // Ends the session a caller has, and nothing for one who has none.
    "POST /api/auth/logout": "open",
    // Names the sources and never a file; read before anyone signs in (`backend/storage.md`).
    "GET /api/storage/sources": "open",
    // Shows the page that signs the person in.
    "GET /api/oauth/authorize": "open",
    "POST /api/oauth/authorize/decision": "open",
    "POST /api/oauth/revoke": "open",
    // Applying a plan makes one first, which is a read of the schema.
    "POST /api/admin/schema/apply": ["schema:read", "schema:write"],
    "POST /api/admin/schema/reconcile/apply": ["schema:read", "schema:write"],
    // The function's and the RPC's own `access`; what a key needs is said beside it.
    "ALL /api/functions/:name/*": "open",
    "POST /api/rpc/:name": "open"
};

const spelled = (route: string) => route.replace(/:\w+(\{[^}]*\})?/g, ":x").replace(/\/$/, "");

/** The gate column of every row, by `METHOD /path`. */
function declaredGates(): Map<string, Gate> {
    const gates = new Map<string, Gate>();
    for (const line of fs.readFileSync(PAGE, "utf8").split("\n")) {
        const [, methods = "", paths = "", gate = ""] = line.split(/(?<!\\)\|/).map(cell => cell.trim());
        for (const method of methods.match(/\b(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS|any)\b/g) ?? []) {
            for (const [, at] of paths.matchAll(/`(\/[^`?]*)/g)) {
                if (!gate) continue;
                const scope = gate.match(/^`([a-z]+:[a-z]+)`$/)?.[1];
                gates.set(`${method === "any" ? "ALL" : method} ${spelled(at)}`, scope ? [scope] : /^(none|rate-limited)\b/.test(gate) ? "open" : "signed-in");
            }
        }
    }
    for (const [route, gate] of Object.entries(DECLARED_HERE)) gates.set(spelled(route), gate);
    return gates;
}

/** What a key needs on a route whose gate is the rows' or the files' own rules ("an API key scoped to the operation"). */
function keyScope(method: string, at: string): string | undefined {
    const action = method === "DELETE" || at.endsWith("/bulk/delete") ? "delete"
        : method === "GET" || /\/(query|count)$/.test(at) ? "read" : "write";
    if (/^\/api\/data\/(?!_batch)/.test(at)) return `data:${action}`;
    if (/^\/api\/storage\/tus/.test(at)) return "storage:write";
    if (/^\/api\/storage\/(upload|folder|list|metadata\/|file\/)/.test(at) && !(method === "GET" && /\/file\//.test(at))) return `storage:${action}`;
    return undefined;
}

/** The deprecated paths a surface kept when it moved under `/api/admin`. */
const canonical = (at: string) => at.replace(/^\/api\/(cron|logs|schema-editor)(?=\/|$)/, "/api/admin/$1");

const GRANTABLE = BUILT_IN_SCOPES.filter(scope => !KEY_MANAGEMENT_SCOPES.some(own => own === scope));

/** A request the route reads far enough to judge its caller. */
function requestFor(route: LiveRoute): { url: string; body?: unknown; form?: FormData; headers?: Record<string, string> } {
    const named = `${route.method} ${route.path}`;
    if (named === "POST /api/storage/upload") {
        const form = new FormData();
        form.append("file", new Blob(["x"], { type: "text/plain" }), "a.txt");
        form.append("key", "access/a.txt");
        return { url: route.path, form };
    }
    if (named === "POST /api/storage/folder") return { url: route.path, body: { path: "access/sub" } };
    if (named === "POST /api/storage/tus") {
        return { url: route.path, headers: { "Tus-Resumable": "1.0.0", "Upload-Length": "1", "Upload-Metadata": `key ${btoa("access/t.txt")},filename ${btoa("t.txt")}` } };
    }
    if (named === "POST /api/storage/metadata") return { url: route.path, body: { keys: ["access/a.txt"] } };
    if (named === "POST /api/rpc/:name") return { url: "/api/rpc/book_total", body: {} };
    const url = route.path
        .replace("/api/data/:slug/:id/history", "/api/data/books/1/history")
        .replace(/^(\/api\/admin\/ui-config\/\w+)\/:slug$/, "$1/books")
        .replace(/:uid\b/g, "00000000-0000-4000-8000-0000000000ff")
        .replace(/:id\b/g, "999")
        .replace(/:\w+(\{[^}]*\})?/g, "nope")
        .replace(/\*/g, "nope");
    return { url: url.endsWith("/api/storage/list") ? `${url}?prefix=access/` : url, body: ["GET", "OPTIONS", "ALL"].includes(route.method) ? undefined : {} };
}

describe("who may call each route", () => {
    let stand: SurfaceStand;
    let directory: string;
    let person: string;
    let revoked: string;
    let requests = 0;
    const keys = new Map<string, string>();

    async function call(method: string, url: string, token?: string, { body, form, headers }: Partial<ReturnType<typeof requestFor>> = {}): Promise<Response> {
        requests += 1;
        return stand.app.request(url, {
            method,
            headers: {
                // Each request from an address of its own: a limiter's 429 says nothing about who may call.
                "X-Forwarded-For": `10.0.${Math.floor(requests / 250)}.${(requests % 250) + 1}`,
                ...(token !== undefined && { Authorization: `Bearer ${token}` }),
                ...(body !== undefined && { "Content-Type": "application/json" }),
                ...headers
            },
            body: form ?? (body === undefined ? undefined : JSON.stringify(body))
        });
    }

    async function keyWith(scopes: readonly string[]): Promise<string> {
        const name = [...scopes].sort().join(" ");
        const known = keys.get(name);
        if (known) return known;
        const response = await call("POST", "/api/admin/api-keys", SERVICE_KEY, { body: { name: "access", scopes, rate_limit: 100_000 } });
        const { key } = await response.json() as { key: { id: string; key: string } };
        keys.set(name, key.key);
        return key.key;
    }

    async function register(email: string): Promise<string> {
        const response = await call("POST", "/api/auth/register", undefined, { body: { email, password: PASSWORD }, headers: { "x-corabase-auth-flow": "json" } });
        return (await response.json() as { tokens: { accessToken: string } }).tokens.accessToken;
    }

    /** `401 UNAUTHORIZED`, `403 SCOPE_MISSING users:read`, `200`. */
    async function answer(route: LiveRoute, token?: string): Promise<string> {
        const { url, ...rest } = requestFor(route);
        const response = await call(route.method === "ALL" ? "GET" : route.method, url, token, rest);
        if (!response.headers.get("content-type")?.includes("json")) {
            await response.body?.cancel();
            return String(response.status);
        }
        const { error } = await response.json() as { error?: string | { code?: string; details?: { requiredScope?: string } } };
        const refusal = typeof error === "object" ? [error.code, error.details?.requiredScope?.split(":").slice(0, 2).join(":")] : [error];
        return [response.status, ...refusal].filter(Boolean).join(" ");
    }

    beforeAll(async () => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-access-"));
        stand = await everySurface(directory);
        // The first account is the administrator's.
        await register("first@example.com");
        person = await register("person@example.com");
        revoked = await keyWith([...GRANTABLE]);
        keys.clear();
        const { keys: listed } = await (await call("GET", "/api/admin/api-keys", SERVICE_KEY)).json() as { keys: { id: string }[] };
        for (const { id } of listed) await call("DELETE", `/api/admin/api-keys/${id}`, SERVICE_KEY);
    }, 120_000);

    afterAll(async () => {
        await stand.close();
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it("is what its row in the endpoint index says", async () => {
        const gates = declaredGates();
        const wrong: string[] = [];
        const routes = routesOf(stand.app).filter(route => route.handler);
        expect(routes.length).toBeGreaterThan(250);

        for (const route of routes) {
            const name = `${route.method} ${route.path}`;
            const at = canonical(route.declared.path);
            const gate = gates.get(`${route.declared.method} ${spelled(at)}`) ?? gates.get(`ALL ${spelled(at)}`);
            if (!gate) {
                // A catch-all that only answers 404, for the paths nothing serves.
                if (route.method === "ALL" && /^404/.test(await answer(route, SERVICE_KEY))) continue;
                wrong.push(`${name}: no row in backend/endpoints.md says who may call it`);
                continue;
            }
            const must = (who: string, got: string, expected: boolean) => { if (!expected) wrong.push(`${name} (${String(gate)}): ${who} got ${got}`); };

            const nobody = await answer(route);
            if (gate === "open") {
                must("nobody", nobody, !/^401 UNAUTHORIZED|^403/.test(nobody));
                continue;
            }
            must("nobody", nobody, nobody.startsWith("401"));
            const withRevoked = await answer(route, revoked);
            must("a revoked key", withRevoked, withRevoked.startsWith("401"));

            const own = keyScope(route.method, at);
            const scopes = Array.isArray(gate) ? gate : own ? [own] : undefined;
            if (!scopes) continue;
            const missing = scopes[scopes.length - 1];
            if (Array.isArray(gate)) {
                const asPerson = await answer(route, person);
                must("a person with no role", asPerson, asPerson.startsWith("403"));
            }
            if (!GRANTABLE.some(scope => scope === missing)) {
                // Keys are managed by people: no key may, whatever it holds.
                const everything = await answer(route, await keyWith([...GRANTABLE]));
                must("a key with every scope", everything, everything.startsWith("403"));
                continue;
            }
            const others = await answer(route, await keyWith(GRANTABLE.filter(scope => scope !== missing)));
            must(`a key without ${missing}`, others, others === `403 SCOPE_MISSING ${missing}`);
            const only = await answer(route, await keyWith(scopes));
            must(`a key with ${scopes.join(" and ")}`, only, !/^401|SCOPE_MISSING/.test(only));
        }

        expect(wrong).toEqual([]);
    }, 240_000);
});
