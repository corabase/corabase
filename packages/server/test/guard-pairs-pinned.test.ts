/**
 * The auth guard pairs, pinned before they are merged (API lock 1.0, WP5).
 *
 * Each guard has two exports: one from `@corabase/server` (the root, from
 * `src/auth/`) and one from `@corabase/server/functions` (`src/functions/`).
 * The root `requireAuth` verifies the bearer token itself; the `/functions`
 * one only reads an identity a Corabase auth middleware already resolved.
 * `src/index.ts` explains why both exist.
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
import { callerScopes } from "../src/auth/access";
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

    const ROOT: Record<GuardName, Record<Request, Outcome>> = {
        requireAuth: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            // The root guard verifies the token itself.
            "valid-admin": [200],
            "valid-editor": [200],
            "resolved-admin": [200],
            "resolved-editor": [200],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireAdmin: {
            // It reads the user `requireAuth` set; it verifies nothing.
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [401, "UNAUTHORIZED"],
            "valid-editor": [401, "UNAUTHORIZED"],
            "resolved-admin": [200],
            "resolved-editor": [403, "FORBIDDEN"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireScope: {
            "none": [401, "UNAUTHORIZED"],
            "bad": [401, "UNAUTHORIZED"],
            "valid-admin": [401, "UNAUTHORIZED"],
            "valid-editor": [401, "UNAUTHORIZED"],
            // Scopes computed from the roles: the admin role holds users:read.
            "resolved-admin": [200],
            "resolved-editor": [403, "SCOPE_MISSING"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        }
    };

    const FN: Record<GuardName, Record<Request, Outcome>> = {
        requireAuth: {
            // Nothing resolved the identity: a wiring problem, said as a 500.
            "none": [500, "AUTH_MIDDLEWARE_MISSING"],
            "bad": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-admin": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-editor": [500, "AUTH_MIDDLEWARE_MISSING"],
            "resolved-admin": [200],
            "resolved-editor": [200],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireAdmin: {
            "none": [500, "AUTH_MIDDLEWARE_MISSING"],
            "bad": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-admin": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-editor": [500, "AUTH_MIDDLEWARE_MISSING"],
            "resolved-admin": [200],
            "resolved-editor": [403, "FORBIDDEN"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        },
        requireScope: {
            "none": [500, "AUTH_MIDDLEWARE_MISSING"],
            "bad": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-admin": [500, "AUTH_MIDDLEWARE_MISSING"],
            "valid-editor": [500, "AUTH_MIDDLEWARE_MISSING"],
            // Reads only the `scopes` the functions router resolves; with none
            // set, an administrator holds nothing here.
            "resolved-admin": [403, "SCOPE_MISSING"],
            "resolved-editor": [403, "SCOPE_MISSING"],
            "resolved-anonymous": [401, "UNAUTHORIZED"]
        }
    };

    const cases = (table: Record<GuardName, Record<Request, Outcome>>) =>
        (Object.keys(table) as GuardName[]).flatMap(guard =>
            (Object.keys(table[guard]) as Request[]).map(request => [guard, request, table[guard][request]] as const));

    it.each(cases(ROOT))("root %s, %s → %j", async (guard, request, expected) => {
        expect(await outcome(await plain(GUARDS[guard].root(), request))).toEqual(expected);
    });

    it.each(cases(FN))("/functions %s, %s → %j", async (guard, request, expected) => {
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
                callerScopes: callerScopes(c),
                rootHas: rootHasScope(c, SCOPE),
                fnHas: fnHasScope(c, SCOPE)
            }));
            return app.request("/").then(res => res.json());
        }

        it("no identity: getScopes undefined, callerScopes empty, neither holds anything", async () => {
            expect(await read("none")).toEqual({ getScopes: null, callerScopes: [], rootHas: false, fnHas: false });
        });

        it("resolved as anonymous: the same", async () => {
            expect(await read("resolved-anonymous")).toEqual({ getScopes: null, callerScopes: [], rootHas: false, fnHas: false });
        });

        it("a resolved person with no scopes set: the root computes them from the roles, /functions reads none", async () => {
            expect(await read("resolved-admin")).toEqual({
                getScopes: null,
                callerScopes: scopesForRoles(["admin"], EMPTY_ACCESS_MODEL),
                rootHas: true,
                fnHas: false
            });
            expect(await read("resolved-editor")).toEqual({
                getScopes: null,
                callerScopes: scopesForRoles(["editor"], EMPTY_ACCESS_MODEL),
                rootHas: false,
                fnHas: false
            });
        });

        it("narrowed scopes set by a credential: both read the same list", async () => {
            expect(await read("resolved-editor", ["users:read"])).toEqual({
                getScopes: ["users:read"],
                callerScopes: ["users:read"],
                rootHas: true,
                fnHas: true
            });
            expect(await read("resolved-admin", ["data:read"])).toEqual({
                getScopes: ["data:read"],
                callerScopes: ["data:read"],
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
    async function world() {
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
                callerScopes: callerScopes(c),
                rootHas: rootHasScope(c, SCOPE),
                fnHas: fnHasScope(c, SCOPE)
            }));
        });
        const backend = await createCorabaseBackend({
            ...tablesFrom([collection("users", { enabled: true })]),
            bootstrappers: [bootstrapper],
            auth: { jwtSecret: "guard-pairs-pinned-backend-secret-0123456789" },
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
        return { get };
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
        expect(admin).toEqual({ getScopes: admin.getScopes, callerScopes: admin.getScopes, rootHas: true, fnHas: true });
        expect(admin.getScopes).toEqual(expect.arrayContaining([SCOPE]));

        const editor = await (await get("/functions/root/scopes", "valid-editor")).json() as { getScopes: string[] };
        expect(editor).toEqual({ getScopes: editor.getScopes, callerScopes: editor.getScopes, rootHas: false, fnHas: false });

        const anonymous = await (await get("/functions/fn/scopes", "none")).json();
        expect(anonymous).toEqual({ getScopes: null, callerScopes: [], rootHas: false, fnHas: false });
    });
});
