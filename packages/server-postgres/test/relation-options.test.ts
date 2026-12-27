/** An option a relation does not have is said, with the column the relation then uses. */
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { unknownRelationOptionLines } from "../src/schema/relation-options";

it("names the option, the column used in its place, and the options there are", () => {
    const users: AnyTableDef = defineTable("users", {
        columns: { id: col.integer().primaryKey() }, relations: { posts: rel.hasMany(() => posts, { foreignKey: "written_by" }) }, rls: "admin-only"
    });
    // As an editor that checks no types lets it be written.
    const options = { column: "written_by", localKey: undefined };
    const posts: AnyTableDef = defineTable("posts", {
        columns: { id: col.integer().primaryKey(), writtenBy: col.integer() },
        relations: { author: rel.belongsTo(() => users, options), writer: rel.belongsTo(() => users, { localKey: "written_by" }) },
        rls: "admin-only"
    });
    const lines = unknownRelationOptionLines(compileSchema([users, posts]));
    expect(lines).toEqual([expect.stringContaining("posts.author: `column` is not an option of rel.belongsTo and is ignored. The relation uses the column \"author_id\". Its options: localKey,")]);
});
