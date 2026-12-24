/**
 * The related rows of a read can be written back, whatever their key is called.
 *
 * `{ tags: [{ id: 1 }] }` was read by a key named `id` alone. A table keyed on
 * `code` serves rows with no `id`, so a client that wrote back what it had
 * read got a 500.
 */
import { afterAll, beforeAll, expect, it } from "@jest/globals";
import { col, defineTable, rel, type SecurityRule } from "@corabase/types";

import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const all: [SecurityRule] = [{ operation: "all", access: "authenticated" }];
let stand: PgliteStand;

beforeAll(async () => {
    const post = defineTable("post", {
        columns: { id: col.integer().primaryKey() },
        relations: {
            tags: rel.manyToMany(() => tag, { through: "post_tag" }),
            parts: rel.hasMany(() => part, { foreignKey: "post_id" })
        },
        rls: all
    });
    const tag = defineTable("tag", { columns: { code: col.text("tag_code").primaryKey(), label: col.text() }, rls: all });
    const part = defineTable("part", { columns: { sku: col.text().primaryKey(), postId: col.integer() }, rls: all });
    stand = await pgliteStand([post, tag, part], `
        INSERT INTO post VALUES (1), (2);
        INSERT INTO tag VALUES ('a', 'A'), ('b', 'B');
        INSERT INTO part VALUES ('p1', 1), ('p2', NULL);`);
});
afterAll(() => stand.close());

it.each([["tags", [{ code: "b", label: "B" }]], ["parts", [{ sku: "p1", postId: 1 }, { sku: "p2", postId: null }]]])(
    "writes %s from rows without an `id`", async (relation, rows) => {
        const { status, body } = await stand.rest(PLAIN, "post/1", "PATCH", { [relation]: rows });
        expect({ status, error: body.error }).toEqual({ status: 200, error: undefined });
        const key = Object.keys(rows[0])[0];
        const { body: linked } = await stand.rest(PLAIN, `post/1/${relation}?orderBy=${key}`);
        expect(linked.data?.map(row => row[key])).toEqual(rows.map(row => Object.values(row)[0]));
    });

it("answers an element without a key as the caller's mistake", async () => {
    for (const tags of [[{ label: "B" }], [null], [{ id: null }]]) {
        const { status, body } = await stand.rest(PLAIN, "post/1", "PATCH", { tags });
        expect(status).toBe(400);
        expect(body.error?.code).toBe("VALIDATION_INVALID_VALUE");
        expect(body.error?.message).toContain("element 0 carries no id");
    }
});
