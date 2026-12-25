/**
 * What the OAuth endpoints answer a body that is not what they read. Anyone
 * can send one, so none of it is a server error: a 500 is a page for the
 * operator, and tells the client to try again.
 */
import { configureJwt } from "../src/auth/jwt";
import { buildApp, connectedClient, rpc, REDIRECT, JWT_SECRET } from "./helpers/mcp-harness";

configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" });

describe("POST /oauth/register", () => {
    const register = (body: string) => buildApp().app.request("/api/oauth/register", {
        method: "POST", headers: { "Content-Type": "application/json" }, body
    });

    it.each(["null", "true", "7", "\"text\"", "[]", "[null]", "{}", ""])("refuses the body %j", async (body) => {
        const res = await register(body);
        expect(res.status).toBe(400);
        expect((await res.json() as { error: string }).error).toMatch(/^invalid_(client_metadata|redirect_uri)$/);
    });

    it.each([
        { redirect_uris: [null] },
        { redirect_uris: [{}] },
        { redirect_uris: { 0: REDIRECT } },
        { redirect_uris: [REDIRECT], grant_types: [null] }
    ])("refuses %j", async (body) => {
        expect((await register(JSON.stringify(body))).status).toBe(400);
    });

    it.each([
        { client_name: null, scope: null, grant_types: null, token_endpoint_auth_method: null },
        { client_name: 7, scope: ["data:read"], grant_types: "authorization_code", token_endpoint_auth_method: {} }
    ])("reads optional fields of the wrong type as absent: %j", async (fields) => {
        expect((await register(JSON.stringify({ redirect_uris: [REDIRECT], ...fields }))).status).toBe(201);
    });
});

describe("the form endpoints", () => {
    const form = { "Content-Type": "application/x-www-form-urlencoded" };
    const basic = (credentials: string) => `Basic ${Buffer.from(credentials).toString("base64")}`;
    const BODIES: Array<[string, Record<string, string>, string]> = [
        ["no body", {}, ""],
        ["JSON", { "Content-Type": "application/json" }, "null"],
        ["multipart with no boundary", { "Content-Type": "multipart/form-data" }, "x"],
        ["multipart cut short", { "Content-Type": "multipart/form-data; boundary=b" },
            "--b\r\nContent-Disposition: form-data; name=\"grant_type\"\r\n\r\nauth"],
        ["Basic that is not base64", { ...form, Authorization: "Basic %%%" }, "grant_type=refresh_token&token=t"],
        ["Basic with a broken escape", { ...form, Authorization: basic("%zz:%zz") }, "grant_type=refresh_token&token=t"]
    ];

    it.each(["token", "revoke", "authorize/decision"].flatMap(path => BODIES.map(body => [path, ...body] as const)))(
        "POST /oauth/%s with %s is the client's mistake", async (path, _name, headers, body) => {
            const res = await buildApp().app.request(`/api/oauth/${path}`, { method: "POST", headers, body: body || undefined });
            // RFC 7009 answers 200 for a token that does not exist.
            expect(path === "revoke" ? [200, 400] : [400, 401]).toContain(res.status);
        }
    );
});

it.each([null, true, 7, "text", [], [null]])("POST /mcp answers the JSON-RPC message %j without failing", async (message) => {
    const { app } = buildApp();
    const { accessToken } = await connectedClient(app);
    expect((await rpc(app, accessToken, message)).status).toBeLessThan(500);
});

// A model that encodes its arguments twice sends a string. Read as an object
// its characters were the arguments: `"0", "1", "2" are not arguments of …`.
it.each(["{\"table\":\"candidates\"}", ["candidates"], 7, true])("tools/call with the arguments %j tells the model to send an object", async (args) => {
    const { app } = buildApp();
    const { accessToken } = await connectedClient(app);
    const res = await rpc(app, accessToken, {
        jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query_table", arguments: args }
    });
    const { result } = await res.json() as { result: { isError?: boolean; content: { text: string }[] } };
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toContain("must be a JSON object");
});
