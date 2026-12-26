import { expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, pgliteStand } from "./helpers/pglite-tables-stand";

/** Every object has a `constructor`, so a lookup by table name found one before the table was read back. */
it.each(["constructor", "valueOf"])("a table named `%s` is served like any other", async (name) => {
    const tags: AnyTableDef = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
    const table: AnyTableDef = defineTable(name, {
        columns: { id: col.integer().primaryKey(), n: col.text(), tag_id: col.integer() },
        relations: { tag: rel.belongsTo(() => tags, { localKey: "tag_id" }) },
        rls: "admin-only"
    });
    const stand = await pgliteStand([tags, table], `INSERT INTO tags VALUES (1); INSERT INTO "${name}" (id, n, tag_id) VALUES (1, 'a', 1)`);
    try {
        expect(await stand.rest(ADMIN, `${name}/1?include=tag`, "GET")).toMatchObject({ status: 200, body: { id: 1, n: "a", tag: { id: 1 } } });
        expect(await stand.rest(ADMIN, name, "POST", { id: 2, n: "b" })).toMatchObject({ status: 201 });
        expect(await stand.rest(ADMIN, `${name}/2`, "DELETE")).toMatchObject({ status: 204 });
    } finally {
        await stand.close();
    }
});
