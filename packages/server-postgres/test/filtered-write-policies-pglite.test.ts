/**
 * A filtered write reaches the rows the caller's policies let them write, as
 * `UPDATE … WHERE` and `DELETE … WHERE` do under row-level security, whatever
 * the table does per row. With history, a hook or a trash the rows are written
 * one by one, and the first one the policies refused used to refuse the
 * request: turning history on turned an answer of 2 into a 403.
 *
 * A hook that refuses one of those rows still refuses them all.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, type AnyTableDef, type TableHooks } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

/** The rows hooks were asked about, and the one they refuse. */
let asked: string[];
let refused: string | undefined;
const ask = (what: string, id: unknown) => {
    asked.push(`${what} ${String(id)}`);
    if (String(id) === refused) throw new Error("not this one");
};

type Extra = { history?: boolean; softDelete?: boolean; hooks?: TableHooks };

const shared = defineTable("shared", { columns: { noteId: col.integer().primaryKey(), with: col.text() }, rls: [{ operation: "select", access: "public" }] });

/** Everyone reads every note; each may update and delete only some. */
const notes = (extra: Extra): AnyTableDef => defineTable("notes", {
    columns: {
        id: col.integer().primaryKey(),
        ownerId: col.text(),
        locked: col.boolean().notNull(),
        title: col.text(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    rls: [
        { operation: "select", access: "public" },
        { operation: "update", ownerField: "ownerId" },
        { operation: "delete", using: "owner_id = cora.uid() OR EXISTS (SELECT 1 FROM shared WHERE shared.note_id = notes.id AND shared.\"with\" = 'any''one')" },
        { operation: "delete", mode: "restrictive", using: "NOT locked" }
    ],
    ...extra
});

let s: PgliteStand;
afterEach(() => s.close());
const stand = async (extra: Extra) => {
    asked = [];
    refused = undefined;
    // 1 and 2 are the caller's, 3 is somebody else's, 4 anyone may delete, 5 is locked.
    s = await pgliteStand([shared, notes(extra)], `INSERT INTO shared VALUES (4, 'any''one');
    INSERT INTO notes (id, owner_id, locked, title) VALUES
        (1, 'plain', false, 'a'), (2, 'plain', false, 'a'), (3, 'other', false, 'a'), (4, 'other', false, 'a'), (5, 'plain', true, 'a')`, { policies: true });
};
const all = { where: { id: [">", 0] } };
const titles = () => s.rows("SELECT id, title FROM notes ORDER BY id");
const live = async () => (await s.rows("SELECT id FROM notes WHERE deleted_at IS NULL ORDER BY id")).map(row => row.id);

const hooks: TableHooks = {
    beforeSave: ({ id, values }) => { ask("save", id); return values; },
    beforeDelete: ({ id }) => { ask("delete", id); }
};

describe.each<{ how: string; extra: Extra }>([
    { how: "one statement", extra: {} },
    { how: "row by row, for history", extra: { history: true } },
    { how: "row by row, for hooks", extra: { hooks } }
])("a filtered write ($how)", ({ extra }) => {
    it("updates the rows the caller may update, and answers those", async () => {
        await stand(extra);
        const { status, body } = await s.rest(PLAIN, "notes/bulk", "PATCH", { ...all, data: { title: "b" } });
        expect(status).toBe(200);
        expect(body.meta).toEqual({ written: 3 });
        expect(body.data?.map(row => row.id).sort()).toEqual([1, 2, 5]);
        expect((await titles()).filter(row => row.title !== "b").map(row => row.id)).toEqual([3, 4]);
        if (extra.hooks) expect(asked.sort()).toEqual(["save 1", "save 2", "save 5"]);
    });

    it("deletes the rows the caller may delete, and counts those", async () => {
        await stand(extra);
        const { status, body } = await s.rest(PLAIN, "notes/bulk/delete", "POST", all);
        expect({ status, meta: body.meta }).toEqual({ status: 200, meta: { deleted: 3 } });
        expect(await live()).toEqual([3, 5]);
        if (extra.hooks) expect(asked.sort()).toEqual(["delete 1", "delete 2", "delete 4"]);
        if (extra.history) expect((await s.rows("SELECT entity_id FROM cora.entity_history")).map(row => row.entity_id).sort()).toEqual(["1", "2", "4"]);
    });

    it("answers none for a filter that names only rows the caller may not write", async () => {
        await stand(extra);
        const other = { where: { id: ["==", 3] } };
        expect((await s.rest(PLAIN, "notes/bulk", "PATCH", { ...other, data: { title: "b" } })).body).toMatchObject({ data: [], meta: { written: 0 } });
        expect((await s.rest(PLAIN, "notes/bulk/delete", "POST", other)).body.meta).toEqual({ deleted: 0 });
        expect(await live()).toEqual([1, 2, 3, 4, 5]);
    });

    it("still refuses the whole request for new values a policy rejects", async () => {
        await stand(extra);
        const { status, body } = await s.rest(PLAIN, "notes/bulk", "PATCH", { ...all, data: { ownerId: "other" } });
        expect({ status, code: body.error?.code }).toEqual({ status: 403, code: "WRITE_DENIED" });
        expect(await s.rows("SELECT id FROM notes WHERE owner_id = 'plain' ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }, { id: 5 }]);
    });

    it("writes every row for a caller no policy binds", async () => {
        await stand(extra);
        expect(await s.driver.updateWhere({ path: "notes", filter: { id: [">", 0] }, values: { title: "b" } })).toHaveLength(5);
        expect(await s.driver.deleteWhere({ path: "notes", filter: { id: [">", 0] } })).toBe(5);
    });
});

describe("a filtered write row by row", () => {
    it("is refused whole by a hook that refuses one of the rows", async () => {
        await stand({ hooks });
        refused = "2";
        expect((await s.rest(PLAIN, "notes/bulk", "PATCH", { ...all, data: { title: "b" } })).status).toBe(400);
        expect((await s.rest(PLAIN, "notes/bulk/delete", "POST", all)).status).toBe(400);
        expect((await titles()).filter(row => row.title === "b")).toEqual([]);
        expect(await live()).toEqual([1, 2, 3, 4, 5]);
    });

    it("moves to the trash the rows the caller may update, which is what trashing one is", async () => {
        await stand({ softDelete: true });
        const { status, body } = await s.rest(PLAIN, "notes/bulk/delete", "POST", all);
        expect({ status, meta: body.meta }).toEqual({ status: 200, meta: { deleted: 3 } });
        expect(await live()).toEqual([3, 4]);
    });

    it("says so when the role may not update the table at all", async () => {
        await stand({ history: true });
        await s.db.exec("REVOKE UPDATE ON notes FROM cora_user");
        expect((await s.rest(PLAIN, "notes/bulk", "PATCH", { ...all, data: { title: "b" } })).status).toBeGreaterThanOrEqual(400);
        expect((await s.rest(ADMIN, "notes/bulk/delete", "POST", { where: { id: ["==", 4] } })).body.meta).toEqual({ deleted: 1 });
    });
});
