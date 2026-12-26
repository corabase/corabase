/**
 * A related row is one row of the relation, however many paths reach it: an
 * author's tags, through posts, hold a tag once although three posts carry it,
 * and a `limit` counts tags, not paths.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const tags: AnyTableDef = defineTable("tags", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: "admin-only" });
const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), author_id: col.integer() },
    relations: { tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id" }) },
    rls: "admin-only"
});
const links: AnyTableDef = defineTable("post_tags", {
    columns: { id: col.integer().primaryKey(), post_id: col.integer(), tag_id: col.integer() },
    rls: "admin-only"
});
const authors: AnyTableDef = defineTable("authors", {
    columns: { id: col.integer().primaryKey() },
    relations: {
        tags: rel.via(() => tags, { steps: [
            { table: "posts", on: { from: "id", to: "author_id" } },
            { table: "post_tags", on: { from: "id", to: "post_id" } },
            { table: "tags", on: { from: "tag_id", to: "id" } }
        ] })
    },
    rls: "admin-only"
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([tags, posts, links, authors], `
        INSERT INTO tags VALUES (1, 'red'), (2, 'green'), (3, 'blue');
        INSERT INTO authors VALUES (1), (2);
        INSERT INTO posts VALUES (1, 1), (2, 1), (3, 1), (4, 2);
        INSERT INTO post_tags VALUES (1, 1, 1), (2, 2, 1), (3, 3, 1), (4, 3, 2), (5, 1, 3), (6, 4, 1), (7, 4, 1);
    `);
});
afterAll(() => s.close());

const included = async (path: string, include: unknown) => {
    const { status, body } = await s.rest(ADMIN, `${path}?include=${encodeURIComponent(typeof include === "string" ? include : JSON.stringify(include))}`);
    expect([status, body.error]).toEqual([200, undefined]);
    const related = body.tags;
    return Array.isArray(related) ? related.map(tag => tag.id) : related;
};

describe("a row reached by several paths", () => {
    it("is included once", async () => {
        expect((await included("authors/1", "tags"))).toHaveLength(3);
        expect(await included("authors/1", { tags: { orderBy: "id:asc" } })).toEqual([1, 2, 3]);
        expect(await included("authors/2", "tags")).toEqual([1]);
    });

    it.each([1, 2, 3, 4])("counts once against a limit of %s", async limit => {
        expect(await included("authors/1", { tags: { limit, orderBy: "id:asc", count: true } })).toEqual([1, 2, 3].slice(0, limit));
        expect(await included("authors/1", { tags: { limit, orderBy: "id:desc" } })).toEqual([3, 2, 1].slice(0, limit));
    });

    it("is included once through a junction that links it twice", async () => {
        expect(await included("posts/4", "tags")).toEqual([1]);
        expect(await included("posts/4", { tags: { limit: 5 } })).toEqual([1]);
    });

    it("is one row in the driver's own read of a relation", async () => {
        const read = (limit?: number) => s.driver.dataService.fetchRelatedEntities("authors", 1, "tags", { limit });
        expect((await read()).map(row => String(row.id)).sort()).toEqual(["1", "2", "3"]);
        expect(await read(2)).toHaveLength(2);
        expect(new Set((await read(2)).map(row => row.id)).size).toBe(2);
    });
});
