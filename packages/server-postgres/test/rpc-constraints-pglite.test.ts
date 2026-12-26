/**
 * A constraint the caller's values broke inside a function was a 500, where
 * the data API answers the same row with `PG_23505` and its kin.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "@corabase/server";
import { col, defineRpc, defineTable, json } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const groups = defineTable("groups", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const items = defineTable("items", {
    columns: {
        id: col.integer().primaryKey(),
        slug: col.text().notNull().unique(),
        qty: col.integer(),
        group_id: col.integer()
    },
    rls: "admin-only"
});

const add = { access: "public", write: true, args: { id: json.number(), slug: json.string(), qty: json.number(), grp: json.number() } } as const;
const RPCS = [
    defineRpc("add_item", add),
    defineRpc("drop_group", { access: "public", write: true }),
    defineRpc("says_taken", { access: "public" })
];

let stand: PgliteStand;
let rpc: (name: string, args?: Record<string, unknown>) => Promise<{ status: number; answer: unknown }>;

beforeAll(async () => {
    stand = await pgliteStand([groups, items], `
        ALTER TABLE items ADD CONSTRAINT qty_positive CHECK (qty > 0);
        ALTER TABLE items ADD CONSTRAINT items_group FOREIGN KEY (group_id) REFERENCES groups (id);
        INSERT INTO groups VALUES (1);
        INSERT INTO items VALUES (1, 'taken', 1, 1);
        CREATE FUNCTION add_item(id integer, slug text, qty integer, grp integer) RETURNS void LANGUAGE sql
            AS 'INSERT INTO items VALUES ($1, $2, $3, $4)';
        CREATE FUNCTION drop_group() RETURNS void LANGUAGE sql AS 'DELETE FROM groups WHERE id = 1';
        CREATE FUNCTION says_taken() RETURNS void LANGUAGE plpgsql STABLE
            AS 'BEGIN RAISE EXCEPTION ''That seat is taken'' USING ERRCODE = ''23505''; END';
    `);
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/rpc", createRpcRouter({
        rpc: RPCS,
        auth: async (c, next) => {
            c.set("user", ADMIN);
            c.set("driver", await stand.driver.withAuth(ADMIN));
            await next();
        }
    }));
    rpc = async (name, args = {}) => {
        const response = await app.request(`/api/rpc/${name}`, {
            method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(args)
        });
        return { status: response.status, answer: await response.json() };
    };
}, 60_000);
afterAll(async () => { await stand.close(); });

describe("a constraint the function's write broke", () => {
    const row = { id: 2, slug: "free", qty: 1, grp: 1 };

    it.each([
        ["a duplicate", { slug: "taken" }, 409, "PG_23505"],
        ["a target that is not there", { grp: 9 }, 400, "PG_23503"],
        ["a check", { qty: 0 }, 400, "PG_23514"],
        ["an empty required column", { slug: null }, 400, "PG_23502"]
    ])("is the caller's, as on the data API: %s", async (_what, change, status, code) => {
        expect(await rpc("add_item", { ...row, ...change })).toEqual({
            status,
            answer: { error: expect.objectContaining({ code, details: { rpc: "add_item", sqlState: code.slice(3) } }) }
        });
    });

    it("is a conflict when other rows still need the one deleted", async () => {
        expect(await rpc("drop_group")).toMatchObject({ status: 409, answer: { error: { code: "PG_23503" } } });
    });

    it("does not repeat the row's values, which the caller may not be allowed to read", async () => {
        const { answer } = await rpc("add_item", { ...row, slug: "taken" });
        expect(JSON.stringify(answer)).not.toMatch(/=\(|already exists/);
        expect(answer).toMatchObject({ error: { message: expect.stringContaining("items_slug") } });
    });

    it("keeps the sentence of a function that raises the code itself", async () => {
        expect(await rpc("says_taken")).toMatchObject({ status: 409, answer: { error: { code: "PG_23505", message: "That seat is taken" } } });
    });
});
