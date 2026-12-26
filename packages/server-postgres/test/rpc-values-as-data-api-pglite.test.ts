/**
 * An RPC answers a value as `GET /api/data` answers it for a column of the
 * same type, wherever the function puts it: a row's column, an array's item,
 * an `OUT` parameter, a value on its own. A price read through a function was
 * the text `"12.50"` where the products route served `12.5`.
 *
 * `driver.sql` — what `getSql(c)` runs — keeps the text, which holds every digit.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "@corabase/server";
import { col, defineRpc, defineTable } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const items = defineTable("items", {
    columns: {
        id: col.integer().primaryKey(),
        price: col.numeric(),
        prices: col.numeric().array(),
        big: col.bigint({ mode: "number" }),
        bigs: col.bigint({ mode: "number" }).array(),
        at: col.timestamp({ withTimezone: true }),
        ats: col.timestamp({ withTimezone: true }).array(),
        days: col.date().array(),
        label: col.text()
    },
    rls: "admin-only"
});

const NAMES = ["all_items", "one_item", "total", "totals", "price_list", "summary"] as const;

let stand: PgliteStand;
let rpc: (name: string) => Promise<unknown>;

beforeAll(async () => {
    stand = await pgliteStand([items], `
        INSERT INTO items VALUES
            (1, 12.50, '{1.50,NULL,-3}', 9000000000, '{9000000000,NULL}', '2026-01-02 03:04:05+00', '{"2026-01-02 03:04:05+00",NULL}', '{2026-01-02,NULL}', '12.50'),
            (2, 123456789012345678901234567890.123456789, '{0.1000000000000000055511151231257827}', 9007199254740991, '{9007199254740991}', NULL, '{}', '{}', NULL),
            (3, 'NaN', '{NaN}', NULL, NULL, NULL, NULL, NULL, NULL),
            (4, ('1' || repeat('0', 400))::numeric, NULL, NULL, NULL, NULL, NULL, NULL, NULL);
        CREATE FUNCTION all_items() RETURNS SETOF items LANGUAGE sql STABLE AS 'SELECT * FROM items ORDER BY id';
        CREATE FUNCTION one_item() RETURNS items LANGUAGE sql STABLE AS 'SELECT * FROM items WHERE id = 1';
        CREATE FUNCTION total() RETURNS numeric LANGUAGE sql STABLE AS 'SELECT 12.50';
        CREATE FUNCTION totals() RETURNS SETOF numeric LANGUAGE sql STABLE AS 'VALUES (1.50), (NULL), (2.25)';
        CREATE FUNCTION price_list() RETURNS numeric[] LANGUAGE sql STABLE AS 'SELECT prices FROM items WHERE id = 1';
        CREATE FUNCTION summary(OUT lowest numeric, OUT label text) LANGUAGE sql STABLE AS 'SELECT 0.50, ''0.50''';
    `);
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/rpc", createRpcRouter({
        rpc: NAMES.map(name => defineRpc(name, { access: "public" })),
        auth: async (c, next) => {
            c.set("user", ADMIN);
            c.set("driver", await stand.driver.withAuth(ADMIN));
            await next();
        }
    }));
    rpc = async name => {
        const response = await app.request(`/api/rpc/${name}`, { method: "POST" });
        const answer: unknown = await response.json();
        expect({ name, status: response.status, answer }).toMatchObject({ status: 200 });
        return answer;
    };
}, 60_000);
afterAll(async () => { await stand.close(); });

describe("the values an RPC answers", () => {
    it("are the data API's, for every row of the table", async () => {
        const { body } = await stand.rest(ADMIN, "items?orderBy=id:asc");
        expect(body.data).toHaveLength(4);
        expect(await rpc("all_items")).toEqual(body.data);
        expect(await rpc("one_item")).toEqual(body.data?.[0]);
    });

    it("are numbers for numeric, in rows, arrays and on their own", async () => {
        expect(await rpc("all_items")).toMatchObject([
            { price: 12.5, prices: [1.5, null, -3], label: "12.50" },
            // The nearest double, and nothing where there is none.
            { price: 1.2345678901234568e29, prices: [0.1] },
            { price: null, prices: [null] },
            { price: null }
        ]);
        expect(await rpc("total")).toBe(12.5);
        expect(await rpc("totals")).toEqual([1.5, null, 2.25]);
        expect(await rpc("price_list")).toEqual([1.5, null, -3]);
        expect(await rpc("summary")).toEqual({ lowest: 0.5, label: "0.50" });
    });

    it("stay text in the caller's own SQL", async () => {
        const driver = await stand.driver.withAuth(ADMIN);
        expect(await driver.sql("SELECT price FROM items WHERE id <= 2 ORDER BY id")).toEqual([
            { price: "12.50" }, { price: "123456789012345678901234567890.123456789" }
        ]);
    });
});
