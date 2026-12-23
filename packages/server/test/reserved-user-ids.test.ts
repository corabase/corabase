import { describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import { createServer } from "node:http";
import {
    col,
    defineTable,
    importedUserIdProblem,
    isReservedUserId,
    reservedUserIdProblem,
    type AuthAdapter,
    type AuthenticatedUser,
    type BackendBootstrapper
} from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { identityOfKey } from "../src/auth/api-keys/api-key-middleware";
import { processAccessControl } from "../src/auth/access";
import { createCustomAuthAdapter } from "../src/auth/custom-auth-adapter";
import { createJwtService } from "../src/auth/jwt";
import { createAuthMiddleware } from "../src/auth/middleware";
import { isServiceKeyCaller } from "../src/auth/rls-scope";
import { getUserId } from "../src/functions/context";
import { initializeCorabaseBackend } from "../src/init";
import { fakeDataDriver } from "./helpers/server-a-fakes";

/**
 * Nothing but the service key acts as `service`, whatever an identity provider
 * outside says: hooks, policies and the server trust that name. `anonymous`,
 * `anon` and `default` are no account's id either, and an adapter or a
 * validator may answer with one: a guest, or the one user of an app. It gains
 * nothing by it.
 */

const KEY = "adapter-service-key-0123456789";

const bootstrapper: BackendBootstrapper = {
    type: "fake",
    isDefault: true,
    initializeDriver: async () => ({ driver: fakeDataDriver({ fetchCollection: async () => [], count: async () => 0 }), tables: [], internals: {} })
};

const userOf = (uid: string): AuthenticatedUser => ({ uid, email: "", roles: ["admin"], isAdmin: true });
/** What an identity provider's token says: the bearer is `sub:<subject>`. */
const subjectOf = (request: Request): string | undefined => request.headers.get("authorization")?.replace(/^Bearer (sub:)?/, "");

/** An adapter written as a class, whose private fields only the instance reads, and which verifies requests only. */
class ClassAdapter implements AuthAdapter {
    readonly id = "class";
    #named = "class";
    constructor(readonly serviceKey?: string) {}
    async verifyRequest(request: Request): Promise<AuthenticatedUser | null> {
        const subject = subjectOf(request);
        if (!subject || this.#named !== "class") return null;
        return userOf(subject === this.serviceKey ? "service" : subject);
    }
    getCapabilities() {
        return createCustomAuthAdapter({ verifyRequest: async () => null }).getCapabilities();
    }
}

const ADAPTERS: Record<string, (serviceKey?: string) => AuthAdapter> = {
    "createCustomAuthAdapter": serviceKey => createCustomAuthAdapter({
        serviceKey,
        verifyRequest: async request => {
            const subject = subjectOf(request);
            return subject ? userOf(subject === serviceKey ? "service" : subject) : null;
        }
    }),
    "a class": serviceKey => new ClassAdapter(serviceKey)
};

async function boot(auth: AuthAdapter, requireAuth?: boolean) {
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [defineTable("notes", { columns: { id: col.text().primaryKey() }, rls: [{ operation: "select", access: "authenticated" }] })],
        bootstrappers: [bootstrapper],
        cronPersistence: false,
        auth,
        ...(requireAuth === undefined ? {} : { requireAuth })
    });
    const ask = async (token: string | undefined, path: string, headers: Record<string, string> = {}) =>
        (await app.request(path, { headers: { ...(token === undefined ? {} : { authorization: `Bearer ${token}` }), ...headers } })).status;
    return { backend, ask };
}

describe.each(Object.keys(ADAPTERS))("an outside identity from %s", name => {
    it("is not let in with the subject service", async () => {
        const { backend, ask } = await boot(ADAPTERS[name]());
        for (const path of ["/api/data/notes", "/api/schema/tables"]) {
            expect([path, await ask("sub:service", path)]).toEqual([path, 401]);
        }
        expect(await backend.verifyCredential("sub:service")).toBeNull();
        expect(await ask("sub:ann", "/api/data/notes")).toBe(200);
    });

    it.each(["default", "anonymous", "anon"])("may be %s, and keeps the roles it was given", async subject => {
        const { backend, ask } = await boot(ADAPTERS[name]());
        expect(await ask(`sub:${subject}`, "/api/data/notes")).toBe(200);
        expect(await ask(`sub:${subject}`, "/api/schema/tables")).toBe(200);
        expect(await backend.verifyCredential(`sub:${subject}`)).toMatchObject({ uid: subject, roles: ["admin"], kind: "session" });
    });

    it("is let in as service with the service key the adapter was given", async () => {
        const { backend, ask } = await boot(ADAPTERS[name](KEY));
        expect(await ask(KEY, "/api/data/notes")).toBe(200);
        expect(await backend.verifyCredential(KEY)).toMatchObject({ uid: "service", kind: "service-key" });
        expect(await ask("sub:service", "/api/data/notes")).toBe(401);
    });
});

it.each([undefined, false])("a guest an adapter answers with is let in with a token and without (requireAuth: %s)", async requireAuth => {
    for (const uid of ["anonymous", "anon"]) {
        const guest: AuthenticatedUser = { uid, email: "", roles: ["guest"], isAdmin: false, isAnonymous: true };
        const { ask } = await boot(createCustomAuthAdapter({ verifyRequest: async () => guest }), requireAuth);
        expect([uid, await ask(undefined, "/api/data/notes"), await ask("guest", "/api/data/notes")]).toEqual([uid, 200, 200]);
    }
});

describe("an adapter's service key", () => {
    /** Reads its key where it is kept. */
    class RotatingAdapter extends ClassAdapter {
        current: string | undefined = KEY;
        constructor() {
            super();
            Object.defineProperty(this, "serviceKey", { get: () => this.current });
        }
        override async verifyRequest(request: Request): Promise<AuthenticatedUser | null> {
            const subject = subjectOf(request);
            return subject ? userOf(subject === this.current ? "service" : subject) : null;
        }
    }

    it("is read on every request, so a rotated one works at once and the old one no longer does", async () => {
        const adapter = new RotatingAdapter();
        const { backend, ask } = await boot(adapter);
        const kind = async (key: string) => (await backend.verifyCredential(key))?.kind;
        expect([await ask(KEY, "/api/data/notes"), await kind(KEY)]).toEqual([200, "service-key"]);
        const next = adapter.current = "rotated-service-key-0123456789";
        expect([await ask(next, "/api/data/notes"), await kind(next)]).toEqual([200, "service-key"]);
        expect(await kind(KEY)).toBe("session");
        adapter.current = undefined;
        expect([await kind(KEY), await kind(next)]).toEqual(["session", "session"]);
    });

    it("is recognised for an adapter that does not compare it, which is not asked about it", async () => {
        const asked: (string | undefined)[] = [];
        const { backend, ask } = await boot(createCustomAuthAdapter({
            serviceKey: KEY,
            verifyRequest: async request => {
                asked.push(subjectOf(request));
                return null;
            }
        }));
        expect(await ask(KEY, "/api/data/notes")).toBe(200);
        expect(await ask(KEY, "/api/schema/tables")).toBe(200);
        expect(await backend.verifyCredential(KEY)).toMatchObject({ uid: "service", roles: ["admin"], kind: "service-key" });
        expect(asked).toEqual([]);
        expect(await ask(`${KEY}x`, "/api/data/notes")).toBe(401);
        expect(asked).toEqual([`${KEY}x`]);
    });
});

it.each(["x-corabase-simulate-user-id", "x-corabase-impersonate"])("an administrator does not become the service by an alias the adapter resolves to it (%s)", async header => {
    const people = new Map([["root", userOf("root")], ["service", userOf("service")], ["ann", { ...userOf("ann"), roles: ["user"], isAdmin: false }]]);
    const { ask } = await boot({
        ...ADAPTERS["createCustomAuthAdapter"](KEY),
        resolveUser: async uid => people.get(uid.trim().toLowerCase()) ?? null
    });
    expect(await ask("sub:root", "/api/data/notes", { [header]: "ANN" })).toBe(200);
    for (const alias of ["service", "SERVICE"]) {
        expect([alias, await ask("sub:root", "/api/data/notes", { [header]: alias })]).toEqual([alias, header.endsWith("impersonate") ? 404 : 400]);
    }
});

describe("createAuthMiddleware", () => {
    const driver = fakeDataDriver();
    async function ask(options: Partial<Parameters<typeof createAuthMiddleware>[0]>, token = "t") {
        const app = new Hono<HonoEnv>();
        app.use("/*", createAuthMiddleware({ driver, ...options }));
        app.get("/", c => c.json({ uid: getUserId(c), serviceKey: isServiceKeyCaller(c) }));
        const response = await app.request("/", { headers: { authorization: `Bearer ${token}` } });
        return { status: response.status, body: await response.json() };
    }

    it("refuses a validator that answers with the uid service", async () => {
        expect((await ask({ validator: async () => ({ uid: "service", roles: ["admin"] }) })).status).toBe(401);
    });

    it.each(["default", "anonymous", "anon"])("lets a validator answer with the uid %s", async uid => {
        expect(await ask({ validator: async () => ({ uid, roles: ["admin"] }) })).toEqual({ status: 200, body: { uid, serviceKey: false } });
    });

    it("keeps `true` as the uid default, and marks the service key alone", async () => {
        expect(await ask({ validator: async () => true })).toEqual({ status: 200, body: { uid: "default", serviceKey: false } });
        expect(await ask({ serviceKey: KEY }, KEY)).toEqual({ status: 200, body: { uid: "service", serviceKey: true } });
    });
});

it("a personal key does not act as an owner with a reserved id", async () => {
    const identity = await identityOfKey(
        { id: "k", kind: "personal", owner_uid: "service", scopes: ["data:read"], roles: [], revoked_at: null, expires_at: null },
        { model: processAccessControl.model, resolveKeyOwner: async () => ({ roles: ["admin"] }) }
    );
    expect(identity).toEqual({ message: expect.stringContaining("reserved") });
});

it("no session or MCP token is minted for a reserved id", async () => {
    const jwt = createJwtService({ secret: "reserved-user-ids-unit-secret-0123456789" });
    await expect(jwt.generateAccessToken("service", ["admin"])).rejects.toMatchObject({ statusCode: 403, code: "ACCOUNT_DISABLED" });
    await expect(jwt.generateMcpAccessToken({ uid: "service", roles: [], scope: "", clientId: "c", aud: "a", iss: "i" }, 60))
        .rejects.toMatchObject({ code: "ACCOUNT_DISABLED" });
});

describe("the ids that are reserved", () => {
    it("are refused for an account however they are spelled, and matched exactly for a caller", () => {
        for (const id of ["service", "SERVICE", "\tservice\n", "ser\u200bvice", "\uff53ervice", "anon", "Anonymous", "default", "api-key:x", "platform:x"]) {
            expect([id, reservedUserIdProblem(id)]).toEqual([id, expect.stringContaining("reserved")]);
        }
        expect(importedUserIdProblem("Service")).toContain("reserved");
        expect(["service", "anon", "anonymous", "default"].map(isReservedUserId)).toEqual([true, true, true, true]);
        expect(["Service", "api-key:x", "", undefined, 7].map(isReservedUserId)).toEqual([false, false, false, false, false]);
    });

    it("are no others", () => {
        for (const id of ["customer-service", "services", "anonymous-1", "defaults", "", 7, null, undefined]) {
            expect([id, reservedUserIdProblem(id)]).toEqual([id, undefined]);
        }
    });
});
