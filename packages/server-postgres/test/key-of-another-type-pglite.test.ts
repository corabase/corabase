/**
 * A key the table's key columns cannot hold names no row: a 404 on every door
 * that addresses one, a bulk or batch write as a single one.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const UUID = "8b0c7a52-0d1e-4c6e-9d3f-0a6b8a3c1f10";
const n = () => col.integer();
const numbered = defineTable("numbered", { columns: { id: col.integer().primaryKey(), n: n() }, rls: "admin-only" });
const recorded = defineTable("recorded", { columns: { id: col.integer().primaryKey(), n: n() }, rls: "admin-only", history: true });
const uuids = defineTable("uuids", { columns: { id: col.uuid().primaryKey(), n: n() }, rls: "admin-only" });
const pairs = defineTable("pairs", { columns: { a: col.integer().primaryKey(), b: col.integer().primaryKey(), n: n() }, rls: "admin-only" });

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([numbered, recorded, uuids, pairs], `INSERT INTO numbered VALUES (1, 1); INSERT INTO recorded VALUES (1, 1);
        INSERT INTO uuids VALUES ('${UUID}', 1); INSERT INTO pairs VALUES (1, 1, 1)`);
});
afterAll(() => s.close());

describe.each<[table: string, stored: string | number, foreign: string]>([
    ["numbered", 1, UUID],
    ["numbered", 1, "1.5"],
    ["recorded", 1, UUID],
    ["uuids", UUID, "7"],
    ["pairs", "1:::1", "1:::x"]
])("in %s, beside %s, the key %s", (table, stored, id) => {
    it("is a 404 through REST, and the rows sent with it stay", async () => {
        const values = { n: 2 };
        const batch = (operation: object) => s.rest(ADMIN, "_batch", "POST", { operations: [{ table, id, ...operation }] });
        const doors = {
            get: () => s.rest(ADMIN, `${table}/${id}`),
            update: () => s.rest(ADMIN, `${table}/${id}`, "PATCH", values),
            delete: () => s.rest(ADMIN, `${table}/${id}`, "DELETE"),
            "bulk delete": () => s.rest(ADMIN, `${table}/bulk/delete`, "POST", { ids: [id] }),
            "bulk delete of two": () => s.rest(ADMIN, `${table}/bulk/delete`, "POST", { ids: [stored, id] }),
            "bulk update": () => s.rest(ADMIN, `${table}/bulk`, "PATCH", { updates: [{ id: stored, data: values }, { id, data: values }] }),
            "batch update": () => batch({ op: "update", values }),
            "batch delete": () => batch({ op: "delete" })
        };
        for (const [door, send] of Object.entries(doors)) {
            const { status, body } = await send();
            expect({ door, status, code: body.error?.code }).toEqual({ door, status: 404, code: "NOT_FOUND" });
        }
        expect(await s.rows(`SELECT n FROM ${table}`)).toEqual([{ n: 1 }]);
    });

    it("is a 404 in process", async () => {
        const rows = (await s.sdk(ADMIN)).table(table);
        await expect(rows.update(id, { n: 2 })).rejects.toMatchObject({ statusCode: 404 });
        await expect(rows.delete(id)).rejects.toMatchObject({ statusCode: 404 });
        await expect(rows.deleteMany([id])).rejects.toMatchObject({ statusCode: 404 });
        await expect(rows.updateMany([{ id, data: { n: 2 } }])).rejects.toMatchObject({ statusCode: 404 });
    });
});
