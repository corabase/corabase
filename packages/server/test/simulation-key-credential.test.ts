/**
 * Simulating an API key hands the driver what a request presenting the key
 * does, `credential` included. It was left out, so a table hook that reads
 * `context.credential` — to show an integration less than a person, say —
 * answered the simulator as if a session were asking.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { col, defineTable, type ApiKeyMasked, type AuthenticatedUser, type DataDriver } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import type { HonoEnv } from "../src/api/types";
import { createAdapterAuthMiddleware } from "../src/auth/adapter-middleware";
import type { ApiKeyStore } from "../src/auth/api-keys/api-key-store";
import type { ScopeIdentity } from "../src/auth/rls-scope";
import { createRlsSimulatorRoutes } from "../src/auth/rls-simulator-routes";
import { sha256Hex } from "../src/utils/portable-crypto";
import { fakeDataDriver } from "./helpers/server-b-fakes";
import { fakeAuthAdapter } from "./helpers/server-b-g1-auth-adapter";

jest.mock("../src/utils/logger", () => ({
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn(), child: jest.fn().mockReturnThis() }
}));

const admin: AuthenticatedUser = { uid: "admin-1", email: "admin@example.test", roles: ["admin"], isAdmin: true };
const resolveUser = async (uid: string) => (uid === admin.uid ? admin : null);
const adapter = fakeAuthAdapter({
    verifyRequest: async (req: Request) => (req.headers.get("authorization") === "Bearer admin-token" ? admin : null),
    resolveUser
});

const PLAINTEXT = "rk_live_integration_key_0123456789";
const key: ApiKeyMasked = {
    id: "key-1", name: "integration", kind: "service", key_prefix: "rk_live_inte", scopes: ["data:read"], roles: ["support"],
    owner_uid: null, rate_limit: null, created_by: "admin-1", created_at: "", updated_at: "", last_used_at: null,
    expires_at: null, revoked_at: null
};

async function build() {
    const hash = await sha256Hex(PLAINTEXT);
    const unused = (name: string) => async (): Promise<never> => {
        throw new Error(`ApiKeyStore.${name} is not used by this test`);
    };
    const apiKeyStore: ApiKeyStore = {
        findByKeyHash: async (h: string) => (h === hash ? { ...key, key_hash: hash } : null),
        getApiKeyById: async (id: string) => (id === key.id ? key : null),
        updateLastUsed: async () => undefined,
        ensureTable: unused("ensureTable"),
        createApiKey: unused("createApiKey"),
        listApiKeys: unused("listApiKeys"),
        updateApiKey: unused("updateApiKey"),
        revokeApiKey: unused("revokeApiKey")
    };
    const scopedFor: ScopeIdentity[] = [];
    // `withAuth` is the RLS scoping a Postgres driver adds to the interface.
    const driver: DataDriver & { withAuth(identity: ScopeIdentity): Promise<DataDriver> } = {
        ...fakeDataDriver({ key: "d", initialised: true }),
        count: async () => 1,
        withAuth: async (identity: ScopeIdentity) => { scopedFor.push(identity); return driver; }
    };
    const posts = compileSchema([defineTable("posts", { columns: { id: col.integer().primaryKey() }, rls: [{ operation: "select", access: "public" }] })]);
    const app = new Hono<HonoEnv>();
    app.use("/*", createAdapterAuthMiddleware({ adapter, driver, apiKeyStore }));
    app.get("/posts", (c) => c.json({ ok: true }));
    app.route("/simulator", createRlsSimulatorRoutes({
        tables: () => posts.map(table => table.descriptor),
        driverFor: () => driver,
        resolveUser,
        apiKeyStore
    }));
    return { app, scopedFor };
}

const CREDENTIAL = { kind: "service", id: "key-1", name: "integration" };

describe("a simulated API key", () => {
    it("reaches the driver with the credential the key itself has", async () => {
        const { app, scopedFor } = await build();
        expect((await app.request("/posts", { headers: { Authorization: `Bearer ${PLAINTEXT}` } })).status).toBe(200);
        const real = scopedFor.at(-1);
        expect(real?.credential).toEqual(CREDENTIAL);

        const headers = { Authorization: "Bearer admin-token", "x-corabase-simulate-api-key-id": "key-1" };
        expect((await app.request("/posts", { headers })).status).toBe(200);
        expect(scopedFor.at(-1)).toEqual({ ...real, isAnonymous: false });
    });

    it("reaches it the same way in the simulator's preview, and the administrator's own count does not", async () => {
        const { app, scopedFor } = await build();
        const res = await app.request("/simulator/preview", {
            method: "POST",
            headers: { Authorization: "Bearer admin-token", "Content-Type": "application/json" },
            body: JSON.stringify({ apiKeyId: "key-1" })
        });
        expect(res.status).toBe(200);
        expect(scopedFor.find(identity => identity.uid === "api-key:key-1")?.credential).toEqual(CREDENTIAL);
        expect(scopedFor.at(-1)).toEqual({ uid: "admin-1", roles: ["admin"] });
    });

    it("is not given to a simulated role", async () => {
        const { app, scopedFor } = await build();
        await app.request("/posts", { headers: { Authorization: "Bearer admin-token", "x-corabase-simulate-role": "support" } });
        expect(scopedFor.at(-1)).not.toHaveProperty("credential");
    });
});
