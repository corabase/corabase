/**
 * A function whose result is a table's row answers what the table serves this
 * caller, as `GET /api/data` does. `SELECT *` in a function handed a private
 * column to whoever could call it, and Postgres reports no origin for what a
 * function returns. A result of a type of its own is the function's to say.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "@corabase/server";
import { compileTables } from "@corabase/common";
import { col, defineRpc, defineTable, rel, type AnyTableDef, type User } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { withServedColumnsOnly, type CallerSqlTable } from "../src/security/caller-sql-columns";
import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const everyone = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;
const HR = testUser({ uid: "hana", roles: ["hr"] });

const teams: AnyTableDef = defineTable("teams", { columns: { id: col.integer().primaryKey() }, rls: [...everyone] });
const people: AnyTableDef = defineTable("people", {
    columns: {
        id: col.integer().primaryKey(),
        fullName: col.text("full_name"),
        pin: col.text().private(),
        salary: col.integer().access({ read: ["hr"] })
    },
    relations: { team: rel.belongsTo(() => teams, { localKey: "team_id", private: true }) },
    rls: [...everyone]
});
const closed: AnyTableDef = defineTable("closed", { columns: { id: col.integer().primaryKey() }, rls: [...everyone] });

const notes: AnyTableDef = defineTable("notes", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    search: { fields: ["title"] },
    rls: [...everyone]
});

const NAMES = ["noted", "everybody", "one", "nobody", "definer", "added", "card", "listed", "salaries", "archived", "shut"] as const;
const WRITES = new Set<string>(["added", "shut"]);

let stand: PgliteStand;
let rpc: (user: User, name: string) => Promise<{ status: number; answer: unknown }>;

beforeAll(async () => {
    stand = await pgliteStand([teams, people, closed, notes], `
        INSERT INTO notes (id, title) VALUES (1, 'Café');
        CREATE FUNCTION noted() RETURNS SETOF notes LANGUAGE sql STABLE AS 'SELECT * FROM notes';
        INSERT INTO teams VALUES (1);
        INSERT INTO people (id, full_name, pin, salary, team_id) VALUES (1, 'Ada', '1234', 100, 1);
        ALTER TABLE people ADD COLUMN note text DEFAULT 'undeclared';
        CREATE TABLE old_people (id integer, pin text);
        INSERT INTO old_people VALUES (9, '9999');
        GRANT SELECT ON old_people TO cora_user;
        CREATE TYPE person_card AS (id integer, pin text);
        CREATE FUNCTION everybody() RETURNS SETOF people LANGUAGE sql STABLE AS 'SELECT * FROM people';
        CREATE FUNCTION one() RETURNS people LANGUAGE sql STABLE AS 'SELECT * FROM people WHERE id = 1';
        CREATE FUNCTION nobody() RETURNS people LANGUAGE sql STABLE AS 'SELECT * FROM people WHERE id = 0';
        CREATE FUNCTION definer() RETURNS SETOF people LANGUAGE sql STABLE SECURITY DEFINER AS 'SELECT * FROM people';
        CREATE FUNCTION added() RETURNS people LANGUAGE sql AS 'INSERT INTO people (id, full_name, pin) VALUES (2, ''Bob'', ''5678'') RETURNING *';
        CREATE FUNCTION card() RETURNS person_card LANGUAGE sql STABLE AS 'SELECT id, pin FROM people WHERE id = 1';
        CREATE FUNCTION listed() RETURNS TABLE (id integer, pin text) LANGUAGE sql STABLE AS 'SELECT id, pin FROM people WHERE id = 1';
        CREATE FUNCTION salaries() RETURNS SETOF integer LANGUAGE sql STABLE AS 'SELECT salary FROM people WHERE id = 1';
        CREATE FUNCTION archived() RETURNS SETOF old_people LANGUAGE sql STABLE AS 'SELECT * FROM old_people';
        CREATE FUNCTION shut() RETURNS SETOF closed LANGUAGE sql AS 'INSERT INTO closed VALUES (1) RETURNING *';
    `, {
        policies: true,
        beforeRead: "ALTER TABLE notes ADD COLUMN search_vector tsvector GENERATED ALWAYS AS (to_tsvector('simple', title)) STORED"
    });
    stand.registry.withhold("closed", "The table \"closed\" is not served.");
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    let caller: User = PLAIN;
    app.route("/api/rpc", createRpcRouter({
        rpc: NAMES.map(name => defineRpc(name, { access: "public", write: WRITES.has(name) })),
        auth: async (c, next) => {
            c.set("user", caller);
            c.set("driver", await stand.driver.withAuth(caller));
            await next();
        }
    }));
    rpc = async (user, name) => {
        caller = user;
        const response = await app.request(`/api/rpc/${name}`, { method: "POST" });
        return { status: response.status, answer: await response.json() };
    };
}, 60_000);
afterAll(async () => { await stand.close(); });

describe("a function that returns a table's rows", () => {
    it("answers the columns the table serves this caller, by their names in the function", async () => {
        const ada = { id: 1, full_name: "Ada" };
        for (const name of ["everybody", "definer"]) {
            expect(await rpc(PLAIN, name)).toEqual({ status: 200, answer: [ada] });
            expect(await rpc(HR, name)).toEqual({ status: 200, answer: [{ ...ada, salary: 100 }] });
        }
        expect(await rpc(PLAIN, "one")).toEqual({ status: 200, answer: ada });
        expect(await rpc(PLAIN, "nobody")).toEqual({ status: 200, answer: null });
        expect(await rpc(PLAIN, "added")).toEqual({ status: 200, answer: { id: 2, full_name: "Bob" } });
    });

    it("leaves out the generated columns a search index is built on, as the data API does", async () => {
        const row = { id: 1, title: "Café" };
        expect((await stand.rest(PLAIN, "notes")).body.data).toEqual([row]);
        expect(await rpc(PLAIN, "noted")).toEqual({ status: 200, answer: [row] });
    });

    it("answers a vector as the list of numbers the data API answers", () => {
        const [descriptor] = compileTables([defineTable("docs", {
            columns: { id: col.integer().primaryKey(), embedding: col.vector({ dimensions: 2 }), body: col.text() }, rls: [...everyone]
        })]);
        const table: CallerSqlTable = { name: "public.docs", descriptor, declared: new Set(["id", "embedding", "body"]), undeclared: new Set() };
        expect(withServedColumnsOnly([{ id: 1, embedding: "[1,-0.5]", body: "[1,2]" }, { id: 2, embedding: null, body: null }], table, { roles: [] }))
            .toEqual([{ id: 1, embedding: [1, -0.5], body: "[1,2]" }, { id: 2, embedding: null, body: null }]);
    });

    it("answers all of a result that is no declared table's", async () => {
        expect(await rpc(PLAIN, "card")).toEqual({ status: 200, answer: { id: 1, pin: "1234" } });
        expect(await rpc(PLAIN, "listed")).toEqual({ status: 200, answer: [{ id: 1, pin: "1234" }] });
        expect(await rpc(PLAIN, "salaries")).toEqual({ status: 200, answer: [100] });
        expect(await rpc(PLAIN, "archived")).toEqual({ status: 200, answer: [{ id: 9, pin: "9999" }] });
    });

    it("is refused, before it runs, for a table the server withholds", async () => {
        expect(await rpc(PLAIN, "shut")).toMatchObject({ status: 503, answer: { error: { code: "TABLE_WITHHELD" } } });
        expect(await stand.rows("SELECT * FROM closed")).toEqual([]);
    });
});
