import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, rel } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

/**
 * Editing a link's own columns (`PATCH /posts/1/tags/7` with pivot values)
 * writes the junction row. Under change capture the junction table's trigger
 * tells the `posts/1/tags` subscribers. Without capture the driver is the only
 * one who can — and it said nothing, so a live list of a post's tags never
 * showed the new `position` or `role`.
 */
const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey() },
    relations: { tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id", pivot: { position: col.integer() } }) },
    rls: "admin-only"
});

describe("a link's own columns edited (updateRelationPivot)", () => {
    let s: PgliteStand;
    let told: string[];
    const edit = async () => (await s.driver.withAuth(ADMIN)).updateRelationPivot!({ path: "posts/1/tags", targetId: 7, pivot: { position: 2 } });
    beforeEach(async () => {
        s = await pgliteStand([posts, tags], "INSERT INTO posts VALUES (1); INSERT INTO tags VALUES (7); INSERT INTO post_tags (post_id, tag_id) VALUES (1, 7);");
        told = [];
        jest.spyOn(s.realtime, "notifyUpdate").mockImplementation(async (path, id) => {
            // After the commit: what a subscriber reads back is the new value.
            told.push(`${path}:${id} ${JSON.stringify(await s.rows("SELECT position FROM post_tags"))}`);
        });
    });
    afterEach(() => s.close());

    it("reaches the child list's subscribers when change capture is off, once it is committed", async () => {
        jest.spyOn(s.realtime, "isCdcActive").mockReturnValue(false);
        await edit();
        expect(told).toContain("posts/1/tags:* [{\"position\":2}]");
    });

    it("leaves the list to change capture when capture is on", async () => {
        jest.spyOn(s.realtime, "isCdcActive").mockReturnValue(true);
        await edit();
        expect(told.filter(event => event.startsWith("posts/1/tags"))).toEqual([]);
    });
});
