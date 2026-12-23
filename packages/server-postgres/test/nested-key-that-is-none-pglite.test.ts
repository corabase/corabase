/**
 * An address whose key the key column cannot hold names no row: a 404, under
 * a parent as at the top level.
 */
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    relations: {
        notes: rel.hasMany(() => notes, { foreignKey: "post_id" }),
        tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id" })
    },
    rls: "admin-only"
});
const notes: AnyTableDef = defineTable("notes", { columns: { id: col.integer().primaryKey(), body: col.text() }, relations: { post: rel.belongsTo(() => posts, { localKey: "post_id" }) }, rls: "admin-only" });
const tags: AnyTableDef = defineTable("tags", { columns: { id: col.uuid().primaryKey(), name: col.text() }, rls: "admin-only" });
const UUID = "6f2c1b1e-5a43-4d0c-9a3a-1f0f7c0e2b11";

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([posts, notes, tags], `
        INSERT INTO posts VALUES (1, 'a'); INSERT INTO notes (id, body, post_id) VALUES (1, 'n', 1);
        INSERT INTO tags VALUES ('${UUID}', 't'); INSERT INTO post_tags (post_id, tag_id) VALUES (1, '${UUID}');
    `);
}, 60_000);
afterAll(async () => { await s.close(); });

const KEYS = ["abc", "1.5", "1:::2"];
const ADDRESSES = [
    ...KEYS.flatMap(key => [`notes/${key}`, `posts/1/notes/${key}`, `posts/${key}/notes/1`]),
    "tags/abc", "posts/1/tags/abc", "posts/1/tags/1"
];
it.each(ADDRESSES.flatMap(address => [["GET", undefined], ["PATCH", {}], ["PATCH", { body: "x", name: "x" }], ["DELETE", undefined]].map(([method, body]) => [method, address, body] as const)))(
    "%s %s %j", async (method, address, body) => {
        const sent = body && Object.fromEntries(Object.entries(body).filter(([name]) => (name === "name") === address.includes("tags")));
        const answer = await s.rest(ADMIN, address, String(method), sent);
        expect({ status: answer.status, code: answer.body.error?.code }).toEqual({ status: 404, code: "NOT_FOUND" });
    });

// Whatever the methods answer under a parent that is not there.
it.each(["abc", "1.5", "1:::2"].flatMap(key => ["notes", "tags"].map(relation => [key, relation])))("lists and creates under posts/%s/%s as under a missing parent", async (key, relation) => {
    const row = relation === "notes" ? { id: 9, body: "x" } : { id: UUID.replace("6", "7"), name: "x" };
    for (const [method, tail, body] of [["GET", "", undefined], ["GET", "/count", undefined], ["POST", "", row]] as const) {
        const said = async (parent: string) => {
            const { status, body: answer } = await s.rest(ADMIN, `posts/${parent}/${relation}${tail}`, method, body);
            return { method, tail, status, answer: JSON.stringify({ ...answer, error: answer.error?.code }) };
        };
        expect(await said(key)).toEqual(await said("404"));
    }
    expect(await s.rows(`SELECT count(*)::int AS n FROM ${relation}`)).toEqual([{ n: 1 }]);
});

it("and one that names a row still does", async () => {
    expect(await s.rest(ADMIN, "posts/1/notes/1", "GET")).toMatchObject({ status: 200, body: { body: "n" } });
    expect(await s.rest(ADMIN, `posts/1/tags/${UUID}`, "GET")).toMatchObject({ status: 200, body: { name: "t" } });
});
