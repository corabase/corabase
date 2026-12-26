/**
 * The id of a row, as a model sends it. Left out, it read the row "undefined";
 * an object, "[object Object]"; and one column of a two-column key "no row
 * with id", where REST says how such a key is written.
 */
import { beforeEach, describe, expect, it } from "@jest/globals";
import type { Hono } from "hono";
import { compileTables } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { configureJwt } from "../src/auth/jwt";
import { buildApp, connectedClient, JWT_SECRET, rpc, stubDriver } from "./helpers/mcp-harness";

configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" });

const tables = compileTables([
    defineTable("orders", { columns: { id: col.integer().primaryKey(), note: col.text() }, rls: "admin-only" }),
    defineTable("lines", { columns: { order_id: col.integer().primaryKey(), sku: col.text().primaryKey(), qty: col.integer() }, rls: "admin-only" })
]);

let app: Hono;
let accessToken: string;
let calls: ReturnType<typeof stubDriver>["calls"];
beforeEach(async () => {
    const stub = stubDriver();
    calls = stub.calls;
    ({ app } = buildApp({ driver: stub.driver, tables }));
    ({ accessToken } = await connectedClient(app, { scope: "data:read data:write data:delete" }));
});

const call = async (name: string, args: Record<string, unknown>) => {
    const res = await rpc(app, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const { result } = await res.json() as { result: { isError?: boolean; content: { text: string }[] } };
    return { failed: result.isError === true, text: result.content[0].text };
};
const withData = (name: string) => name === "update_row" ? { data: { note: "x" } } : {};

describe.each(["get_row", "update_row", "delete_row"])("%s", (name) => {
    it("asks for an id that was left out, and reads no row", async () => {
        for (const args of [{}, { id: null }, { id: "" }]) {
            const answer = await call(name, { table: "orders", ...args, ...withData(name) });
            expect(answer).toEqual({ failed: true, text: expect.stringContaining("`id` is needed") });
        }
        expect(calls).toEqual([]);
    });

    it("refuses an id that is no id", async () => {
        for (const id of [{ id: 1 }, [1], true]) {
            const answer = await call(name, { table: "orders", id, ...withData(name) });
            expect(answer).toEqual({ failed: true, text: expect.stringContaining("`id` must be text") });
        }
        expect(calls).toEqual([]);
    });

    it("takes a number", async () => {
        expect((await call(name, { table: "orders", id: 0, ...withData(name) })).failed).toBe(false);
        expect(calls[0].args).toMatchObject({ id: "0" });
    });

    it("says how a key of two columns is written", async () => {
        const data = name === "update_row" ? { data: { qty: 1 } } : {};
        for (const id of ["1", { order_id: 1, sku: "a" }, undefined]) {
            const answer = await call(name, { table: "lines", id, ...data });
            expect(answer).toEqual({ failed: true, text: expect.stringContaining("<order_id>:::<sku>") });
        }
        expect(calls).toEqual([]);
        expect((await call(name, { table: "lines", id: "1:::a", ...data })).failed).toBe(false);
    });
});

describe("create_row", () => {
    it("keeps an explicit id of 0", async () => {
        await call("create_row", { table: "orders", id: 0, data: { note: "x" } });
        expect(calls.find(({ method }) => method === "save")?.args).toMatchObject({ id: "0" });
    });
});

describe("the tools' schemas", () => {
    it("say how an id is written", async () => {
        const res = await rpc(app, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/list" });
        const { result } = await res.json() as { result: { tools: { name: string; inputSchema: { properties: Record<string, { description?: string }> } }[] } };
        for (const name of ["get_row", "update_row", "delete_row"]) {
            expect(result.tools.find(tool => tool.name === name)?.inputSchema.properties.id.description).toContain(":::");
        }
    });
});
