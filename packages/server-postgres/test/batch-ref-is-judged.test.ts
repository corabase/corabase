/**
 * A `$ref` in a batch stands for a value nobody has seen when the body is
 * checked. The same checks run on what it became: a link's closed column, a
 * field operation and a text over its limit are refused through a reference as
 * they are when sent outright, and the whole batch is undone.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const staff: AnyTableDef = defineTable("staff", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        code: col.varchar({ length: 3 }),
        score: col.integer(),
        price: col.numeric({ precision: 10, scale: 2 }),
        hiredAt: col.timestamp({ withTimezone: true }),
        labels: col.text().array(),
        data: col.jsonb()
    },
    relations: {
        tags: rel.manyToMany(() => tags, {
            through: "staff_tags", sourceKey: "staff_id", targetKey: "tag_id",
            pivot: { note: col.text(), approved: col.text().access({ write: ["admin"] }) }
        })
    },
    rls: "admin-only"
});
const tags: AnyTableDef = defineTable("tags", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: "admin-only" });

let stand: PgliteStand;
beforeEach(async () => {
    stand = await pgliteStand([staff, tags], `
        INSERT INTO staff (id, name, score) VALUES (1, 'ann', 1), (2, 'bob', 2);
        INSERT INTO tags VALUES (7, 'x');`);
});
afterEach(() => stand.close());

const batch = (user: typeof PLAIN, operations: Record<string, unknown>[]) => stand.rest(user, "_batch", "POST", { operations });

/** Write `data` on one row, then have another row's `field` refer to it. */
const throughRef = (user: typeof PLAIN, field: string, data: unknown) => batch(user, [
    { op: "update", table: "staff", id: 2, values: { data }, ref: "a" },
    { op: "update", table: "staff", id: 1, values: { [field]: { $ref: "a.data" } } }
]);

describe("a value that came through a $ref", () => {
    it("cannot write a link's closed column, and undoes the batch", async () => {
        const link = [{ id: 7, _pivot: { approved: "yes" } }];
        const answer = await throughRef(PLAIN, "tags", link);
        expect(answer.status).toBe((await stand.rest(PLAIN, "staff/1", "PATCH", { tags: link })).status);
        expect(answer.status).toBeGreaterThanOrEqual(400);
        expect(await stand.rows("SELECT * FROM staff_tags")).toEqual([]);
        expect(await stand.rows("SELECT data FROM staff WHERE id = 2")).toEqual([{ data: null }]);
    });

    it("writes what the caller may write", async () => {
        expect((await throughRef(ADMIN, "tags", [{ id: 7, _pivot: { approved: "yes" } }])).status).toBe(200);
        expect(await stand.rows("SELECT staff_id, tag_id, approved FROM staff_tags")).toEqual([{ staff_id: 1, tag_id: 7, approved: "yes" }]);
    });

    it("answers to the column's rules", async () => {
        const answer = await batch(PLAIN, [
            { op: "update", table: "staff", id: 2, values: { name: "far too long" }, ref: "a" },
            { op: "update", table: "staff", id: 1, values: { code: { $ref: "a.name" } } }
        ]);
        expect(answer.status).toBe(400);
        expect(await stand.rows("SELECT name, code FROM staff ORDER BY id")).toEqual([{ name: "ann", code: null }, { name: "bob", code: null }]);
    });

    it("still copies every ordinary kind of value", async () => {
        const answer = await batch(PLAIN, [
            { op: "create", table: "staff", values: { id: 3, name: "cy", code: "abc", score: 5, price: 12.5, hiredAt: "2026-01-02T03:04:05.000Z", labels: ["x", "y"], data: { a: [1] } }, ref: "a" },
            {
                op: "create", table: "staff", values: {
                    id: 4, name: { $ref: "a.name" }, code: { $ref: "a.code" }, score: { $ref: "a.id" }, price: { $ref: "a.price" },
                    hiredAt: { $ref: "a.hiredAt" }, labels: { $ref: "a.labels" }, data: { copied: { $ref: "a.data" } }
                }
            }
        ]);
        expect(answer).toMatchObject({ status: 200 });
        const [from, to] = await stand.rows("SELECT name, code, price, hired_at, labels, data FROM staff WHERE id > 2 ORDER BY id");
        expect(to).toEqual({ ...from, data: { copied: { a: [1] } } });
    });

    it("names no field but the row's own", async () => {
        const answer = await batch(PLAIN, [
            { op: "update", table: "staff", id: 2, values: { name: "b" }, ref: "a" },
            { op: "update", table: "staff", id: 1, values: { data: { $ref: "a.constructor" } } }
        ]);
        expect(answer).toMatchObject({ status: 400, body: { error: { code: "INVALID_BATCH_REF" } } });
    });
});
