/**
 * An upsert that finds no row under its key, and meets one another write put
 * there before its INSERT ran, updated that row: history, `afterSave` and
 * `afterCommit` say so, and a row trashed meanwhile is refused as one that was
 * in the trash all along.
 *
 * The other write is made here by the upsert's own `beforeSave`, which runs
 * where the race is: after the row is looked for, before it is written.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { CorabaseCallContext } from "@corabase/types";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

type Data = CorabaseCallContext["data"];
/** What the next `beforeSave` does first, once. */
let meanwhile: ((data: Data) => Promise<unknown>) | undefined;
let told: unknown[] = [];

const interrupt = async (data: Data) => {
    const act = meanwhile;
    meanwhile = undefined;
    await act?.(data);
};
const docs = defineTable("docs", {
    columns: {
        id: col.integer().primaryKey(), code: col.text().unique(), name: col.text(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    rls: "admin-only",
    softDelete: { field: "deletedAt" },
    history: true,
    hooks: {
        beforeSave: async ({ values, context }) => { await interrupt(context.data); return values; },
        afterSave: ({ id, status, previousValues }) => { told.push(["afterSave", id, status, previousValues?.name]); },
        afterCommit: ({ id, operation, previousValues }) => { told.push(["afterCommit", id, operation, previousValues?.name]); }
    }
});
const tags = defineTable("tags", {
    columns: { id: col.text().primaryKey() }, rls: "admin-only", history: true,
    hooks: { beforeSave: async ({ values, context }) => { await interrupt(context.data); return values; } }
});

let s: PgliteStand;
beforeEach(async () => {
    meanwhile = undefined;
    told = [];
    s = await pgliteStand([docs, tags], "INSERT INTO docs VALUES (1, 'a', 'one', NULL)");
});
afterEach(() => s.close());

const history = () => s.rows("SELECT entity_id AS id, action, previous_values->>'name' AS before FROM cora.entity_history ORDER BY updated_at");

describe("an upsert that meets a row put there meanwhile", () => {
    it.each<[string, string, Record<string, unknown>]>([
        ["by its key", "docs?on_conflict=id", { id: 9, code: "z", name: "second" }],
        ["by a natural key", "docs?on_conflict=code", { id: 10, code: "z", name: "second" }]
    ])("updated it, %s", async (_name, path, body) => {
        meanwhile = data => data.table("docs").create({ id: 9, code: "z", name: "first" });
        const answer = await s.rest(ADMIN, path, "POST", body);
        expect(answer.body).toMatchObject({ id: 9, name: "second" });
        expect(await history()).toEqual([
            { id: "9", action: "create", before: null },
            { id: "9", action: "update", before: "first" }
        ]);
        expect(told.filter(entry => Array.isArray(entry) && entry[0] === "afterSave")).toEqual([
            ["afterSave", "9", "new", undefined], ["afterSave", "9", "existing", "first"]
        ]);
        expect(told.filter(entry => Array.isArray(entry) && entry[0] === "afterCommit")).toEqual([
            ["afterCommit", "9", "create", undefined], ["afterCommit", "9", "update", "first"]
        ]);
    });

    it("changed nothing, when its key is all it carries", async () => {
        meanwhile = data => data.table("tags").create({ id: "new" });
        expect((await s.rest(ADMIN, "tags?on_conflict=id", "POST", { id: "new" })).body).toEqual({ id: "new" });
        expect(await history()).toEqual([{ id: "new", action: "create", before: null }]);
    });

    it("created it when nobody was there", async () => {
        expect(await s.rest(ADMIN, "docs?on_conflict=id", "POST", { id: 9, code: "z", name: "only" })).toMatchObject({ status: 201 });
        expect(await history()).toEqual([{ id: "9", action: "create", before: null }]);
    });

    it("is refused when it is in the trash by then", async () => {
        meanwhile = async data => {
            await data.table("docs").create({ id: 9, code: "z", name: "first" });
            await data.table("docs").delete(9);
        };
        expect(await s.rest(ADMIN, "docs?on_conflict=id", "POST", { id: 9, code: "z", name: "second" }))
            .toMatchObject({ status: 409, body: { error: { code: "ROW_IN_TRASH" } } });
        expect(await s.rows("SELECT id FROM docs")).toEqual([{ id: 1 }]);
    });
});

describe("an upsert of a row trashed meanwhile", () => {
    it.each<[string, string, Record<string, unknown>]>([
        ["one", "docs?on_conflict=id", { id: 1, name: "late" }],
        ["several", "docs/bulk", { rows: [{ id: 1, name: "late" }], upsert: true }]
    ])("is the 409 of a row in the trash, %s", async (_name, path, body) => {
        meanwhile = data => data.table("docs").delete(1);
        expect(await s.rest(ADMIN, path, "POST", body))
            .toMatchObject({ status: 409, body: { error: { code: "ROW_IN_TRASH" } } });
        expect(meanwhile).toBeUndefined();
        expect(await s.rows("SELECT name, deleted_at FROM docs")).toEqual([{ name: "one", deleted_at: null }]);
        expect(await history()).toEqual([]);
    });
});
