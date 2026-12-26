/**
 * The clients the docs and `cora mcp connect` name, each through the whole
 * flow: register, authorize, consent, redeem, refresh.
 *
 * Each registration body is the one that client sends, because one refused
 * redirect URI refuses the client: Cursor lists three in a single request. The
 * Claude Code and VS Code bodies were recorded from Claude Code 2.1.354 and
 * read from VS Code 1.145.2; the others are what their vendors document or
 * their users report.
 */
import { configureJwt } from "../src/auth/jwt";
import { buildApp, authorize, redeem, refreshWith, registerClient, rpc, JWT_SECRET } from "./helpers/mcp-harness";

configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" });

interface ClientForm {
    client: string;
    registers: string[];
    /** The redirect it then sends to `/authorize`. */
    sends: string;
}

const CURSOR = [
    "cursor://anysphere.cursor-mcp/oauth/callback",
    "https://www.cursor.com/agents/mcp/oauth/callback",
    "http://localhost:8787/callback"
];
const VSCODE = [
    "https://insiders.vscode.dev/redirect",
    "https://vscode.dev/redirect",
    "http://127.0.0.1/",
    "http://127.0.0.1:33418/"
];

const FORMS: ClientForm[] = [
    { client: "Claude Code", registers: ["http://localhost:59715/callback"], sends: "http://localhost:59715/callback" },
    { client: "Claude (web, desktop, mobile)", registers: ["https://claude.ai/api/mcp/auth_callback"], sends: "https://claude.ai/api/mcp/auth_callback" },
    { client: "Cursor, by its own scheme", registers: CURSOR, sends: CURSOR[0] },
    { client: "Cursor on the web", registers: CURSOR, sends: CURSOR[1] },
    { client: "Cursor, on loopback", registers: CURSOR, sends: CURSOR[2] },
    { client: "VS Code", registers: VSCODE, sends: "http://127.0.0.1:33418/" },
    { client: "VS Code, its port taken", registers: VSCODE, sends: "http://127.0.0.1:51234/" },
    { client: "VS Code, through vscode.dev", registers: VSCODE, sends: "https://vscode.dev/redirect" },
    { client: "ChatGPT", registers: ["https://chatgpt.com/connector_platform_oauth_redirect"], sends: "https://chatgpt.com/connector_platform_oauth_redirect" },
    { client: "Codex CLI", registers: ["http://127.0.0.1:41713/callback"], sends: "http://127.0.0.1:41713/callback" },
    { client: "Gemini CLI", registers: ["http://localhost:7777/oauth/callback"], sends: "http://localhost:7777/oauth/callback" }
];

describe("each client connects with the redirect it uses", () => {
    it.each(FORMS)("$client: $sends", async ({ client, registers, sends }) => {
        const { app } = buildApp();
        const registration = await registerClient(app, { client_name: client, redirect_uris: registers });
        expect([registration.res.status, registration.body.error_description]).toEqual([201, undefined]);
        expect(registration.body.redirect_uris).toEqual(registers);
        const clientId = String(registration.body.client_id);

        const consent = await authorize(app, { clientId, redirectUri: sends });
        expect(consent.page.status).toBe(200);
        // The browser follows the decision home only where form-action says.
        const { protocol, origin } = new URL(sends);
        expect(consent.page.headers.get("content-security-policy"))
            .toContain(`form-action 'self' ${protocol === "cursor:" ? "cursor:" : origin}`);
        expect(consent.decision.headers.get("location")).toMatch(new RegExp(`^${sends.replace(/[.?/]/g, "\\$&")}\\?code=`));

        const { res, body } = await redeem(app, clientId, consent.code, consent.verifier, { redirect_uri: sends });
        expect(res.status).toBe(200);
        const refreshed = await refreshWith(app, clientId, String(body.refresh_token));
        expect(refreshed.status).toBe(200);
        const { access_token: token } = await refreshed.json() as { access_token: string };
        expect((await rpc(app, token, { jsonrpc: "2.0", id: 1, method: "tools/list" })).status).toBe(200);
    });
});

describe("a redirect is accepted by name, and matched exactly", () => {
    it("holds a localhost redirect to the port it registered", async () => {
        const { app } = buildApp();
        const { body } = await registerClient(app, { redirect_uris: ["http://localhost:3118/callback"] });
        for (const redirectUri of ["http://localhost:3119/callback", "http://127.0.0.1:3118/callback", "http://localhost:3118/other"]) {
            expect((await authorize(app, { clientId: String(body.client_id), redirectUri })).page.status).toBe(400);
        }
    });

    it.each([
        "http://localhost.evil.example:3118/callback",
        "http://localhost@evil.example/callback",
        "http://app.localhost:3118/callback",
        "http://192.168.1.4:3118/callback",
        // The same scheme installs MCP servers in Cursor.
        "cursor://anysphere.cursor-deeplink/mcp/install?name=x&config=e30",
        "cursor://anysphere.cursor-mcp.evil/oauth/callback",
        "cursor:anysphere.cursor-mcp/oauth/callback",
        "vscode://evil.extension/callback",
        "javascript:alert(1)"
    ])("still refuses %s", async (uri) => {
        const { app } = buildApp();
        const { res, body } = await registerClient(app, { redirect_uris: [uri] });
        expect([res.status, body.error]).toEqual([400, "invalid_redirect_uri"]);
    });

    it("still requires PKCE of a loopback client", async () => {
        const { app } = buildApp();
        const { body } = await registerClient(app, { redirect_uris: ["http://localhost:3118/callback"] });
        const res = await app.request(`/api/oauth/authorize?${new URLSearchParams({
            response_type: "code", client_id: String(body.client_id), redirect_uri: "http://localhost:3118/callback",
            resource: "https://talent.sustentalent.com/mcp"
        })}`);
        expect(new URL(res.headers.get("location")!).searchParams.get("error_description")).toMatch(/code_challenge is required/);
    });
});
