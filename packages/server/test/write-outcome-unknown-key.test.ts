/**
 * `504 WRITE_OUTCOME_UNKNOWN` names the `Idempotency-Key` to send the write
 * again with, when doing so is safe: the caller may not know the key its SDK
 * made. A key the server did not keep is not named, since a write sent again
 * under it would be done twice.
 */
import { Hono } from "hono";
import type { DataDriver } from "@corabase/types";
import { RestApiGenerator } from "../src/api/rest/api-generator";
import { ApiError, errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { tablesFromCollections } from "./helpers/tables";

const unknown = () => new ApiError(504, "WRITE_OUTCOME_UNKNOWN", "Lost while it was being committed.");

function appWith({ fails = unknown, uid = "user-1", records = true }: { fails?: () => Error; uid?: string | null; records?: boolean } = {}) {
    const fail = async () => { throw fails(); };
    const row = { id: 1, title: "old" };
    const writes: Partial<DataDriver> = {
        save: fail, saveMany: fail, delete: fail, deleteMany: fail, updateMany: fail,
        updateWhere: fail, deleteWhere: fail, batchWrite: fail,
        fetchOne: async () => row, fetchCollection: async () => [row]
    };
    const driver = fakeDataDriver({
        key: "postgres",
        initialised: true,
        admin: { executeSql: async (sql) => /^\s*INSERT INTO/i.test(sql) ? [{ lease: "2026-01-01 00:00:00+00" }] : [] },
        ...writes,
        ...(records ? { recordingOutcome: () => fakeDataDriver({ key: "postgres", initialised: true, ...writes }) } : {})
    });
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/*", async (c, next) => {
        c.set("driver", driver);
        if (uid !== null) c.set("user", { uid });
        await next();
    });
    app.route("/", new RestApiGenerator(tablesFromCollections([
        { slug: "posts", name: "Posts", singularName: "Post", properties: { title: { type: "string" } } }
    ]), driver).generateRoutes());
    return async (method: string, path: string, body?: unknown, key?: string) => {
        const answer = await app.request(path, {
            method,
            headers: { "Content-Type": "application/json", ...(key ? { "Idempotency-Key": key } : {}) },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        });
        const { error } = await answer.json() as { error: { code: string; message: string; details?: unknown } };
        return { status: answer.status, retryAfter: answer.headers.get("Retry-After"), ...error };
    };
}

const WRITES: [string, string, string, unknown][] = [
    ["a create", "POST", "/posts", { title: "a" }],
    ["a bulk create", "POST", "/posts/bulk", { rows: [{ title: "a" }] }],
    ["an update", "PATCH", "/posts/1", { title: "a" }],
    ["a bulk update", "PATCH", "/posts/bulk", { updates: [{ id: 1, data: { title: "a" } }] }],
    ["a filtered update", "PATCH", "/posts/bulk", { where: { title: ["==", "a"] }, data: { title: "b" } }],
    ["a delete", "DELETE", "/posts/1", undefined],
    ["a bulk delete", "POST", "/posts/bulk/delete", { ids: [1] }],
    ["a filtered delete", "POST", "/posts/bulk/delete", { where: { title: ["==", "a"] } }],
    ["a batch", "POST", "/_batch", { operations: [{ op: "create", table: "posts", values: { title: "a" } }] }]
];

describe("a write whose outcome is unknown", () => {
    it.each(WRITES)("%s: names the key it was sent with", async (_name, method, path, body) => {
        expect(await appWith()(method, path, body, "mut-1")).toMatchObject({
            status: 504, code: "WRITE_OUTCOME_UNKNOWN", retryAfter: expect.any(String), details: { idempotencyKey: "mut-1" }
        });
    });

    it.each<[string, Parameters<typeof appWith>[0], string | undefined]>([
        ["it was sent with none", {}, undefined],
        ["nobody is signed in, whose keys are not kept", { uid: null }, "mut-1"],
        ["the write does not record its answer itself", { records: false }, "mut-1"]
    ])("names no key when %s", async (_why, options, key) => {
        const answer = await appWith(options)("POST", "/posts", { title: "a" }, key);
        expect(answer).toMatchObject({ status: 504, code: "WRITE_OUTCOME_UNKNOWN" });
        expect(answer.details).toBeUndefined();
    });

    it("names no key when it is the outcome of a transaction of a hook's own, which the key does not cover", async () => {
        const beside = () => Object.assign(new ApiError(504, "WRITE_OUTCOME_UNKNOWN", "Look first."), { cause: unknown() });
        const answer = await appWith({ fails: beside })("POST", "/posts", { title: "a" }, "mut-1");
        expect(answer).toMatchObject({ status: 504, code: "WRITE_OUTCOME_UNKNOWN", message: "Look first.", retryAfter: expect.any(String) });
        expect(answer.details).toBeUndefined();
    });

    it("a write known not to be stored names none", async () => {
        const answer = await appWith({ fails: () => ApiError.databaseUnavailable() })("POST", "/posts", { title: "a" }, "mut-1");
        expect(answer).toMatchObject({ status: 503, code: "DATABASE_UNAVAILABLE" });
        expect(answer.details).toBeUndefined();
    });

    it("says to send it again only with a key it names", async () => {
        const { message } = await appWith({
            fails: () => Object.assign(new Error("Connection terminated unexpectedly"), { code: "ECONNRESET", query: "insert into posts values (1)" }), uid: null
        })("POST", "/posts", { title: "a" }, "mut-1");
        expect(message).toMatch(/details.*idempotencyKey/);
    });
});
