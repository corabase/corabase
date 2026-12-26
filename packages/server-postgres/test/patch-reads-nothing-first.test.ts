/**
 * An unconditional `PATCH` or `DELETE` of one row is one statement.
 *
 * The routes ask the driver whether the row is there before the write, to
 * answer a 404, and the driver read the whole row for it: a round trip and
 * every column of the row, on every edit, where the write itself says it when
 * the row is not there. What a caller is answered must not change with it: a
 * missing row is a 404 before anything else that is wrong with the request,
 * and a row the rules hide is a missing one.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, defineView } from "@corabase/types";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";

const OWN = [{ operation: "all", ownerField: "ownerId" }] as const;
const ann = testUser({ uid: "ann", roles: ["user"] });

const plain = defineTable("plain", {
    columns: {
        id: col.integer().primaryKey(),
        ownerId: col.text().notNull(),
        title: col.text().unique(),
        size: col.integer()
    },
    rls: [...OWN]
});
/** Readable by everybody, written by its owner. */
const shared = defineTable("shared", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text().notNull(), title: col.text() },
    rls: [{ operation: "select", using: "true" }, { operation: "update", ownerField: "ownerId" }, { operation: "delete", ownerField: "ownerId" }]
});
const served: string[] = [];
const hooked = defineTable("hooked", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text().notNull(), title: col.text() },
    rls: [...OWN],
    hooks: { afterRead: ({ values }) => { served.push(String(values.id)); return values; } }
});

const keyed = defineTable("keyed", {
    columns: { id: col.uuid().primaryKey(), ownerId: col.text().notNull(), title: col.text() },
    rls: [...OWN]
});
const listed = defineView("listed", {
    query: "SELECT id, title FROM public.plain",
    columns: { id: col.integer().primaryKey(), title: col.text() }
});
const KEY = "c4ca4238-a0b9-4382-8dcc-509a6f75849b";

let stand: PgliteStand;
let statements: string[];

beforeEach(async () => {
    stand = await pgliteStand([plain, shared, hooked, keyed, listed], `
        INSERT INTO plain VALUES (1, 'ann', 'mine', 1), (2, 'bob', 'theirs', 1), (3, 'ann', 'also mine', 1);
        INSERT INTO shared VALUES (1, 'ann', 'mine'), (2, 'bob', 'theirs');
        INSERT INTO hooked VALUES (1, 'ann', 'mine');
        INSERT INTO keyed VALUES ('${KEY}', 'ann', 'mine');
    `, { policies: true });
    statements = [];
    const query = stand.db.query.bind(stand.db);
    jest.spyOn(stand.db, "query").mockImplementation((text, ...rest) => { statements.push(text); return query(text, ...rest); });
});
afterEach(async () => {
    jest.restoreAllMocks();
    await stand.close();
});

/** The statements on the application's own tables. */
const onTables = () => statements.filter(text => /"(plain|shared|hooked)"/.test(text)).map(text => text.trim().split(/\s/)[0].toLowerCase());
const NOT_FOUND = (id: number, table = "plain") => ({
    status: 404,
    body: { error: { code: "NOT_FOUND", message: `No row with id '${id}' in '${table}'. It may not exist, or it may be hidden from this caller by row-level security.` } }
});

describe("one row by its id, without If-Match", () => {
    it("PATCH sends the UPDATE alone, and answers the row", async () => {
        const answer = await stand.rest(ann, "plain/1", "PATCH", { size: 2 });
        expect(answer).toMatchObject({ status: 200, body: { id: 1, ownerId: "ann", title: "mine", size: 2 } });
        expect(onTables()).toEqual(["update"]);
    });

    it("DELETE sends the DELETE alone", async () => {
        expect((await stand.rest(ann, "plain/1", "DELETE")).status).toBe(204);
        expect(onTables()).toEqual(["delete"]);
        expect(await stand.rows("SELECT id FROM plain ORDER BY id")).toEqual([{ id: 2 }, { id: 3 }]);
    });

    it.each(["PATCH", "DELETE"])("%s of a row the rules hide is the 404 of one that is not there, and changes nothing", async (method) => {
        const body = method === "PATCH" ? { size: 2 } : undefined;
        expect(await stand.rest(ann, "plain/2", method, body)).toMatchObject(NOT_FOUND(2));
        expect(await stand.rest(ann, "plain/99", method, body)).toMatchObject(NOT_FOUND(99));
        expect(await stand.rows("SELECT owner_id, size FROM plain WHERE id = 2")).toEqual([{ owner_id: "bob", size: 1 }]);
    });

    it.each(["PATCH", "DELETE"])("%s of a row the caller reads and may not write is a refusal, not a 404", async (method) => {
        const answer = await stand.rest(ann, "shared/2", method, method === "PATCH" ? { title: "x" } : undefined);
        expect(answer).toMatchObject({ status: 403, body: { error: { code: "WRITE_DENIED" } } });
        expect(await stand.rows("SELECT title FROM shared WHERE id = 2")).toEqual([{ title: "theirs" }]);
    });

    it("a request that is wrong for a row that is not there is still the 404", async () => {
        // Its key moved, and a number no `integer` holds.
        expect(await stand.rest(ann, "plain/99", "PATCH", { id: 5 })).toMatchObject(NOT_FOUND(99));
        expect(await stand.rest(ann, "plain/99", "PATCH", { size: 99999999999 })).toMatchObject(NOT_FOUND(99));
        expect(await stand.rest(ann, "plain/2", "PATCH", { size: 99999999999 })).toMatchObject(NOT_FOUND(2));
    });

    it("and for a row that is there, its own error", async () => {
        expect((await stand.rest(ann, "plain/1", "PATCH", { id: 5 })).status).toBe(400);
        expect((await stand.rest(ann, "plain/1", "PATCH", { size: 99999999999 })).status).toBe(400);
        expect((await stand.rest(ann, "plain/1", "PATCH", { title: "also mine" })).status).toBe(409);
    });

    it.each(["PATCH", "DELETE"])("%s of a key no row can have is what a read of it answers", async (method) => {
        const read = await stand.rest(ann, "plain/99999999999999");
        expect(read).toMatchObject({ status: 400, body: { error: { code: "INVALID_FILTER_VALUE" } } });
        expect(await stand.rest(ann, "plain/99999999999999", method, method === "PATCH" ? { size: 2 } : undefined)).toEqual(read);
    });

    it.each(["PATCH", "DELETE"])("%s through a view is refused as read-only, the row there or not", async (method) => {
        for (const id of [1, 99]) {
            const answer = await stand.rest(ann, `listed/${id}`, method, method === "PATCH" ? { title: "x" } : undefined);
            expect(answer).toMatchObject({ status: 405, body: { error: { code: "TABLE_READ_ONLY" } } });
        }
    });

    it("a deleted row's event names it by its stored key, however the caller spelled it", async () => {
        const notified = jest.spyOn(stand.realtime, "notifyUpdate");
        expect((await stand.rest(ann, `keyed/${KEY.toUpperCase()}`, "DELETE")).status).toBe(204);
        expect(notified.mock.calls.map(([path, id, row]) => [path, id, row])).toEqual([["keyed", KEY, null]]);
    });

    it("If-Match still reads the row under a lock", async () => {
        const answer = await stand.rest(ann, "plain/1", "PATCH", { size: 2 }, { "If-Match": "\"stale\"" });
        expect(answer.status).toBe(412);
        expect(onTables()).toEqual(["select", "select"]);
    });

    it("an `afterRead` is handed the row judged and the row answered, as before", async () => {
        served.length = 0;
        expect((await stand.rest(ann, "hooked/1", "PATCH", { title: "x" })).status).toBe(200);
        expect(served).toEqual(["1", "1"]);
    });
});
