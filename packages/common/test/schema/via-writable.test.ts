import { describe, expect, it } from "@jest/globals";
import { col, defineTable, defineView, rel, sql, type AnyTableDef, type ColumnsShape, type JoinStep, type RelationsShape } from "@corabase/types";

import { compileTables, type AnySchemaDef } from "../../src/schema/compile-tables";

/**
 * Which `via` chains can be written: those that change links and nothing else.
 *
 * The steps alone were asked, so any two of them were writable, and a write
 * deleted rows of whatever table stood in the middle. Now that table must be
 * known, hold the key to both ends, and beside them only what the database
 * fills by itself.
 */
const table = (name: string, columns: ColumnsShape, relations: RelationsShape = {}): AnyTableDef =>
    defineTable(name, { columns, relations, rls: "admin-only" });

const tags = table("tags", { id: col.integer().primaryKey(), name: col.text() });

const LINK_STEPS: JoinStep[] = [
    { table: "links", on: { from: "id", to: "post_id" } },
    { table: "tags", on: { from: "tag_id", to: "id" } }
];

/** Whether `posts.x`, a `via` of these steps, is writable beside these tables. */
function writable(others: AnySchemaDef[], steps: JoinStep[] = LINK_STEPS, cardinality: "one" | "many" = "many", target: AnyTableDef = tags): boolean {
    const posts = table("posts", { id: col.integer().primaryKey(), region: col.text(), tag_ref: col.integer() }, {
        x: rel.via(() => target, { steps, cardinality })
    });
    const compiled = compileTables([posts, ...others, ...(others.includes(target) ? [] : [target])]);
    const relation = compiled[0].relations[0];
    if (relation.kind !== "via") throw new Error("expected the via");
    return relation.writable;
}

const keys = { post_id: col.integer().notNull(), tag_id: col.integer().notNull() };
const pair = { post_id: col.integer().primaryKey(), tag_id: col.integer().primaryKey() };

describe("a to-many via through one table", () => {
    it("is writable when the table holds the two keys, and beside them only what the database fills", () => {
        expect(writable([table("links", pair)])).toBe(true);
        expect(writable([table("links", { id: col.serial().primaryKey(), ...keys })])).toBe(true);
        expect(writable([table("links", {
            id: col.uuid().primaryKey().defaultRandom(), ...keys,
            created_at: col.timestamp({ withTimezone: true }).onCreateNow(), linked_on: col.date().default(sql`CURRENT_DATE`)
        })])).toBe(true);
    });

    it("is writable when the keys are declared as relations", () => {
        const posts: AnyTableDef = table("posts", { id: col.integer().primaryKey() }, { x: rel.via(() => tags, { steps: LINK_STEPS }) });
        const links = table("links", { id: col.serial().primaryKey() }, { post: rel.belongsTo(() => posts), tag: rel.belongsTo(() => tags) });
        expect(compileTables([posts, links, tags])[0].relations[0]).toMatchObject({ writable: true });
    });

    it("is read-only over a table with content", () => {
        const contents: ColumnsShape[] = [{ note: col.text() }, { quantity: col.integer().notNull() }, { added_by: col.text().onCreateUser() },
            // A constant stands for what somebody may have set since.
            { quantity: col.integer().default(1) }, { quantity: col.integer().default(sql`1`) }, { role: col.text().default(sql`'viewer (own)'::text`) },
            { code: col.varchar({ length: 20 }).default(sql`'new'::character varying(20)`) }, { price: col.numeric().default(sql`(0)::numeric(10,2)`) }];
        for (const content of contents) {
            expect(writable([table("links", { id: col.serial().primaryKey(), ...keys, ...content })])).toBe(false);
        }
    });

    it("is read-only when the database cannot number the table's rows", () => {
        expect(writable([table("links", { id: col.text().primaryKey(), ...keys })])).toBe(false);
    });

    it("is read-only when the far end holds the key, whatever the table's columns", () => {
        const comments = table("comments", { id: col.integer().primaryKey(), link_id: col.integer() });
        const steps: JoinStep[] = [
            { table: "links", on: { from: "id", to: "post_id" } },
            { table: "comments", on: { from: "id", to: "link_id" } }
        ];
        expect(writable([table("links", { id: col.serial().primaryKey(), post_id: col.integer() })], steps, "many", comments)).toBe(false);
    });

    it("is read-only when both steps use one key", () => {
        expect(writable([table("links", pair)], [LINK_STEPS[0], { table: "tags", on: { from: "post_id", to: "id" } }])).toBe(false);
    });

    it("is read-only over a table the schema does not declare, and over a view", () => {
        expect(writable([])).toBe(false);
        const view = defineView("links", { columns: { post_id: col.integer().primaryKey(), tag_id: col.integer().primaryKey() }, query: "SELECT 1 AS post_id, 1 AS tag_id" });
        expect(writable([view])).toBe(false);
    });

    it("follows a manyToMany's junction: its keys, and a payload the database fills", () => {
        const linking = (pivot: ColumnsShape) => table("authors", { id: col.integer().primaryKey() }, {
            tags: rel.manyToMany(() => tags, { through: "links", sourceKey: "post_id", targetKey: "tag_id", pivot })
        });
        expect(writable([linking({})])).toBe(true);
        expect(writable([linking({ added_at: col.timestamp({ withTimezone: true }).defaultNow() })])).toBe(true);
        expect(writable([linking({ position: col.integer().default(0) })])).toBe(false);
        expect(writable([linking({ role: col.text() })])).toBe(false);
    });

    it("is read-only when a step joins on several columns, or on more than one table between the ends", () => {
        expect(writable([table("links", { ...pair, region: col.text().primaryKey() })], [
            { table: "links", on: { from: ["id", "region"], to: ["post_id", "region"] } }, LINK_STEPS[1]
        ])).toBe(false);
        expect(writable([table("links", pair), table("groups", { id: col.integer().primaryKey(), tag_id: col.integer() })], [
            LINK_STEPS[0], { table: "groups", on: { from: "tag_id", to: "id" } }, { table: "tags", on: { from: "tag_id", to: "id" } }
        ])).toBe(false);
    });
});

describe("a to-one via of one step", () => {
    it("is writable when the target has the column, and not when that is its primary key", () => {
        const profiles = table("profiles", { id: col.integer().primaryKey(), post_id: col.integer() });
        expect(writable([], [{ table: "profiles", on: { from: "id", to: "post_id" } }], "one", profiles)).toBe(true);
        expect(writable([], [{ table: "tags", on: { from: "tag_ref", to: "id" } }], "one")).toBe(false);
        expect(writable([], [{ table: "profiles", on: { from: ["id", "region"], to: ["post_id", "id"] } }], "one", profiles)).toBe(false);
    });
});
