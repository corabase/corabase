/**
 * Which requests are given up when their client goes while they wait for a
 * database connection: those on an application's rows. A write to the
 * accounts is not, whose own steps (a hook, an invitation, a session ended)
 * lie before and after it. What giving up does is the driver's:
 * `packages/server-postgres/test/leave-with-client.test.ts`.
 */
import { describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { RestApiGenerator } from "../src/api/rest/api-generator";
import { errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { LEAVES_WITH_CLIENT } from "../src/utils/leave-with-client";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { tablesFromCollections } from "./helpers/tables";

const id = { type: "string", name: "Id", isId: "uuid" } as const;
const TABLES = tablesFromCollections([
    { slug: "posts", name: "Posts", table: "posts", properties: { id, title: { type: "string", name: "Title" } }, securityRules: [] },
    { slug: "users", name: "Users", table: "users", auth: { enabled: true }, properties: { id, email: { type: "string", name: "Email" } }, securityRules: [] }
]);

/** The signals the request's driver was given for one request. */
async function told(method: string, path: string, body?: unknown, signal?: AbortSignal) {
    const leaves = jest.fn<(signal: () => AbortSignal) => void>();
    const driver = Object.assign(fakeDataDriver({
        fetchCollection: async () => [], fetchOne: async () => undefined, count: async () => 0,
        save: async () => ({ id: "a" }), delete: async () => undefined, updateMany: async () => [], batchWrite: async () => []
    }), { [LEAVES_WITH_CLIENT]: leaves });
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/*", async (c, next) => { c.set("driver", driver); await next(); });
    app.route("/", new RestApiGenerator(TABLES, driver).generateRoutes());
    await app.request(new Request(`http://localhost${path}`, {
        method, signal, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body)
    }));
    return leaves.mock.calls.map(([of]) => of());
}

describe("the requests that leave with their client", () => {
    it.each([["GET", "/posts", undefined], ["GET", "/posts/a", undefined], ["GET", "/posts/count", undefined], ["POST", "/posts", { title: "a" }],
        ["PATCH", "/posts/bulk", { updates: [{ id: "a", data: { title: "b" } }] }],
        ["POST", "/_batch", { operations: [{ op: "create", table: "posts", values: { title: "a" } }] }]
    ])("%s %s", async (method, path, body) => {
        const gone = new AbortController();
        const signals = await told(method, path, body, gone.signal);
        expect(signals.map((of) => of.aborted)).toContain(false);
        gone.abort();
        expect(signals.map((of) => of.aborted)).not.toContain(false);
    });

    it.each([["POST", "/users", { email: "a@example.com" }], ["DELETE", "/users/a", undefined],
        ["POST", "/_batch", { operations: [{ op: "delete", table: "users", id: "a" }, { op: "create", table: "posts", values: { title: "a" } }] }]
    ])("not %s %s", async (method, path, body) => {
        expect(await told(method, path, body)).toEqual([]);
    });
});
