/**
 * A filter value the column's type cannot hold is the model's to correct. Over
 * MCP it answered "This is an internal error, not a problem with the request
 * … Try again later", so the model sent the same value again.
 */
import { describe, expect, it } from "@jest/globals";
import { configureJwt } from "../src/auth/jwt";
import { buildApp, connectedClient, JWT_SECRET, rpc, stubDriver } from "./helpers/mcp-harness";

configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" });

/** A tool call whose read fails with `pg`, wrapped the way drizzle wraps it. */
async function answerTo(pg: { code: string; message: string }): Promise<{ isError?: boolean; content: { text: string }[] }> {
    const { driver } = stubDriver();
    driver.fetchCollection = async () => {
        throw Object.assign(new Error("Failed query: select \"id\" from \"candidates\"\nparams: 1.5"), {
            cause: Object.assign(new Error(pg.message), { code: pg.code })
        });
    };
    const { app } = buildApp({ driver });
    const { accessToken } = await connectedClient(app);
    const res = await rpc(app, accessToken, {
        jsonrpc: "2.0", id: 1, method: "tools/call",
        params: { name: "query_table", arguments: { table: "candidates" } }
    });
    return (await res.json() as { result: { isError?: boolean; content: { text: string }[] } }).result;
}

describe("a tool call the database refused a value of", () => {
    it("names the value and the type, as REST does", async () => {
        const result = await answerTo({ code: "22P02", message: "invalid input syntax for type integer: \"1.5\"" });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toBe("\"1.5\" is not a valid integer.");
    });

    it("still masks a failure that is the server's", async () => {
        const result = await answerTo({ code: "42P01", message: "relation \"candidates\" does not exist" });
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("internal error");
        expect(result.content[0].text).not.toContain("candidates");
    });
});
