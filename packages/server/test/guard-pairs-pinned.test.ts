/**
 * The auth guards from `@corabase/server` and from
 * `@corabase/server/functions`, pinned (API lock 1.0, WP5).
 *
 * They were two implementations, pinned here first; now both entries export
 * one (`src/functions/guards.ts`). On a route no auth middleware resolved, the
 * guards verify the bearer token with the verifier the server installs
 * (`installCallerVerifier`), and answer 500 `AUTH_MIDDLEWARE_MISSING` only
 * where nothing could verify one (`guard-no-verifier.test.ts`). Rows the
 * merge changed say what they answered before.
 *
 * Every pair is driven through the same requests on two mounts:
 *
 * - a plain Hono app with nothing in front of the guard (a route the author
 *   mounts on their own server), and
 * - a function served by a backend's functions router, whose auth middleware
 *   resolves the caller before any handler runs.
 *
 * The requests: no token, a bad token, a valid token, an identity a prior
 * middleware already resolved (as `queryTokenAuth` or an API-key pre-auth
 * would), and an identity resolved as anonymous (the `driver` set, no `user`).
 *
 * Each row asserts the status and the error code, nothing else: those are
 * what a caller branches on.
 */
import { afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { randomUUID } from "node:crypto";
import { Hono, type MiddlewareHandler } from "hono";
import { EMPTY_ACCESS_MODEL, scopesForRoles, type DataDriver } from "@corabase/types";
import type { LegacyAuthCollectionConfig, LegacyCollectionConfig } from "@corabase/common/migrate";
import {
    createCorabaseBackend,
    requireAuth as rootRequireAuth,
    requireAdmin as rootRequireAdmin,
    requireScope as rootRequireScope,
    hasScope as rootHasScope,
    type HonoEnv,
    type CorabaseBackend
} from "../src/index";
import {
    defineFunction,
    requireAuth as fnRequireAuth,
    requireAdmin as fnRequireAdmin,
    requireScope as fnRequireScope,
    hasScope as fnHasScope,
    getScopes
} from "../src/functions";
import { configureJwt, generateAccessToken } from "../src/auth/jwt";
import { _resetCorabaseMock } from "../src/singleton";
import { MemoryAuthStore } from "./helpers/memory-auth-store";
import { fakeBootstrapper, fakeDataDriver, fakeRealtimeProvider } from "./helpers/server-b-fakes";
import { tablesFrom } from "./helpers/tables";

type Request = "none" | "bad" | "valid-admin" | "valid-editor" | "resolved-admin" | "resolved-editor" | "resolved-anonymous";
type Outcome = [status: number, code?: string];

const SCOPE = "users:read";

type GuardName = "requireAuth" | "requireAdmin" | "requireScope";
const GUARDS: Record<GuardName, { root: () => MiddlewareHandler<HonoEnv>; fn: () => MiddlewareHandler<HonoEnv> }> = {
    requireAuth: { root: () => rootRequireAuth, fn: () => fnRequireAuth },
    requireAdmin: { root: () => rootRequireAdmin, fn: () => fnRequireAdmin },
    requireScope: { root: () => rootRequireScope(SCOPE), fn: () => fnRequireScope(SCOPE) }
};

async function outcome(res: Response): Promise<Outcome> {
    if (res.status === 200) return [200];
    const body = await res.json() as { error?: { code?: string } };
    return [res.status, body.error?.code];
}

// ── Without the functions router ─────────────────────────────────────────

describe("the guards on a plain Hono app, nothing in front", () => {
    let adminToken: string;
    let editorToken: string;

    beforeAll(async () => {
        configureJwt({ secret: "guard-pairs-pinned-secret-0123456789abcdef" });
        adminToken = await generateAccessToken("0b7d6a52-4d3f-4f5e-9c1a-1f2e3d4c5b6a", ["admin"]);
        editorToken = await generateAccessToken("6c2f1e0d-9b8a-4c7d-8e6f-5a4b3c2d1e0f", ["editor"]);
    });

    function plain(guard: MiddlewareHandler<HonoEnv>, request: Request) {
        const app = new Hono<HonoEnv>();
        app.use("/*", async (c, next) => {
            if (request === "resolved-admin") c.set("user", { uid: "u-admin", roles: ["admin"] });
            if (request === "resolved-editor") c.set("user", { uid: "u-editor", roles: ["editor"] });
            if (request === "resolved-anonymous") c.set("driver", fakeDataDriver());
            return next();
        });
        app.get("/", guard, (c) => c.json({ ok: true }));
        const headers: Record<string, string> = {};
        if (request === "bad") headers.authorization = "Bearer not-a-token";
        if (request === "valid-admin") headers.authorization = `Bearer ${adminToken}`;
        if (request === "valid-editor") headers.authorization = `Bearer ${editorToken}`;
        return app.request("/", { headers });
    }

    // Root and /functions export the same guards now, so one table holds for
    // both. Before the merge the /functions guards answered 500
    // AUTH_MIDDLEWARE_MISSING to the four unresolved rows of every guard, and
    // the root requireAdmin answered 401 to a valid token it did not verify.
    const EXPECTED: Record<GuardName, Record<Request, Outcome>> = {
        requireAuth: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [200],
            "valid-editor": [200],
            "resolved-admin": [200],
            "resolved-editor": [200],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireAdmin: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            // Was 401 from the root: it verified nothing on its own.
            "valid-admin": [200],
            "valid-editor": [403, "FORBIDDEN"],
            "resolved-admin": [200],
            "resolved-editor": [403, "FORBIDDEN"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireScope: {
            // It verifies no token: a guard, not an authenticator.
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [401, "UNAUTHORIZED"],
            "valid-editor": [401, "UNAUTHORIZED"],
            // Scopes computed from the roles: the admin role holds users:read.
            // Was 403 from /functions, which read only a `scopes` list.
            "resolved-admin": [200],
            "resolved-editor": [403, "SCOPE_MISSING"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        }
    };

    it("the root and /functions export the same guards", () => {
        expect(rootRequireAuth).toBe(fnRequireAuth);
        expect(rootRequireAdmin).toBe(fnRequireAdmin);
        expect(rootRequireScope).toBe(fnRequireScope);
        expect(rootHasScope).toBe(fnHasScope);
    });

    const cases = (table: Record<GuardName, Record<Request, Outcome>>) =>
        (Object.keys(table) as GuardName[]).flatMap(guard =>
            (Object.keys(table[guard]) as Request[]).map(request => [guard, request, table[guard][request]] as const));

    it.each(cases(EXPECTED))("root %s, %s → %j", async (guard, request, expected) => {
        expect(await outcome(await plain(GUARDS[guard].root(), request))).toEqual(expected);
    });

    it.each(cases(EXPECTED))("/functions %s, %s → %j", async (guard, request, expected) => {
        expect(await outcome(await plain(GUARDS[guard].fn(), request))).toEqual(expected);
    });

    describe("the scopes readers", () => {
        function read(request: Request, scopes?: string[]) {
            const app = new Hono<HonoEnv>();
            app.use("/*", async (c, next) => {
                if (request === "resolved-admin") c.set("user", { uid: "u-admin", roles: ["admin"] });
                if (request === "resolved-editor") c.set("user", { uid: "u-editor", roles: ["editor"] });
                if (request === "resolved-anonymous") c.set("driver", fakeDataDriver());
                if (scopes) c.set("scopes", scopes);
                return next();
            });
            app.get("/", (c) => c.json({
                getScopes: getScopes(c) ?? null,
                orEmpty: getScopes(c) ?? [],
                rootHas: rootHasScope(c, SCOPE),
                fnHas: fnHasScope(c, SCOPE)
            }));
            return app.request("/").then(res => res.json());
        }

        // `callerScopes(c)` is gone: `getScopes(c) ?? []` is what it answered.
        it("no identity: getScopes undefined, nothing held", async () => {
            expect(await read("none")).toEqual({ getScopes: null, orEmpty: [], rootHas: false, fnHas: false });
        });

        it("resolved as anonymous: the same", async () => {
            expect(await read("resolved-anonymous")).toEqual({ getScopes: null, orEmpty: [], rootHas: false, fnHas: false });
        });

        it("a resolved person with no scopes set: computed from the roles", async () => {
            // Before the merge /functions' getScopes answered undefined here,
            // and its hasScope false.
            const admin = scopesForRoles(["admin"], EMPTY_ACCESS_MODEL);
            expect(await read("resolved-admin")).toEqual({ getScopes: admin, orEmpty: admin, rootHas: true, fnHas: true });
            const editor = scopesForRoles(["editor"], EMPTY_ACCESS_MODEL);
            expect(await read("resolved-editor")).toEqual({ getScopes: editor, orEmpty: editor, rootHas: false, fnHas: false });
        });

        it("narrowed scopes set by a credential: both read the same list", async () => {
            expect(await read("resolved-editor", ["users:read"])).toEqual({
                getScopes: ["users:read"],
                orEmpty: ["users:read"],
                rootHas: true,
                fnHas: true
            });
            expect(await read("resolved-admin", ["data:read"])).toEqual({
                getScopes: ["data:read"],
                orEmpty: ["data:read"],
                rootHas: false,
                fnHas: false
            });
        });
    });
});

// ── With the functions router ────────────────────────────────────────────

function collection(slug: string, auth?: LegacyAuthCollectionConfig): LegacyCollectionConfig {
    return {
        name: slug,
        slug,
        table: slug,
        properties: { id: { name: "ID", type: "string", isId: "uuid" } },
        ...(auth ? { auth } : {})
    };
}

/** A driver the boot can scope to a caller: it looks for `withAuth`, which `DataDriver` does not declare. */
function driver(): DataDriver & { withAuth(): Promise<DataDriver> } {
    return { ...fakeDataDriver(), withAuth: async () => fakeDataDriver() };
}

const built: CorabaseBackend[] = [];
afterEach(async () => {
    while (built.length) await built.pop()!.shutdown(0);
    _resetCorabaseMock();
});

describe("the guards inside a function, served by the functions router", () => {
    async function world(secret = "guard-pairs-pinned-backend-secret-0123456789") {
        const store = new MemoryAuthStore();
        const repo = store.repo();
        const bootstrapper = fakeBootstrapper(
            { driver: driver(), tables: undefined, realtimeProvider: fakeRealtimeProvider() },
            {
                type: "postgres",
                async initializeAuth() {
                    return { userService: repo, authRepository: repo };
                }
            }
        );

        const guarded = (side: "root" | "fn") => defineFunction((app) => {
            for (const name of Object.keys(GUARDS) as GuardName[]) {
                app.get(`/${name}`, GUARDS[name][side](), (c) => c.json({ ok: true }));
            }
            app.get("/scopes", (c) => c.json({
                getScopes: getScopes(c) ?? null,
                orEmpty: getScopes(c) ?? [],
                rootHas: rootHasScope(c, SCOPE),
                fnHas: fnHasScope(c, SCOPE)
            }));
        });
        const backend = await createCorabaseBackend({
            ...tablesFrom([collection("users", { enabled: true })]),
            bootstrappers: [bootstrapper],
            auth: { jwtSecret: secret },
            functions: { root: guarded("root"), fn: guarded("fn") },
            cronPersistence: false,
            provision: false
        });
        built.push(backend);

        const app = new Hono<HonoEnv>();
        app.route("/functions", backend.routes.functions());

        const tokenFor = async (roles: string[]) => {
            const user = await repo.createUser({ email: `${randomUUID()}@corp.test`, emailVerified: true });
            await repo.setUserRoles(user.id, roles);
            return backend.services.jwt.generateAccessToken(user.id, roles);
        };
        const tokens = { admin: await tokenFor(["admin"]), editor: await tokenFor(["editor"]) };
        const get = (path: string, request: Request) => {
            const headers: Record<string, string> = {};
            if (request === "bad") headers.authorization = "Bearer not-a-token";
            if (request === "valid-admin") headers.authorization = `Bearer ${tokens.admin}`;
            if (request === "valid-editor") headers.authorization = `Bearer ${tokens.editor}`;
            return app.request(path, { headers });
        };
        return { get, backend, tokens };
    }

    // The same answer from either side: the router resolved the caller, so the
    // root guard's token parsing never runs and the /functions guard always
    // finds an identity.
    const ROUTED: Record<GuardName, Partial<Record<Request, Outcome>>> = {
        requireAuth: {
            "none": [401, "UNAUTHORIZED"],
            // Refused by the router's middleware before any guard runs.
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [200],
            "valid-editor": [200]
        },
        requireAdmin: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [200],
            "valid-editor": [403, "FORBIDDEN"]
        },
        requireScope: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [200],
            "valid-editor": [403, "SCOPE_MISSING"]
        }
    };

    const cases = (Object.keys(ROUTED) as GuardName[]).flatMap(guard =>
        (Object.keys(ROUTED[guard]) as Request[]).flatMap(request =>
            (["root", "fn"] as const).map(side => [side, guard, request, ROUTED[guard][request]!] as const)));

    it.each(cases)("%s %s, %s → %j", async (side, guard, request, expected) => {
        const { get } = await world();
        expect(await outcome(await get(`/functions/${side}/${guard}`, request))).toEqual(expected);
    });

    it("the scopes readers agree: the router resolves the caller's scopes from their roles", async () => {
        const { get } = await world();
        const admin = await (await get("/functions/fn/scopes", "valid-admin")).json() as { getScopes: string[] };
        expect(admin).toEqual({ getScopes: admin.getScopes, orEmpty: admin.getScopes, rootHas: true, fnHas: true });
        expect(admin.getScopes).toEqual(expect.arrayContaining([SCOPE]));

        const editor = await (await get("/functions/root/scopes", "valid-editor")).json() as { getScopes: string[] };
        expect(editor).toEqual({ getScopes: editor.getScopes, orEmpty: editor.getScopes, rootHas: false, fnHas: false });

        const anonymous = await (await get("/functions/fn/scopes", "none")).json();
        expect(anonymous).toEqual({ getScopes: null, orEmpty: [], rootHas: false, fnHas: false });
    });
});

describe("two backends in one process", () => {
    // The verifier is the route's own: the backend on the request (`services`)
    // before the process default. A token one backend signed is refused on the
    // other's routes, inside its functions and on a route of your own that
    // carries its services.
    async function backend(secret: string) {
        const store = new MemoryAuthStore();
        const repo = store.repo();
        const bootstrapper = fakeBootstrapper(
            { driver: driver(), tables: undefined, realtimeProvider: fakeRealtimeProvider() },
            { type: "postgres", async initializeAuth() { return { userService: repo, authRepository: repo }; } }
        );
        const fn = defineFunction((app) => {
            app.get("/", rootRequireAuth, (c) => c.json({ ok: true }));
        });
        const built_ = await createCorabaseBackend({
            ...tablesFrom([collection("users", { enabled: true })]),
            bootstrappers: [bootstrapper],
            auth: { jwtSecret: secret },
            functions: { fn },
            cronPersistence: false,
            provision: false
        });
        built.push(built_);
        const user = await repo.createUser({ email: `${randomUUID()}@corp.test`, emailVerified: true });
        await repo.setUserRoles(user.id, ["admin"]);
        const token = await built_.services.jwt.generateAccessToken(user.id, ["admin"]);
        return { backend: built_, token };
    }

    it("refuses backend A's token on backend B's routes, and takes B's own", async () => {
        const a = await backend("guard-pairs-backend-a-secret-0123456789abcdef");
        const b = await backend("guard-pairs-backend-b-secret-0123456789abcdef");

        const app = new Hono<HonoEnv>();
        app.route("/b/functions", b.backend.routes.functions());
        // A route of your own, outside the groups, judged by backend B.
        for (const [path, guard] of [["/b/auth", rootRequireAuth], ["/b/admin", rootRequireAdmin]] as const) {
            app.get(path, (c, next) => { c.set("services", b.backend.services); return next(); }, guard, (c) => c.json({ ok: true }));
        }
        const get = async (path: string, token: string) => outcome(await app.request(path, { headers: { authorization: `Bearer ${token}` } }));

        for (const path of ["/b/functions/fn", "/b/auth", "/b/admin"]) {
            expect(await get(path, a.token)).toEqual([401, "UNAUTHORIZED"]);
            expect(await get(path, b.token)).toEqual([200]);
        }
    });
});
