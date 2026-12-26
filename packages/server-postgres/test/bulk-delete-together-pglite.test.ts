/**
 * A bulk delete with nothing to run per row is one statement, and refuses what
 * the row-by-row one refuses, with the same words: a thousand ids were a
 * thousand round trips.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef, type TableHookContext } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const key = () => col.integer().primaryKey();
const everyone = [{ operation: "all", access: "authenticated" }] as const;
const authors = defineTable("authors", { columns: { id: key(), ownerId: col.text() }, rls: [{ operation: "all", ownerField: "ownerId" }] });
const books = defineTable("books", {
    columns: { id: key(), authorId: col.integer() },
    relations: { author: rel.belongsTo(() => authors, { localKey: "author_id", onDelete: "restrict" }) }, rls: everyone
});
const folders: AnyTableDef = defineTable("folders", {
    columns: { id: key(), parentId: col.integer() },
    relations: { parent: rel.belongsTo((): AnyTableDef => folders, { localKey: "parent_id", onDelete: "no action" }) }, rls: everyone
});
const logged = defineTable("logged", { columns: { id: key() }, history: true, rls: everyone });
const trash = defineTable("trash", { columns: { id: key(), deletedAt: col.timestamp({ withTimezone: true }) }, softDelete: true, rls: everyone });
const seen: unknown[] = [];
const watched = defineTable("watched", {
    columns: { id: key() }, rls: everyone,
    hooks: { afterDelete: async ({ id }: { id: unknown; context: TableHookContext }) => { seen.push(id); } }
});

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([authors, books, folders, logged, trash, watched], "", { policies: true });
});
afterAll(() => s.close());
beforeEach(async () => {
    seen.length = 0;
    await s.db.exec(`
        TRUNCATE authors, books, folders, logged, trash, watched, cora.entity_history;
        INSERT INTO authors SELECT g, CASE WHEN g <= 20 THEN 'plain' ELSE 'other' END FROM generate_series(1, 30) g;
        INSERT INTO books VALUES (1, 5);
        INSERT INTO folders VALUES (1, NULL), (2, 1);
        INSERT INTO logged SELECT generate_series(1, 5);
        INSERT INTO trash SELECT generate_series(1, 5);
        INSERT INTO watched SELECT generate_series(1, 5);
    `);
});

/** The DELETE statements a bulk delete sends, and its answer. */
async function remove(table: string, ids: unknown[], user = ADMIN, extra = "") {
    const sent: string[] = [];
    const query = jest.spyOn(s.db, "query").mockImplementation(async (...args) => {
        sent.push(args[0]);
        return Object.getPrototypeOf(s.db).query.apply(s.db, args);
    });
    const { status, body } = await s.rest(user, `${table}/bulk/delete${extra}`, "POST", { ids });
    query.mockRestore();
    const left = (await s.rows(`SELECT id FROM ${table} ORDER BY id`)).map(row => row.id);
    return { status, error: body.error, deletes: sent.filter(statement => /^delete from "/i.test(statement)).length, left };
}

describe("a bulk delete", () => {
    it("of rows with nothing to run for each is one statement", async () => {
        const ids = [3, 1, 2, 12, 11, 10];
        const answer = await remove("authors", ids, PLAIN);
        expect(answer).toMatchObject({ status: 200, error: undefined, deletes: 1 });
        expect(answer.left).toHaveLength(24);
        expect(answer.left).toEqual(expect.not.arrayContaining(ids));
    });

    it.each<[string, unknown[], number, string]>([
        ["a row that is not there", [1, 999, 2], 404, "Delete 1 of 3 (id 999) failed"],
        ["a row the caller's rules hide", [1, 2, 25], 404, "Delete 2 of 3 (id 25) failed"],
        ["a row named twice", [1, 2, 1], 404, "Delete 2 of 3 (id 1) failed"],
        ["a row named in two spellings", ["7", "07"], 404, "Delete 1 of 2 (id \"07\") failed"],
        ["an id the key cannot hold", [1, "abc"], 404, "Delete 1 of 2 (id \"abc\") failed"],
        ["a row another table keeps", [4, 5, 6], 409, "Delete 1 of 3 (id 5) failed"]
    ])("with %s deletes nothing and names it", async (_, ids, status, message) => {
        const answer = await remove("authors", ids, PLAIN);
        expect({ status: answer.status, left: answer.left.length }).toEqual({ status, left: 30 });
        expect(JSON.stringify(answer.error)).toContain(JSON.stringify(message).slice(1, -1));
    });

    it("of rows that hang on each other keeps the order it was given", async () => {
        expect(await remove("folders", [1, 2])).toMatchObject({ status: 409, left: [1, 2] });
        expect(await remove("folders", [2, 1])).toMatchObject({ status: 200, deletes: 2, left: [] });
    });

    it("runs the hooks, the history and the trash for each row", async () => {
        expect(await remove("watched", [2, 1])).toMatchObject({ status: 200, left: [3, 4, 5] });
        expect(seen.map(Number)).toEqual([2, 1]);
        expect(await remove("logged", [2, 1])).toMatchObject({ status: 200, left: [3, 4, 5] });
        expect((await s.rows("SELECT entity_id FROM cora.entity_history WHERE action = 'delete' ORDER BY 1")).map(row => row.entity_id)).toEqual(["1", "2"]);
        expect(await remove("trash", [2, 1])).toMatchObject({ status: 200, deletes: 0, left: [1, 2, 3, 4, 5] });
        expect(await remove("trash", [2, 3], ADMIN, "?hard=true")).toMatchObject({ status: 200, deletes: 1, left: [1, 4, 5] });
    });
});
