/**
 * `deleteAll` is deprecated for `deleteWhere`, and still does what it did: one
 * `DELETE FROM` of the whole table. The difference is why it is replaced: the
 * table's hooks, its trash and its history see nothing of it.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { resetDeprecationWarningsForTests } from "@corabase/common";
import { col, defineTable } from "@corabase/types";
import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

let asked: string[];
const notes = defineTable("notes", {
    columns: {
        id: col.integer().primaryKey(),
        ownerId: col.text(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    rls: [{ operation: "select", access: "public" }, { operation: "update", ownerField: "ownerId" }, { operation: "delete", ownerField: "ownerId" }],
    softDelete: true,
    history: true,
    hooks: { beforeDelete: ({ id }) => { asked.push(String(id)); } }
});

let s: PgliteStand;
let warned: string[];
let warn: { mockRestore(): void };
const ids = async (where = "") => (await s.rows(`SELECT id FROM notes ${where} ORDER BY id`)).map(row => row.id);
const deprecations = () => warned.filter(message => message.includes("deleteAll"));

beforeEach(async () => {
    asked = [];
    warned = [];
    resetDeprecationWarningsForTests();
    warn = jest.spyOn(console, "warn").mockImplementation((...message: unknown[]) => { warned.push(message.join(" ")); });
    s = await pgliteStand([notes], "INSERT INTO notes (id, owner_id) VALUES (1, 'plain'), (2, 'plain'), (3, 'other')", { policies: true });
});
afterEach(async () => {
    warn.mockRestore();
    await s.close();
});

describe("deleteAll", () => {
    it("still empties the table, and says once what to call instead", async () => {
        await s.driver.deleteAll("notes");
        expect(await ids()).toEqual([]);
        await s.driver.deleteAll("notes");
        expect(deprecations()).toEqual([expect.stringMatching(/`deleteAll` is deprecated; use `deleteWhere`/)]);
    });

    it("runs no hook, keeps nothing in the trash and records no history", async () => {
        await s.driver.deleteAll("notes");
        expect(asked).toEqual([]);
        expect(await s.rows("SELECT entity_id FROM cora.entity_history")).toEqual([]);
    });

    it("removes only the rows the policies let a caller delete, and warns the same", async () => {
        const caller = await s.driver.withAuth(PLAIN);
        await caller.deleteAll?.("notes");
        expect(await ids()).toEqual([3]);
        expect(deprecations()).toHaveLength(1);
    });

    it("has a replacement that runs the hooks, fills the trash and records history", async () => {
        expect(await s.driver.deleteWhere({ path: "notes", filter: { id: ["is-not-null", null] } })).toBe(3);
        expect(asked.sort()).toEqual(["1", "2", "3"]);
        expect(await ids("WHERE deleted_at IS NOT NULL")).toEqual([1, 2, 3]);
        expect(await s.rows("SELECT entity_id FROM cora.entity_history")).toHaveLength(3);
        expect(deprecations()).toEqual([]);
    });
});
