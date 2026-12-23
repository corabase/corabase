/**
 * A `bytea` is base64 text on every door, both ways: what a read serves is
 * what a write takes. It was served as `{ type: "Buffer", data: [...] }`, and
 * sending that back, or reverting to any version, stored that JSON in place
 * of the bytes.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "@jest/globals";
import { Hono, type MiddlewareHandler } from "hono";
import { compileSchema } from "@corabase/common";
import { createHistoryRoutes, type HonoEnv } from "@corabase/server";
import { col, defineRpc, defineTable, json, rel, type AnyTableDef } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { ADMIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const folders: AnyTableDef = defineTable("folders", {
    columns: { id: col.integer().primaryKey(), icon: col.bytea() },
    relations: {
        files: rel.hasMany(() => files, { foreignKey: "folder_id" }),
        marks: rel.manyToMany(() => marks, { through: "folder_marks", sourceKey: "folder_id", targetKey: "mark_id", pivot: { seal: col.bytea() } })
    },
    rls: "admin-only"
});
const files: AnyTableDef = defineTable("files", {
    columns: { id: col.integer().primaryKey(), name: col.text(), data: col.bytea(), preset: col.bytea().default("\\x00ff") },
    relations: { folder: rel.belongsTo(() => folders, { localKey: "folder_id" }) },
    history: true,
    rls: "admin-only"
});
const marks: AnyTableDef = defineTable("marks", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const DEFS = [folders, files, marks];

/** Bytes whose base64 has a character of each alphabet's own, and padding. */
const HEX = "fbefbe00ff";
const B64 = "++++AP8=";
const URL_SAFE = "----AP8";
const OLD_FORM = { type: "Buffer", data: [0xfb, 0xef, 0xbe, 0x00, 0xff] };

let s: PgliteStand;
let history: Hono<HonoEnv>;
let rpc: Hono<HonoEnv>;
beforeAll(async () => {
    s = await pgliteStand(DEFS, `
        CREATE FUNCTION echo(b bytea) RETURNS bytea LANGUAGE sql STABLE AS 'SELECT b';
        CREATE FUNCTION sizes(b bytea, OUT size int, OUT bytes bytea, OUT many bytea[]) LANGUAGE sql STABLE AS 'SELECT length(b), b, ARRAY[b, NULL]';
    `);
    const asAdmin: MiddlewareHandler<HonoEnv> = async (c, next) => {
        c.set("user", ADMIN);
        c.set("driver", await s.driver.withAuth(ADMIN));
        await next();
    };
    const service = s.driver.historyService;
    if (!service) throw new Error("the stand has no history service");
    history = new Hono<HonoEnv>();
    history.onError(errorHandler);
    history.use("*", asAdmin);
    history.route("/", createHistoryRoutes({ historyService: service, driver: s.driver, tables: () => ({ descriptors: compileSchema(DEFS).map(table => table.descriptor) }) }));
    rpc = new Hono<HonoEnv>();
    rpc.route("/", createRpcRouter({ rpc: ["echo", "sizes"].map(name => defineRpc(name, { access: "public", args: { b: json.string() } })), auth: asAdmin }));
}, 60_000);
beforeEach(async () => {
    await s.db.exec(`
        TRUNCATE folders, files, marks, folder_marks, cora.entity_history CASCADE;
        INSERT INTO folders VALUES (1, '\\x${HEX}');
        INSERT INTO marks VALUES (1), (2);
        INSERT INTO folder_marks (folder_id, mark_id, seal) VALUES (1, 1, '\\x${HEX}');
        INSERT INTO files (id, name, data, folder_id) VALUES (1, 'a', '\\x${HEX}', 1), (2, 'b', '\\x68656c6c6f', 1), (3, 'c', '\\x', 1), (4, 'd', NULL, 1);`);
});
afterAll(() => s.close());

const get = async (path: string) => {
    const { status, body } = await s.rest(ADMIN, path);
    expect({ path, status, body }).toMatchObject({ status: 200 });
    return body;
};
const ids = async (path: string) => (await get(path)).data?.map(row => row.id);
const where = (value: unknown) => s.rest(ADMIN, "files/query", "POST", { where: value, orderBy: "id:asc" });
const stored = async (id = 1) => (await s.rows(`SELECT encode(data, 'hex') AS hex FROM files WHERE id = ${id}`))[0]?.hex;
const call = async (app: Hono<HonoEnv>, path: string, method = "GET", body?: unknown): Promise<{ status: number; body: Row }> => {
    const response = await app.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
    const answer: Row = await response.json();
    return { status: response.status, body: answer };
};

describe("a bytea is served as base64", () => {
    it("by a list, a row, an include, a link's own columns and the in-process SDK", async () => {
        expect((await get("files?orderBy=id:asc")).data?.map(row => row.data)).toEqual([B64, "aGVsbG8=", "", null]);
        expect(await get("files/1?include=folder")).toMatchObject({ data: B64, folder: { icon: B64 } });
        const folder = await get("folders/1?include=files,marks");
        expect(folder).toMatchObject({ icon: B64, files: expect.arrayContaining([expect.objectContaining({ id: 1, data: B64 })]) });
        expect(folder.marks).toEqual([{ id: 1, _pivot: { seal: B64 } }]);
        expect(await (await s.sdk(ADMIN)).files.findById(1)).toMatchObject({ data: B64 });
        expect(await (await s.sdk()).files.findById(1)).toMatchObject({ data: B64 });
    });

    it("by an aggregate", async () => {
        const [distinct] = (await get("files/aggregate?select=distinct(data)")).data ?? [];
        expect(Object.values(distinct)).toEqual([["", "aGVsbG8=", B64]]);
        const groups = (await get("files/aggregate?select=mode(data)&groupBy=data")).data ?? [];
        expect(groups.map(group => group.data).sort()).toEqual(["", B64, "aGVsbG8=", null].sort());
        for (const group of groups) expect(Object.values(group)).toEqual([group.data, group.data]);
    });

    it("to a live reader", async () => {
        const heard: (Row | null)[] = [];
        const settle = () => new Promise(resolve => setTimeout(resolve, 300));
        const stop = s.driver.listenOne!({ path: "files", id: 1, onUpdate: row => heard.push(row) });
        await settle();
        await s.rest(ADMIN, "files/1", "PATCH", { data: "aGVsbG8=" });
        await settle();
        stop();
        expect(heard[0]).toMatchObject({ data: B64 });
        expect(heard.at(-1)).toMatchObject({ data: "aGVsbG8=" });
    });
});

describe("a bytea is taken as base64", () => {
    it.each([
        ["as it is served", B64],
        ["without its padding", "++++AP8"],
        ["in the URL-safe alphabet", URL_SAFE],
        ["in lines, as `openssl` and Postgres print it", "++++\r\nAP8=\n"],
        ["as a data URL", `data:application/octet-stream;base64,${B64}`],
        ["as a file's data URL", `data:image/png;base64,${B64}`],
        ["as a client of 0.43 sends what it read", OLD_FORM]
    ])("%s", async (_how, value) => {
        expect(await s.rest(ADMIN, "files/2", "PATCH", { data: value })).toMatchObject({ status: 200, body: { data: B64 } });
        expect(await stored(2)).toBe(HEX);
    });

    it("by every door that writes", async () => {
        const row = { name: "n", data: B64 };
        expect(await s.rest(ADMIN, "files", "POST", { id: 10, ...row })).toMatchObject({ status: 201, body: { data: B64 } });
        expect(await s.rest(ADMIN, "files/bulk", "POST", { rows: [{ id: 11, ...row }, { id: 12, ...row }] })).toMatchObject({ body: { data: [{ data: B64 }, { data: B64 }] } });
        expect(await s.rest(ADMIN, "files/bulk", "PATCH", { updates: [{ id: 2, data: { data: B64 } }] })).toMatchObject({ body: { data: [{ id: 2, data: B64 }] } });
        expect(await s.rest(ADMIN, "files?on_conflict=id", "POST", { id: 3, ...row })).toMatchObject({ body: { id: 3, data: B64 } });
        const sdk = await s.sdk(ADMIN);
        expect(await sdk.files.create({ id: 13, ...row })).toMatchObject({ data: B64 });
        expect(await sdk.files.create({ id: 14, name: "n", data: Buffer.from(HEX, "hex") })).toMatchObject({ data: B64 });
        expect(await sdk.files.create({ id: 15, name: "n", data: new Uint8Array(Buffer.from(HEX, "hex")) })).toMatchObject({ data: B64 });
        expect(await s.rows(`SELECT id, encode(data, 'hex') AS hex FROM files WHERE id IN (2, 3) OR id > 9 ORDER BY id`))
            .toEqual([2, 3, 10, 11, 12, 13, 14, 15].map(id => ({ id, hex: HEX })));

        expect(await s.rest(ADMIN, "folders/1", "PATCH", { marks: [{ id: 2, _pivot: { seal: B64 } }] })).toMatchObject({ status: 200 });
        expect(await s.rows("SELECT mark_id, encode(seal, 'hex') AS hex FROM folder_marks")).toEqual([{ mark_id: 2, hex: HEX }]);
    });

    it("and an empty one is no bytes, not none", async () => {
        for (const value of ["", "data:application/octet-stream;base64,", { type: "Buffer", data: [] }]) {
            await s.rest(ADMIN, "files/1", "PATCH", { data: B64 });
            expect(await s.rest(ADMIN, "files/1", "PATCH", { data: value })).toMatchObject({ status: 200, body: { data: "" } });
        }
    });

    it("keeps a declared default the bytes it says", async () => {
        expect(await s.rest(ADMIN, "files", "POST", { id: 20 })).toMatchObject({ status: 201, body: { preset: "AP8=" } });
        expect(await s.rest(ADMIN, "files/bulk", "POST", { rows: [{ id: 21 }, { id: 22 }] })).toMatchObject({ body: { data: [{ preset: "AP8=" }, { preset: "AP8=" }] } });
        expect(await s.rows("SELECT DISTINCT encode(preset, 'hex') AS hex FROM files WHERE id >= 20")).toEqual([{ hex: "00ff" }]);
    });

    it.each([
        ["text", "hello world"], ["a length no base64 has", "aGVsb"], ["too little padding", "aGVsbA="], ["padding in the middle", "aGk=aGk="],
        ["both alphabets", "+-+-"], ["Postgres's hex text", "\\x6869"], ["a data URL that is not base64", "data:text/plain,hello"],
        ["a number", 7], ["a boolean", true], ["a list", [1, 2]], ["bytes by their index", { 0: 1, 1: 2 }], ["no bytes", { type: "Buffer", data: [256] }]
    ])("and %s is refused by the column's name", async (_what, value) => {
        const { status, body } = await s.rest(ADMIN, "files/1", "PATCH", { data: value });
        expect({ status, code: body.error?.code, message: body.error?.message }).toEqual({
            status: 400, code: "VALIDATION_INVALID_VALUE", message: expect.stringContaining("'data'")
        });
        expect(await stored()).toBe(HEX);
    });
});

describe("a filter on a bytea", () => {
    it("compares the bytes the base64 stands for", async () => {
        expect(await ids(`files?data=eq.${encodeURIComponent(B64)}`)).toEqual([1]);
        expect(await ids(`files?data=eq.${URL_SAFE}`)).toEqual([1]);
        expect(await ids(`files?data=in.(aGVsbG8,${URL_SAFE})&orderBy=id:asc`)).toEqual([1, 2]);
        const list = async (value: unknown) => { const { body } = await where(value); return body.data?.map(row => row.id) ?? body; };
        expect(await list({ data: ["!=", B64] })).toEqual([2, 3]);
        expect(await list({ data: ["not-in", [B64, "aGVsbG8="]] })).toEqual([3]);
        expect(await list({ data: [">", "aGVsbG8="] })).toEqual([1]);
        expect(await list({ data: ["<=", "aGVsbG8="] })).toEqual([2, 3]);
        expect(await list({ data: ["==", null] })).toEqual([4]);
        expect(await list({ "folder.icon": ["==", B64] })).toEqual([1, 2, 3, 4]);
    });

    it("and refuses what is no base64", async () => {
        for (const value of [["==", "hello world"], ["in", ["++ +"]], [">", "\\x00"], ["not-in", ["a"]]]) {
            const { status, body } = await where({ data: value });
            expect({ value, status, message: body.error?.message }).toEqual({ value, status: 400, message: expect.stringContaining("'data'") });
        }
    });

    it("pages in the order of the bytes", async () => {
        const walked: unknown[] = [];
        for (let after = ""; walked.length < 10;) {
            const page = await get(`files?orderBy=data:asc&limit=1${after}`);
            walked.push(...(page.data ?? []).map(row => row.id));
            if (!page.meta?.hasMore) break;
            after = `&after=${encodeURIComponent(String(page.meta.nextCursor))}`;
        }
        expect(walked).toEqual([3, 2, 1, 4]);
    });
});

describe("the history of a row with a bytea", () => {
    const versions = async () => {
        const { body } = await call(history, "/files/1/history");
        const entries = body.data;
        if (!Array.isArray(entries)) throw new Error(JSON.stringify(body));
        return entries as { id: string; values: Row; previous_values?: Row }[];
    };

    it("holds base64, and a revert puts the bytes back", async () => {
        await s.rest(ADMIN, "files/1", "PATCH", { name: "first" });
        await s.rest(ADMIN, "files/1", "PATCH", { data: "aGVsbG8=" });
        const [second, first] = await versions();
        expect(second.values.data).toBe("aGVsbG8=");
        expect(second.previous_values?.data).toBe(B64);
        expect(first.values.data).toBe(B64);
        expect(await call(history, `/files/1/history/${first.id}/revert`, "POST")).toMatchObject({ status: 200, body: { data: { data: B64 } } });
        expect(await stored()).toBe(HEX);
    });

    it("serves and restores what 0.43 recorded", async () => {
        await s.rest(ADMIN, "files/1", "PATCH", { name: "first" });
        await s.db.query("UPDATE cora.entity_history SET values = jsonb_set(values, '{data}', $1::jsonb)", [JSON.stringify(OLD_FORM)]);
        await s.db.exec("UPDATE files SET data = '\\x00'");
        const [entry] = await versions();
        expect(entry.values.data).toBe(B64);
        expect(await call(history, `/files/1/history/${entry.id}/revert`, "POST")).toMatchObject({ status: 200 });
        expect(await stored()).toBe(HEX);
    });
});

describe("a SQL function called with a bytea", () => {
    it("is handed the bytes, and answers base64", async () => {
        expect(await call(rpc, "/echo", "POST", { b: URL_SAFE })).toEqual({ status: 200, body: B64 });
        expect(await call(rpc, "/sizes", "POST", { b: B64 })).toEqual({ status: 200, body: { size: 5, bytes: B64, many: [B64, null] } });
        expect(await call(rpc, "/echo", "POST", { b: null })).toEqual({ status: 200, body: null });
        const refused = await call(rpc, "/echo", "POST", { b: "hello world" });
        expect(refused).toMatchObject({ status: 400, body: { error: { code: "RPC_INVALID_ARGUMENT", message: expect.stringContaining("'b'") } } });
    });

    it("while the caller's own SQL keeps what the driver gives", async () => {
        const [row] = await (await s.driver.withAuth(ADMIN)).sql("SELECT data FROM files WHERE id = 1");
        expect(Buffer.from(row.data as Uint8Array).toString("hex")).toBe(HEX);
    });
});
