import { describe, expect, it } from "@jest/globals";
import { Hono, type MiddlewareHandler } from "hono";
import { col, defineRpc, defineTable, json, type AnyRpcDef } from "@corabase/types";

import { generateOpenApiSpec } from "../src/api/openapi-generator";
import type { HonoEnv } from "../src/api/types";
import { errorHandler } from "../src/api/errors";
import { loadOpenApiGenerator, mountOpenApiDocs } from "../src/init/docs";
import { compileSchemaDefs } from "../src/schema/load-schema";
import { openApiDocument } from "./helpers/server-b-g1-openapi";

/**
 * A declared RPC is a route, `POST /rpc/{name}`, and the document named none.
 * Each caller is described the ones they may call: naming the others would
 * publish what the backend can do to somebody it answers 401.
 */

const { descriptors: tables } = compileSchemaDefs([
    defineTable("notes", { columns: { id: col.serial().primaryKey() }, rls: [{ operation: "select", access: "public" }] })
]);
const rpc: AnyRpcDef[] = [
    defineRpc("get_proposal", {
        access: "public",
        description: "The proposal behind a share link.",
        args: { token: json.string().required().validate({ max: 64 }), limit: json.number() }
    }),
    defineRpc("my_totals", { access: "authenticated" }),
    defineRpc("close_month", { access: "authenticated", write: true, args: { month: json.date() } })
];
const spec = openApiDocument(generateOpenApiSpec(tables, { rpc }));

describe("a declared RPC in the document", () => {
    it("is a POST with its named arguments as the body", () => {
        const operation = spec.paths["/rpc/get_proposal"]?.post;
        expect(operation?.description).toMatch(/^The proposal behind a share link\./);
        expect(operation?.requestBody?.required).toBe(true);
        expect(operation?.requestBody?.content["application/json"].schema).toEqual({
            type: "object",
            properties: { token: { type: "string", maxLength: 64 }, limit: { type: "number" } },
            required: ["token"],
            additionalProperties: false
        });
    });

    it("needs no body when no argument is required", () => {
        expect(spec.paths["/rpc/my_totals"]?.post?.requestBody?.required).toBe(false);
        expect(spec.paths["/rpc/close_month"]?.post?.requestBody?.required).toBe(false);
    });

    it("says that a public one needs no credential", () => {
        expect(spec.paths["/rpc/get_proposal"]?.post?.security).toEqual([{ bearerAuth: [] }, {}]);
        expect(spec.paths["/rpc/my_totals"]?.post?.security).toBeUndefined();
    });

    it("lists a conflict only where the function may write", () => {
        expect(Object.keys(spec.paths["/rpc/close_month"]?.post?.responses ?? {})).toEqual(expect.arrayContaining(["409", "413", "504"]));
        expect(Object.keys(spec.paths["/rpc/my_totals"]?.post?.responses ?? {})).not.toContain("409");
    });
});

/** The caller a test names: nobody, a person, or a key holding `x-scopes`. */
const fakeAuth: MiddlewareHandler<HonoEnv> = async (c, next) => {
    const scopes = c.req.header("x-scopes");
    if (c.req.header("x-person") || scopes) c.set("user", { uid: "u-1", roles: [] });
    if (scopes) c.set("scopes", scopes.split(","));
    return next();
};

describe("the RPCs /api/docs describes", () => {
    const named = async (headers: Record<string, string>): Promise<string[]> => {
        const app = new Hono<HonoEnv>();
        app.onError(errorHandler);
        mountOpenApiDocs(app, "/api", {
            enableSwagger: undefined,
            serverTables: tables,
            rpc,
            requireAuth: true,
            adminGate: [],
            generate: await loadOpenApiGenerator(),
            audience: { authenticate: [fakeAuth], available: true, publicTables: true }
        });
        // The one asked about last: the documents of the others are cached by then.
        const others: Record<string, string>[] = [{ "x-person": "1" }, {}, { "x-scopes": "data:read,data:write" }];
        for (const other of others) {
            await (await app.request("/api/docs", { headers: other })).text();
        }
        const document: unknown = await (await app.request("/api/docs", { headers })).json();
        return Object.keys(openApiDocument(document).paths).filter(path => path.startsWith("/rpc/")).map(path => path.slice(5));
    };

    it("are the public ones for a caller with no credential", async () => {
        expect(await named({})).toEqual(["get_proposal"]);
    });

    it("are all of them for a signed-in person", async () => {
        expect(await named({ "x-person": "1" })).toEqual(["get_proposal", "my_totals", "close_month"]);
    });

    it("are those a key's scopes reach", async () => {
        expect(await named({ "x-scopes": "data:read" })).toEqual(["get_proposal", "my_totals"]);
        expect(await named({ "x-scopes": "data:read:notes" })).toEqual([]);
    });
});
