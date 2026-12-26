/**
 * A backend can add tools of its own to `/mcp` and keep the data tools
 * (`mcp.extraTools`), where `mcp.tools` replaces them.
 *
 * - Added tools are listed after the data tools, or after an app's own
 *   `tools` when it brings those, and are callable beside them.
 * - Each is offered by its `requiredScope`, like every other tool, and is
 *   wrapped as an app's own tools are: it refuses an argument it does not
 *   declare, and one that declares `confirm` takes two calls.
 * - `mcpCallerDriver(ctx)` hands a tool the caller's RLS-scoped driver, the
 *   one the data tools use.
 * - A name another served tool has is refused when the routes are built, and
 *   a tool whose scope the vocabulary never grants is reported, not hidden.
 */
import { describe, it, expect, beforeAll, jest } from "@jest/globals";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { configureJwt, generateMcpAccessToken } from "../src/auth/jwt";
import { mcpCallerDriver, type McpToolDefinition } from "../src/mcp/mcp-tools";
import type { McpScopeVocabulary } from "../src/mcp/oauth-metadata";
import { logger } from "../src/utils/logger";
import { routeByTable } from "../src/services/routed-driver";
import { fakeDataDriver } from "./helpers/server-b-fakes";
import { buildApp, rpc, stubDriver, PUBLIC_URL } from "./helpers/mcp-harness";

beforeAll(() => {
    configureJwt({ secret: "mcp-extra-tools-test-secret-1234567890-abcdefg", accessExpiresIn: "1h" });
});

const token = (scope: string, roles: string[] = []) => generateMcpAccessToken({
    uid: "account-1", roles, scope, clientId: "c", aud: `${PUBLIC_URL}/mcp`, iss: PUBLIC_URL
}, 3600);

async function call(app: Parameters<typeof rpc>[0], bearer: string, method: string, params: Record<string, unknown> = {}) {
    const res = await rpc(app, bearer, { jsonrpc: "2.0", id: 1, method, params });
    return await res.json() as { result?: Record<string, unknown>; error?: { code: number; message: string } };
}

const names = (result: Record<string, unknown> | undefined) =>
    (result?.tools as { name: string }[]).map(tool => tool.name);

/** A read-only tool that reads through the caller's own driver. */
const SHORTLIST: McpToolDefinition = {
    name: "shortlist",
    title: "Shortlist candidates",
    description: "The candidates in a stage.",
    inputSchema: { type: "object", properties: { stage: { type: "string" } }, additionalProperties: false },
    requiredScope: "data:read",
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, ctx) {
        const db = await mcpCallerDriver(ctx);
        const rows = await db.fetchCollection({ path: "candidates", filter: { stage: ["==", args.stage] } });
        return { count: rows.length };
    }
};

/** A tool that changes something, so only a write grant is offered it. */
const ARCHIVE: McpToolDefinition = {
    name: "archive_stage",
    description: "Archive every candidate in a stage.",
    inputSchema: { type: "object", properties: { stage: { type: "string" } }, additionalProperties: false },
    requiredScope: "data:write",
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run() { return { archived: 0 }; }
};

describe("added tools", () => {
    it("are listed after the data tools, which stay", async () => {
        const { app } = buildApp({ extraTools: [SHORTLIST] });
        const { result } = await call(app, await token("data:read"), "tools/list");
        const listed = names(result);
        expect(listed).toContain("query_table");
        expect(listed).toContain("count_rows");
        expect(listed[listed.length - 1]).toBe("shortlist");
        expect((result?.tools as { name: string; title?: string; annotations?: unknown }[]).at(-1))
            .toMatchObject({ title: "Shortlist candidates", annotations: SHORTLIST.annotations });
    });

    it("are listed after an app's own tools, when it brings them", async () => {
        const own: McpToolDefinition = { ...SHORTLIST, name: "own_tool", title: undefined };
        const { app } = buildApp({ tools: [own], extraTools: [SHORTLIST] });
        const { result } = await call(app, await token("data:read"), "tools/list");
        expect(names(result)).toEqual(["own_tool", "shortlist"]);
    });

    it("are offered by their scope, like every other tool", async () => {
        const { app } = buildApp({ extraTools: [SHORTLIST, ARCHIVE] });
        const read = names((await call(app, await token("data:read"), "tools/list")).result);
        expect(read).toContain("shortlist");
        expect(read).not.toContain("archive_stage");
        expect(read).not.toContain("create_row");

        const refused = await call(app, await token("data:read"), "tools/call", { name: "archive_stage", arguments: { stage: "x" } });
        expect(refused.error?.message).toContain("data:write");

        const write = names((await call(app, await token("data:read data:write"), "tools/list")).result);
        expect(write).toEqual(expect.arrayContaining(["shortlist", "archive_stage", "create_row"]));
    });

    it("run as the caller, through the caller's RLS-scoped driver", async () => {
        const stub = stubDriver();
        const { app } = buildApp({ driver: stub.driver, extraTools: [SHORTLIST] });
        const ran = await call(app, await token("data:read", ["editor"]), "tools/call",
            { name: "shortlist", arguments: { stage: "interview" } });
        expect(ran.result?.structuredContent).toEqual({ count: 1 });
        expect(stub.scopedAs).toEqual([expect.objectContaining({ uid: "account-1", roles: ["editor"], isAnonymous: false })]);
        expect(stub.calls).toEqual([{ method: "fetchCollection", args: { path: "candidates", filter: { stage: ["==", "interview"] } } }]);
    });

    it("refuse an argument they do not declare", async () => {
        const { app } = buildApp({ extraTools: [SHORTLIST] });
        const ran = await call(app, await token("data:read"), "tools/call", { name: "shortlist", arguments: { status: "x" } });
        expect(ran.result?.isError).toBe(true);
        expect(JSON.stringify(ran.result?.content)).toContain('\\"status\\" is not an argument of shortlist');
    });

    it("take two calls when they declare confirm", async () => {
        let runs = 0;
        const confirmed: McpToolDefinition = {
            ...ARCHIVE,
            async confirm(args) { return { summary: `Archive every candidate in ${String(args.stage)}.` }; },
            async run() { runs++; return { archived: 3 }; }
        };
        const { app } = buildApp({ extraTools: [confirmed] });
        const bearer = await token("data:read data:write");
        const first = await call(app, bearer, "tools/call", { name: "archive_stage", arguments: { stage: "rejected" } });
        expect(runs).toBe(0);
        expect(JSON.stringify(first.result)).toContain("Archive every candidate in rejected.");
    });
});

describe("a tool list that cannot be served", () => {
    it("is refused when an added tool takes a data tool's name", () => {
        expect(() => buildApp({ extraTools: [{ ...SHORTLIST, name: "query_table" }] }))
            .toThrow('Two tools are named "query_table"');
    });

    it("is refused when two added tools share a name", () => {
        expect(() => buildApp({ extraTools: [SHORTLIST, { ...ARCHIVE, name: "shortlist" }] }))
            .toThrow('Two tools are named "shortlist"');
    });

    it("says so when the vocabulary never grants an added tool's scope", () => {
        const said: string[] = [];
        const spy = jest.spyOn(logger, "warn").mockImplementation((msg: unknown) => { said.push(String(msg)); });
        try {
            const readOnly: McpScopeVocabulary = {
                supported: [{ scope: "data:read", description: "Read" }],
                defaultScope: "data:read"
            };
            buildApp({ vocabulary: readOnly, extraTools: [SHORTLIST, ARCHIVE] });
        } finally {
            spy.mockRestore();
        }
        expect(said.filter(line => line.includes("[mcp] Tool"))).toEqual([
            expect.stringContaining('"archive_stage" needs the scope "data:write"')
        ]);
    });
});

describe("the caller's driver over a database whose driver cannot run as a user", () => {
    const caller = { uid: "account-1", roles: [], scopes: ["data:read"], clientId: "c" };
    const owners = jest.fn(async () => [{ secret: "every row" }]);
    const main = Object.assign(fakeDataDriver(), {
        withAuth: async () => fakeDataDriver({ fetchCollection: async () => [{ own: "row" }] })
    });
    const unscopable = fakeDataDriver({ fetchCollection: owners });
    const routed = routeByTable({ defaultDriver: main, all: [main, unscopable], serving: path => path === "events" ? unscopable : main });
    const [events] = compileSchema([defineTable("events", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" })]);

    it("refuses that database's tables, however they are named, and serves the others", async () => {
        const ctx = { driver: routed, tables: [], caller };
        await expect(mcpCallerDriver(ctx, events.descriptor)).rejects.toThrow(/cannot run as the caller/);
        const db = await mcpCallerDriver(ctx);
        expect(await db.fetchCollection({ path: "posts" })).toEqual([{ own: "row" }]);
        await expect((async () => db.fetchCollection({ path: "events" }))()).rejects.toMatchObject({ statusCode: 501, code: "NOT_SUPPORTED" });
        await expect(mcpCallerDriver({ ...ctx, driver: unscopable })).rejects.toThrow(/cannot run as the caller/);
        expect(owners).not.toHaveBeenCalled();
    });
});
