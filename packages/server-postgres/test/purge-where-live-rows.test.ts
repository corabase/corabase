/**
 * `deleteWhere({ hard: true })` removes the live rows its filter matches, and
 * rows in the trash only when the filter asks for them.
 *
 * On a table with no hook and no history the purge was one `DELETE … WHERE`
 * with no soft-delete condition, so `where title = 'a'` also removed the
 * trashed rows titled `a`, which no count or list had shown. The same call on
 * a table with a hook left them.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, type AnyTableDef } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const notes = (extra: { history?: true; hooks?: { afterDelete: () => void } }): AnyTableDef => defineTable("notes", {
    columns: { id: col.integer().primaryKey(), title: col.text(), deletedAt: col.timestamp({ withTimezone: true }) },
    softDelete: true,
    ...extra,
    rls: "admin-only"
});

let s: PgliteStand;
afterEach(() => s.close());

describe.each([
    ["one statement", {}],
    ["row by row, for a hook", { hooks: { afterDelete: () => undefined } }],
    ["row by row, for history", { history: true as const }]
])("a filtered purge (%s)", (_name, extra) => {
    const left = async () => (await s.rows("SELECT id FROM notes ORDER BY id")).map(row => row.id);
    const purge = (body: Record<string, unknown>) => s.rest(ADMIN, "notes/bulk/delete?hard=true", "POST", body);
    const stand = async () => {
        s = await pgliteStand([notes(extra)], "INSERT INTO notes VALUES (1, 'a', NULL), (2, 'a', now()), (3, 'b', NULL), (4, 'b', now())");
    };

    it("leaves the trashed rows the filter matches", async () => {
        await stand();
        expect((await purge({ where: { title: ["==", "a"] } })).body.meta).toEqual({ deleted: 1 });
        expect(await left()).toEqual([2, 3, 4]);
    });

    it("leaves them under a logical group too", async () => {
        await stand();
        expect((await purge({ logical: "or(title.eq.a,title.eq.b)" })).body.meta).toEqual({ deleted: 2 });
        expect(await left()).toEqual([2, 4]);
    });

    it("empties the trash a filter names", async () => {
        await stand();
        expect((await purge({ where: { deletedAt: ["!=", null], title: ["==", "a"] } })).body.meta).toEqual({ deleted: 1 });
        expect(await left()).toEqual([1, 3, 4]);
        expect((await purge({ logical: "and(deletedAt.notnull.null)" })).body).toMatchObject({ meta: { deleted: 1 } });
        expect(await left()).toEqual([1, 3]);
    });

    it("purges a trashed row by its id", async () => {
        await stand();
        expect((await purge({ ids: [2] })).body.meta).toEqual({ deleted: 1 });
        expect(await left()).toEqual([1, 3, 4]);
    });
});
