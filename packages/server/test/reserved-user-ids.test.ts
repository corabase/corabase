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
 * Nothing but the service key acts as `service`, and no session acts as
 * `anonymous` or `anon`, whatever an identity provider outside says: hooks,
 * policies and the server trust those names. `default` is no account's id, and
 * an adapter or a validator may answer with it: it gains nothing.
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

async function boot(auth: AuthAdapter) {
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [defineTable("notes", { columns: { id: col.text().primaryKey() }, rls: [{ operation: "select", access: "authenticated" }] })],
        bootstrappers: [bootstrapper],
        cronPersistence: false,
        auth
    });
    const ask = async (token: string, path: string) => (await app.request(path, { headers: { authorization: `Bearer ${token}` } })).status;
    return { backend, ask };
}

describe.each(Object.keys(ADAPTERS))("an outside identity from %s", name => {
    it.each(["service", "anonymous", "anon"])("is not let in with the subject %s", async subject => {
        const { backend, ask } = await boot(ADAPTERS[name]());
        for (const path of ["/api/data/notes", "/api/schema/tables"]) {
            expect([path, await ask(`sub:${subject}`, path)]).toEqual([path, 401]);
        }
        expect(await backend.verifyCredential(`sub:${subject}`)).toBeNull();
        expect(await ask("sub:ann", "/api/data/notes")).toBe(200);
    });

    it("may be default, which an adapter with one user answers with", async () => {
        const { backend, ask } = await boot(ADAPTERS[name]());
        expect(await ask("sub:default", "/api/data/notes")).toBe(200);
        expect(await ask("sub:default", "/api/schema/tables")).toBe(200);
        expect(await backend.verifyCredential("sub:default")).toMatchObject({ uid: "default", roles: ["admin"], kind: "session" });
    });

    it("is let in as service with the service key the adapter was given", async () => {
        const { backend, ask } = await boot(ADAPTERS[name](KEY));
        expect(await ask(KEY, "/api/data/notes")).toBe(200);
        expect(await backend.verifyCredential(KEY)).toMatchObject({ uid: "service", kind: "service-key" });
        expect(await ask("sub:service", "/api/data/notes")).toBe(401);
    });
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

    it.each(["service", "anonymous", "anon"])("refuses a validator that answers with the uid %s", async uid => {
        expect((await ask({ validator: async () => ({ uid, roles: ["admin"] }) })).status).toBe(401);
    });

    it("lets a validator answer with the uid default", async () => {
        expect(await ask({ validator: async () => ({ uid: "default", roles: ["admin"] }) })).toEqual({ status: 200, body: { uid: "default", serviceKey: false } });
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
