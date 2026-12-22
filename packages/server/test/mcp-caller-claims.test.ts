/**
 * An MCP caller's custom claims reach the driver it is scoped to.
 *
 * A table whose tenant comes from a claim (`tenant: { from: { claim } }`)
 * answered REST with the person's rows and MCP with none, because an MCP
 * access token carries no claims and nothing looked them up.
 */
import { describe, expect, it, jest } from "@jest/globals";
import type { AuthAdapter, AuthenticatedUser } from "@corabase/types";
import { configureJwt } from "../src/auth/jwt";
import { createAdminAppsMcpRoutes } from "../src/mcp/admin-apps-mcp";
import { buildApp, COLLECTIONS, connectedClient, JWT_SECRET, rpc, stubDriver, tablesOf } from "./helpers/mcp-harness";

configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" });

const ACME: AuthenticatedUser = {
    uid: "user-1", email: "", roles: ["editor"], isAdmin: false, isAnonymous: false, claims: { org_id: "acme" }
};

function adapter(parts: Partial<AuthAdapter>): AuthAdapter {
    return {
        id: "test",
        verifyRequest: async () => null,
        getCapabilities: () => ({
            hasBuiltInAuthRoutes: false, emailPasswordLogin: false, registrationEnabled: false,
            passwordReset: false, adminPasswordReset: false, sessionManagement: false, profileUpdate: false,
            emailVerification: false, magicLink: false, anonymousLogin: false, enabledProviders: []
        }),
        ...parts
    };
}

const queryCandidates = {
    jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name: "query_table", arguments: { table: "candidates" } }
};

describe("an OAuth connection", () => {
    it("reads with the claims the person's session token would carry now", async () => {
        const { driver, scopedAs } = stubDriver();
        const resolveUser = jest.fn(async (uid: string) => uid === "user-1" ? ACME : null);
        const { app } = buildApp({ driver, authAdapter: adapter({ resolveUser }) });
        const { accessToken } = await connectedClient(app, { uid: "user-1" });

        const res = await rpc(app, accessToken, queryCandidates);
        expect((await res.json() as { result?: { isError?: boolean } }).result?.isError).toBeFalsy();
        expect(scopedAs.at(-1)).toMatchObject({ uid: "user-1", claims: { org_id: "acme" } });
        expect(resolveUser).toHaveBeenCalledTimes(1);
    });

    it("does not run the claims hook to list the tools", async () => {
        const resolveUser = jest.fn(async () => ACME);
        const { app } = buildApp({ authAdapter: adapter({ resolveUser }) });
        const { accessToken } = await connectedClient(app);
        expect((await rpc(app, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);
        expect(resolveUser).not.toHaveBeenCalled();
    });

    it("fails the call when the claims cannot be read, rather than reading without them", async () => {
        const { driver, calls } = stubDriver();
        const resolveUser = async () => { throw new Error("the claims service is down"); };
        const { app } = buildApp({ driver, authAdapter: adapter({ resolveUser }) });
        const { accessToken } = await connectedClient(app);
        const body = await (await rpc(app, accessToken, queryCandidates)).json() as { result: { isError?: boolean; content: { text: string }[] } };
        expect(body.result.isError).toBe(true);
        expect(body.result.content[0].text).not.toContain("claims service");
        expect(calls).toHaveLength(0);
    });

    it("is scoped as before when the adapter cannot look an account up", async () => {
        const { driver, scopedAs } = stubDriver();
        const { app } = buildApp({ driver });
        const { accessToken } = await connectedClient(app);
        await rpc(app, accessToken, queryCandidates);
        expect(scopedAs.at(-1)).not.toHaveProperty("claims");
    });
});

describe("the admin panel's endpoint", () => {
    it("reads with the claims of the session it verified", async () => {
        const { driver, scopedAs } = stubDriver();
        const routes = createAdminAppsMcpRoutes({
            publicUrl: "http://localhost",
            mcpPath: "/mcp",
            oauthBasePath: "/api/oauth",
            getDriver: () => driver,
            getTables: () => tablesOf(COLLECTIONS),
            getAuthAdapter: () => adapter({ verifyRequest: async () => ACME }),
            serverInfo: { name: "corabase", version: "test" }
        });
        await routes.request("/", {
            method: "POST",
            headers: { "Content-Type": "application/json", Authorization: "Bearer session" },
            body: JSON.stringify(queryCandidates)
        });
        expect(scopedAs.at(-1)).toMatchObject({ uid: "user-1", claims: { org_id: "acme" } });
    });
});
