/**
 * `0` is a key like any other, and an update without a key is not a create:
 * in process, where a key arrives as the number it is.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { AnyTableDef } from "@corabase/types";
import { col, defineTable, rel } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const updatedAs: unknown[] = [];
const id = () => col.integer().primaryKey().generatedByDefaultAsIdentity();
const levels = defineTable("levels", {
    columns: { id: id(), name: col.text() },
    relations: { floors: rel.hasMany((): AnyTableDef => floors, { foreignKey: "level_id" }) },
    rls: "admin-only"
});
const floors: AnyTableDef = defineTable("floors", {
    columns: { id: id(), name: col.text(), levelId: col.integer(), hits: col.integer().default(0) },
    relations: { level: rel.belongsTo(() => levels, { localKey: "level_id" }) },
    rls: "admin-only", history: true,
    hooks: { afterSave: ({ status, id: saved }) => { updatedAs.push([status, saved]); } }
});

let s: PgliteStand;
beforeEach(async () => {
    updatedAs.length = 0;
    s = await pgliteStand([levels, floors], "INSERT INTO levels VALUES (0, 'ground'); INSERT INTO floors VALUES (0, 'ground', 0)");
});
afterEach(() => s.close());

describe.each(["levels", "floors"])("the row 0 of %s", (slug) => {
    const names = async () => (await s.rows(`SELECT id, name FROM ${slug} ORDER BY id`));

    it("is updated by its key, alone and among others", async () => {
        const table = (await s.sdk(ADMIN)).table(slug);
        expect(await table.update(0, { name: "one" })).toMatchObject({ id: 0, name: "one" });
        expect(await names()).toEqual([{ id: 0, name: "one" }]);
        expect(await table.updateMany([{ id: 0, data: { name: "many" } }])).toMatchObject([{ id: 0, name: "many" }]);
        expect(await names()).toEqual([{ id: 0, name: "many" }]);
        expect(await table.findById(0)).toMatchObject({ id: 0, name: "many" });
        await table.delete(0);
        expect(await names()).toEqual([]);
    });

    it("is not made anew by an update that names no row", async () => {
        const table = (await s.sdk(ADMIN)).table(slug);
        await expect(table.update("", { name: "new" })).rejects.toMatchObject({ statusCode: 404 });
        await expect(table.updateMany([{ id: "", data: { name: "new" } }])).rejects.toMatchObject({ statusCode: 404 });
        expect(await names()).toEqual([{ id: 0, name: "ground" }]);
        expect(updatedAs).toEqual([]);
    });
});

describe("the row 0", () => {
    it("is upserted, incremented and read through a relation", async () => {
        const table = (await s.sdk(ADMIN)).table("floors");
        expect(await table.update(0, { hits: { $inc: 2 } })).toMatchObject({ id: 0, hits: 2 });
        expect(await table.upsert({ id: 0, name: "again" })).toMatchObject({ id: 0, name: "again", hits: 2 });
        expect(await table.findById(0, { include: { level: true } })).toMatchObject({ level: { id: 0, name: "ground" } });
        expect(updatedAs).toEqual([["existing", "0"], ["existing", "0"]]);
    });

    it("is a parent and a child on a nested path, where an empty key is a create", async () => {
        const nested = { path: "levels/0/floors", values: { name: "nested" } };
        const driver = await s.driver.withAuth(ADMIN);
        expect(await driver.save({ ...nested, id: 0, status: "existing" })).toMatchObject({ id: 0, name: "nested" });
        expect(await driver.save({ ...nested, id: "", status: "new" })).toMatchObject({ levelId: 0, name: "nested" });
        expect(await s.rows("SELECT level_id FROM floors")).toEqual([{ level_id: 0 }, { level_id: 0 }]);
    });
});
