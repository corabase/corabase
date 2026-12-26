/**
 * Which credentials the doors around `/mcp` take, on a whole backend.
 *
 * An MCP access token belongs to the assistant the person connected. It is
 * read at `/mcp` alone: presented to a custom function — the review queue,
 * where only a person approves — or to the data API, it is nobody's, a 401.
 *
 * The admin panel's own MCP endpoint (`/api/admin/apps/mcp`) gives the
 * `data:*` scopes to a signed-in person: an API key, an MCP token and a
 * request to act as someone else get none.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { createServer } from "node:http";
import { Hono } from "hono";
import type { DataDriver } from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { generateAccessToken, generateMcpAccessToken } from "../src/auth/jwt";
import { initializeCorabaseBackend } from "../src/init";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { tablesFrom } from "./helpers/tables";

const ISSUER = "http://localhost";
const app = new Hono<HonoEnv>();
let stop: () => void = () => undefined;

beforeAll(async () => {
    const backend = await initializeCorabaseBackend({
        app,
        // Never listened on: the backend only attaches its websocket to it.
        server: createServer(),
        ...tablesFrom([{ name: "jobs", slug: "jobs", table: "jobs", properties: { id: { name: "ID", type: "string", isId: "uuid" } } }]),
        // As a value: a file would be loaded through `import()`, which fails now
        // and then in a jest worker that other suites have used, and this is not
        // about loading.
        functions: { reviews: new Hono<HonoEnv>().get("/hello", c => c.text("hello")) },
        cronPersistence: false,
        auth: { jwtSecret: "mcp-token-doors-test-secret-1234567890" },
        bootstrappers: [{
            type: "fake",
            isDefault: true,
            initializeDriver: async () => {
                const driver: DataDriver = Object.assign(fakeDataDriver({
                    fetchCollection: async () => [],
                    count: async () => 0,
                    admin: { executeSql: async () => [] }
                }), {
                    // The endpoint is mounted only where a call can run as its caller.
                    withAuth: async () => driver
                });
                return { driver, tables: [], internals: {} };
            },
            initializeAuth: async () => {
                const authRepository = { getUserRoleIds: async () => ["admin"] };
                return { userService: authRepository, authRepository };
            }
        }]
    });
    stop = () => backend.cronScheduler?.stop();
});
afterAll(() => stop());

const mcpToken = () => generateMcpAccessToken({
    uid: "admin-1", roles: ["admin"], scope: "data:read data:write data:delete", clientId: "c", aud: `${ISSUER}/mcp`, iss: ISSUER
}, 3600);

const listTools = (token: string, headers: Record<string, string> = {}) => app.request("/api/admin/apps/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}`, ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} })
});

describe("an MCP access token", () => {
    it.each(["/api/functions/reviews/hello", "/api/data/jobs", "/api/admin/apps/mcp"])("is a 401 at %s, where the person's session is answered", async (url) => {
        const asked = (token: string) => url.endsWith("/mcp") ? listTools(token) : app.request(url, { headers: { Authorization: `Bearer ${token}` } });
        expect((await asked(await generateAccessToken("admin-1", ["admin"]))).status).toBe(200);
        expect((await asked(await mcpToken())).status).toBe(401);
    });
});

describe("the admin panel's MCP endpoint", () => {
    it("opens no session for an API key", async () => {
        expect((await listTools("rk_a_key_with_one_scope")).status).toBe(401);
    });

    it("refuses an administrator's request to act as someone else, rather than answer it as either", async () => {
        const session = await generateAccessToken("admin-1", ["admin"]);
        for (const header of ["x-corabase-impersonate", "x-rebase-impersonate"]) {
            const response = await listTools(session, { [header]: "user-2" });
            expect(response.status).toBeGreaterThanOrEqual(400);
            expect(response.status).toBeLessThan(500);
        }
    });
});
