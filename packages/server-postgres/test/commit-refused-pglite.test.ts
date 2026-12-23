/**
 * A deferred constraint is judged at the `COMMIT`. The caller is told what it
 * is told of the same constraint judged at the statement.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const owners = defineTable("owners", { columns: { id: col.integer().primaryKey() }, rls: "admin-only", history: true });
const parts = defineTable("parts", {
    columns: { id: col.integer().primaryKey(), sku: col.text() },
    relations: { owner: rel.belongsTo(() => owners) },
    rls: "admin-only", history: true
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([owners, parts], "INSERT INTO owners VALUES (1); INSERT INTO parts (id, sku, owner_id) VALUES (1, 'a', 1), (2, 'b', NULL), (3, 'c', NULL)");
    const [{ conname }] = await s.rows("SELECT conname FROM pg_constraint WHERE conrelid = 'parts'::regclass AND contype = 'f'");
    await s.rows(`ALTER TABLE parts DROP CONSTRAINT "${String(conname)}"`);
    await s.rows("ALTER TABLE parts ADD CONSTRAINT parts_owner FOREIGN KEY (owner_id) REFERENCES owners (id) DEFERRABLE INITIALLY DEFERRED");
    await s.rows("ALTER TABLE parts ADD CONSTRAINT parts_sku UNIQUE (sku) DEFERRABLE INITIALLY DEFERRED");
});
afterAll(() => s.close());

describe("a write refused at its COMMIT", () => {
    it.each<[name: string, method: string, path: string, body: Row | undefined, status: number, code: string]>([
        ["a create that repeats a value", "POST", "parts", { id: 9, sku: "a" }, 409, "PG_23505"],
        ["an update that does", "PATCH", "parts/2", { sku: "a" }, 409, "PG_23505"],
        ["a bulk update that does", "PATCH", "parts/bulk", { updates: [{ id: 2, data: { sku: "a" } }, { id: 3, data: { sku: "z" } }] }, 409, "PG_23505"],
        ["a batch that does", "POST", "_batch", { operations: [{ op: "update", table: "parts", id: 2, values: { sku: "a" } }] }, 409, "PG_23505"],
        ["a link to a row that is not there", "PATCH", "parts/2", { ownerId: 7 }, 400, "PG_23503"],
        ["a delete of a row others reference", "DELETE", "owners/1", undefined, 409, "PG_23503"]
    ])("answers %s by its reason", async (_name, method, path, body, status, code) => {
        const before = await s.rows("SELECT * FROM parts ORDER BY id");
        const answer = await s.rest(ADMIN, path, method, body);
        expect({ status: answer.status, code: answer.body.error?.code }).toEqual({ status, code });
        expect(await s.rows("SELECT * FROM parts ORDER BY id")).toEqual(before);
        expect(await s.rows("SELECT * FROM cora.entity_history")).toEqual([]);
    });

    it("names the table and the field", async () => {
        const answer = await s.rest(ADMIN, "parts/2", "PATCH", { ownerId: 7 });
        expect(answer.body.error).toMatchObject({ details: { collection: "parts", violations: [{ field: "ownerId" }] } });
    });
});
