/**
 * A condition is an `[operator, value]` pair. `{ title: { "==": "x" } }`, the
 * spelling of several other query languages, was compared with the text as
 * JSON: no row matched, and the caller was told there were none.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const authors: AnyTableDef = defineTable("authors", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    rls: "admin-only"
});
const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text(), status: col.enum(["draft", "live"]), meta: col.jsonb(), at: col.timestamp({ withTimezone: true }) },
    relations: { author: rel.belongsTo(() => authors, { localKey: "author_id" }) },
    rls: "admin-only"
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([authors, posts], `
        INSERT INTO authors VALUES (1, 'Ada');
        INSERT INTO posts (id, title, status, meta, at, author_id) VALUES (1, 'x', 'live', '{"==": 1}', '2026-01-01T00:00:00Z', 1);
    `);
}, 60_000);
afterAll(async () => { await s.close(); });

const find = (where: Record<string, unknown>) => s.rest(ADMIN, `posts?where=${encodeURIComponent(JSON.stringify(where))}`);

describe("a filter whose value is an object", () => {
    it.each<[string, Record<string, unknown>]>([
        ["a text column", { title: { "==": "x" } }],
        ["an operator by its short name", { title: { eq: "x" } }],
        ["an enum column", { status: { "==": "live" } }],
        ["a number column", { id: { ">": 0 } }],
        ["the value of a pair", { title: ["==", { eq: "x" }] }],
        ["one of a list", { title: ["in", ["x", { eq: "x" }]] }],
        ["a related row's column", { "author.name": { "==": "Ada" } }]
    ])("is refused on %s, saying how a condition is written", async (_, where) => {
        const { status, body } = await find(where);
        expect({ status, code: body.error?.code }).toEqual({ status: 400, code: "INVALID_FILTER_VALUE" });
        expect(body.error?.message).toContain("[\"==\", \"value\"]");
    });

    it("is refused in the filter of an aggregate", async () => {
        const { status } = await s.rest(ADMIN, `posts/aggregate?select=count()&where=${encodeURIComponent(JSON.stringify({ title: { eq: "x" } }))}`);
        expect(status).toBe(400);
    });

    it("still compares a JSON document, and a date of the server's own", async () => {
        expect((await find({ meta: { "==": 1 } })).body.data).toHaveLength(1);
        const { data } = await (await s.sdk(ADMIN)).posts.find({ where: { at: ["==", new Date("2026-01-01T00:00:00Z")] } });
        expect(data).toHaveLength(1);
    });
});
