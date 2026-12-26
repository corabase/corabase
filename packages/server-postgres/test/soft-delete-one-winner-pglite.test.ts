/**
 * A row leaves for the trash once. A write that read the row before another
 * one trashed it finds nothing to write, as it would had the row been deleted
 * for good: a 404, and nothing of it kept.
 *
 * The other write is made here by the losing write's own `before*` hook, which
 * runs where the race is: after the row is read, before it is written.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { CorabaseCallContext } from "@corabase/types";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

type Data = CorabaseCallContext["data"];
type Docs = ReturnType<Data["table"]>;
/** What the next hook does first, once. */
let meanwhile: ((docs: Docs) => Promise<unknown>) | undefined;
const interrupt = async (data: Data) => {
    const act = meanwhile;
    meanwhile = undefined;
    await act?.(data.table("docs"));
};
const docs = defineTable("docs", {
    columns: { id: col.integer().primaryKey(), name: col.text(), hits: col.integer(), deletedAt: col.timestamp({ withTimezone: true }) },
    rls: "admin-only",
    softDelete: { field: "deletedAt" },
    history: true,
    hooks: {
        beforeDelete: async ({ context }) => { await interrupt(context.data); },
        beforeSave: async ({ values, context }) => { await interrupt(context.data); return values; }
    }
});

let s: PgliteStand;
beforeEach(async () => {
    meanwhile = undefined;
    s = await pgliteStand([docs], "INSERT INTO docs VALUES (1, 'one', 1, NULL), (2, 'two', 1, NULL), (3, 'three', 1, now())");
});
afterEach(() => s.close());

const live = () => s.rows("SELECT id, name, hits FROM docs WHERE deleted_at IS NULL ORDER BY id");
const history = () => s.rows("SELECT entity_id AS id, action FROM cora.entity_history ORDER BY updated_at");
const untouched = [{ id: 1, name: "one", hits: 1 }, { id: 2, name: "two", hits: 1 }];

describe("a write to a row another write trashed meanwhile", () => {
    const trashIt = () => { meanwhile = data => data.delete(1); };

    it.each<[string, () => Promise<{ status: number }>]>([
        ["DELETE", () => s.rest(ADMIN, "docs/1", "DELETE")],
        ["a bulk delete", () => s.rest(ADMIN, "docs/bulk/delete", "POST", { ids: [1] })],
        ["a bulk delete of several", () => s.rest(ADMIN, "docs/bulk/delete", "POST", { ids: [1, 2] })],
        ["PATCH", () => s.rest(ADMIN, "docs/1", "PATCH", { name: "late" })],
        ["PATCH with an operation", () => s.rest(ADMIN, "docs/1", "PATCH", { hits: { $inc: 1 } })],
        ["a batch update", () => s.rest(ADMIN, "_batch", "POST", { operations: [{ op: "update", table: "docs", id: 1, values: { name: "late" } }] })]
    ])("%s is a 404 and leaves nothing", async (_name, write) => {
        trashIt();
        expect(await write()).toMatchObject({ status: 404 });
        expect(meanwhile).toBeUndefined();
        expect(await live()).toEqual(untouched);
        expect(await history()).toEqual([]);
    });

    it("purges it all the same", async () => {
        trashIt();
        expect(await s.rest(ADMIN, "docs/1?hard=true", "DELETE")).toMatchObject({ status: 204 });
        expect(await s.rows("SELECT id FROM docs ORDER BY id")).toEqual([{ id: 2 }, { id: 3 }]);
    });
});

describe("the trash", () => {
    it("is still left by a restore, with other values too", async () => {
        expect(await s.rest(ADMIN, "docs/3", "PATCH", { deletedAt: null, name: "back" })).toMatchObject({ status: 200 });
        expect(await live()).toEqual([...untouched, { id: 3, name: "back", hits: 1 }]);
    });

    it("is entered once, and only by a live row", async () => {
        expect(await s.rest(ADMIN, "docs/1", "DELETE")).toMatchObject({ status: 204 });
        expect(await s.rest(ADMIN, "docs/1", "DELETE")).toMatchObject({ status: 404 });
        expect(await history()).toEqual([{ id: "1", action: "delete" }]);
    });
});
