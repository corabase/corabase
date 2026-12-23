/**
 * A revert writes the columns whose value it changes. It wrote every column of
 * the version, as a read serves them: a timestamp nobody had touched lost its
 * microseconds, and a `numeric` its digits past a double.
 */
import { afterAll, beforeAll, beforeEach, expect, it } from "@jest/globals";
import { Hono, type MiddlewareHandler } from "hono";
import { compileSchema } from "@corabase/common";
import { createHistoryRoutes, type HonoEnv } from "@corabase/server";
import { col, defineTable, json } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const written: string[][] = [];
const DEFS = [defineTable("entries", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        at: col.timestamp({ withTimezone: true }),
        amount: col.numeric({ precision: 40, scale: 10 }),
        doc: col.jsonb(json.object({ a: json.number(), b: json.number() }))
    },
    history: true,
    rls: "admin-only",
    hooks: { beforeSave: ({ values }) => { written.push(Object.keys(values).sort()); return values; } }
})];
const STORED = "SELECT name, to_char(at AT TIME ZONE 'UTC', 'HH24:MI:SS.US') AS at, amount::text, doc FROM entries WHERE id = 1";
const KEPT = { at: "03:04:05.123456", amount: "12345678901234567890.1234567891", doc: { a: 1, b: 2 } };

let s: PgliteStand;
let history: Hono<HonoEnv>;
beforeAll(async () => {
    s = await pgliteStand(DEFS, "");
    const service = s.driver.historyService;
    if (!service) throw new Error("the stand has no history service");
    const asAdmin: MiddlewareHandler<HonoEnv> = async (c, next) => {
        c.set("user", ADMIN);
        c.set("driver", await s.driver.withAuth(ADMIN));
        await next();
    };
    history = new Hono<HonoEnv>();
    history.onError(errorHandler);
    history.use("*", asAdmin);
    history.route("/", createHistoryRoutes({ historyService: service, driver: s.driver, tables: () => ({ descriptors: compileSchema(DEFS).map(table => table.descriptor) }) }));
}, 60_000);
afterAll(async () => { await s.close(); });

type Entry = { id: string; values: Record<string, unknown> };
const entries = async (): Promise<Entry[]> => (await (await history.request("/entries/1/history")).json()).data;
const revert = async (id: string) => {
    const response = await history.request(`/entries/1/history/${id}/revert`, { method: "POST" });
    return { status: response.status, body: await response.json() };
};

beforeEach(async () => {
    await s.rows("DELETE FROM entries");
    // By SQL: a row holds more than the API writes or serves.
    await s.rows(`INSERT INTO entries VALUES (1, 'none', '2026-01-02T03:04:05.123456Z', 12345678901234567890.1234567891, '{"a":1,"b":2}')`);
    await s.rest(ADMIN, "entries/1", "PATCH", { name: "first" });
    await s.rest(ADMIN, "entries/1", "PATCH", { name: "second" });
    written.length = 0;
});

it("restores the column that changed and leaves the others as they are stored", async () => {
    const version = (await entries()).find(entry => entry.values.name === "first");
    if (!version) throw new Error("no first version");
    expect(await s.rows(STORED)).toEqual([{ name: "second", ...KEPT }]);
    expect(await revert(version.id)).toMatchObject({ status: 200, body: { data: { id: 1, name: "first" } } });
    expect(await s.rows(STORED)).toEqual([{ name: "first", ...KEPT }]);
    expect(written).toEqual([["name"]]);
    expect((await entries())[0].values).toMatchObject({ name: "first", doc: { a: 1, b: 2 } });
});

it("changes nothing for the version the row is at", async () => {
    const [version] = await entries();
    expect(await revert(version.id)).toMatchObject({ status: 200, body: { data: { id: 1, name: "second" }, meta: { reverted_from: version.id } } });
    expect(await s.rows(STORED)).toEqual([{ name: "second", ...KEPT }]);
});
