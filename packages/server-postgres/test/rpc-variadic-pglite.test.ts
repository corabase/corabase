/**
 * Called by name, Postgres takes a `VARIADIC` parameter's array only when the
 * call says `VARIADIC`. It did not, and every such RPC was a 500: no function
 * of those argument types.
 */
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "@corabase/server";
import { col, defineRpc, defineTable, json } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" })], `
        CREATE FUNCTION total(label text, VARIADIC nums integer[]) RETURNS text LANGUAGE sql STABLE
            AS 'SELECT label || COALESCE((SELECT sum(n) FROM unnest(nums) n), 0)';
    `);
}, 60_000);
afterAll(async () => { await stand.close(); });

it.each([[[1, 2, 3], "sum 6"], [[], "sum 0"]])("passes a VARIADIC parameter the array %j", async (nums, total) => {
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/rpc", createRpcRouter({
        rpc: [defineRpc("total", { access: "public", args: { label: json.string(), nums: json.array(json.number()) } })],
        auth: async (c, next) => {
            c.set("user", ADMIN);
            c.set("driver", await stand.driver.withAuth(ADMIN));
            await next();
        }
    }));
    const response = await app.request("/api/rpc/total", {
        method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ label: "sum ", nums })
    });
    expect({ status: response.status, answer: await response.json() }).toEqual({ status: 200, answer: total });
});
