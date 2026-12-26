/**
 * A vector an RPC answers is a list of numbers, as `GET /api/data` serves the
 * column. The type is an extension's, so its oid is another one in every
 * database, and the driver handed it on as Postgres's text: `"[1,0,0]"`.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import path from "node:path";
import { Hono } from "hono";
import type { Extension } from "@electric-sql/pglite";
import type { HonoEnv } from "@corabase/server";
import { col, defineRpc, defineTable, json } from "@corabase/types";

import { errorHandler } from "../../server/src/api/errors";
import { createRpcRouter } from "../../server/src/rpc/rpc-routes";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

// pgvector for PGlite is a dependency of the CLI: see `vector-iterative-scan.test.ts`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { vector: pgvector } = require(path.resolve(__dirname, "../../cli/node_modules/@electric-sql/pglite-pgvector")) as {
    vector: Extension;
};

const docs = defineTable("docs", {
    columns: { id: col.integer().primaryKey(), title: col.text(), embedding: col.vector({ dimensions: 3 }) },
    rls: "admin-only"
});

let stand: PgliteStand;
let rpc: (name: string, args?: Record<string, unknown>) => Promise<unknown>;

beforeAll(async () => {
    stand = await pgliteStand([docs], `
        INSERT INTO docs VALUES (1, '[1,0,0]', '[1,0.5,-2]'), (2, 'none', NULL);
        CREATE TYPE scored AS (id integer, near vector, note text);
        CREATE FUNCTION all_docs() RETURNS SETOF docs LANGUAGE sql STABLE AS 'SELECT * FROM docs ORDER BY id';
        CREATE FUNCTION one_vector() RETURNS vector LANGUAGE sql STABLE AS 'SELECT embedding FROM docs WHERE id = 1';
        CREATE FUNCTION vectors() RETURNS TABLE (near vector) LANGUAGE sql STABLE AS 'SELECT embedding FROM docs ORDER BY id';
        CREATE FUNCTION titled() RETURNS TABLE (title text, near vector) LANGUAGE sql STABLE AS 'SELECT title, embedding FROM docs ORDER BY id';
        CREATE FUNCTION best(OUT near vector, OUT note text) LANGUAGE sql STABLE AS 'SELECT embedding, ''[1]'' FROM docs WHERE id = 1';
        CREATE FUNCTION composed() RETURNS SETOF scored LANGUAGE sql STABLE AS 'SELECT id, embedding, title FROM docs ORDER BY id';
        CREATE FUNCTION echoed(given vector) RETURNS text LANGUAGE sql STABLE AS 'SELECT given::text';
    `, { pgvector });
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.route("/api/rpc", createRpcRouter({
        rpc: [
            ...["all_docs", "one_vector", "vectors", "titled", "best", "composed"].map(name => defineRpc(name, { access: "public" })),
            defineRpc("echoed", { access: "public", args: { given: json.array(json.number()) } })
        ],
        auth: async (c, next) => {
            c.set("user", ADMIN);
            c.set("driver", await stand.driver.withAuth(ADMIN));
            await next();
        }
    }));
    rpc = async (name, args) => {
        const response = await app.request(`/api/rpc/${name}`, { method: "POST", ...(args ? { body: JSON.stringify(args) } : {}) });
        const answer: unknown = await response.json();
        expect({ name, status: response.status, answer }).toMatchObject({ status: 200 });
        return answer;
    };
}, 60_000);
afterAll(async () => { await stand.close(); });

const V = [1, 0.5, -2];

describe("a vector in an RPC's answer", () => {
    it("is the data API's, in the table's own rows", async () => {
        const { body } = await stand.rest(ADMIN, "docs?orderBy=id:asc");
        expect(body.data).toMatchObject([{ title: "[1,0,0]", embedding: V }, { embedding: null }]);
        expect(await rpc("all_docs")).toEqual(body.data);
    });

    it("is a list of numbers on its own and in a set of values", async () => {
        expect(await rpc("one_vector")).toEqual(V);
        expect(await rpc("vectors")).toEqual([V, null]);
    });

    it("is one in a column of a row, and text beside it stays text", async () => {
        expect(await rpc("titled")).toEqual([{ title: "[1,0,0]", near: V }, { title: "none", near: null }]);
        expect(await rpc("best")).toEqual({ near: V, note: "[1]" });
        expect(await rpc("composed")).toEqual([{ id: 1, near: V, note: "[1,0,0]" }, { id: 2, near: null, note: "none" }]);
    });

    it("goes back in as it came out", async () => {
        expect(await rpc("echoed", { given: V })).toBe("[1,0.5,-2]");
    });
});
