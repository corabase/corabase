/**
 * A page after a cursor continues from the row the cursor names, as the
 * database orders it — not as the row was served.
 *
 * Two things stand between a stored value and the served one: a JS number,
 * which cannot hold every `numeric` or `bigint`, and `afterRead`, which may
 * put anything in its place. Seeking past the served value repeated rows for
 * ever or stopped early. And the cursor is base64 anyone can read, so a value
 * `afterRead` replaced is not put in one.
 */
import { decodeCursor, encodeCursor } from "@corabase/common";
import { col, defineTable, rel, type AnyTableDef, type OrderByTuple } from "@corabase/types";

import { pgliteStand, PLAIN, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const amounts = defineTable("cur_amounts", {
    columns: { id: col.integer().primaryKey(), wei: col.numeric(), snow: col.bigint({ mode: "number" }), price: col.numeric({ precision: 10, scale: 2 }), ratio: col.doublePrecision() },
    rls: "admin-only"
});
const people: AnyTableDef = defineTable("cur_people", {
    columns: { id: col.integer().primaryKey(), name: col.text(), city: col.text(), friend_id: col.integer() },
    relations: { friend: rel.belongsTo(() => people, { localKey: "friend_id" }) },
    hooks: { afterRead: ({ values }) => ({ ...values, name: values.name === null ? "none" : "***" }) },
    rls: "admin-only"
});
/** The hook edits the row it is handed, in place. */
const inPlace = defineTable("cur_in_place", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    hooks: { afterRead: ({ values }) => { values.name = "***"; return values; } },
    rls: "admin-only"
});

const SEED = `
    INSERT INTO cur_amounts (id, wei, snow, price, ratio) VALUES
        (1, 1000000000000000001, 9007199254740993, 1.10, 1), (2, 1000000000000000002, 9007199254740992, 1.20, 'Infinity'),
        (3, 1000000000000000003, 9007199254740995, 1.20, 2), (4, 1000000000000000003, 9223372036854775807, 1.30, 'Infinity'),
        (5, NULL, 9223372036854775806, NULL, NULL), (6, 0.10000000000000000001, 5, 9.99, 3), (7, 0.10000000000000000002, NULL, 1.10, 4);
    INSERT INTO cur_people (id, name, city) VALUES (1, 'eve', 'x'), (2, 'bob', 'x'), (3, NULL, 'y'), (4, 'ann', 'y'), (5, 'bob', 'z'), (6, 'dan', 'z');
    INSERT INTO cur_in_place (id, name) VALUES (1, 'c'), (2, 'a'), (3, 'b'), (4, 'd');
`;

let stand: PgliteStand;
beforeAll(async () => { stand = await pgliteStand([amounts, people, inPlace], SEED); }, 300_000);
afterAll(async () => { await stand?.close(); });

/** Every id of `table` in pages of two, over REST, and the cursors between them. */
async function walk(table: string, orderBy: string): Promise<{ ids: unknown[]; cursors: string[] }> {
    const ids: unknown[] = [];
    const cursors: string[] = [];
    let after = "";
    for (let page = 0; page < 8; page++) {
        const { status, body } = await stand.rest(PLAIN, `${table}?orderBy=${orderBy}&limit=2${after}`);
        expect(status).toBe(200);
        ids.push(...(body.data ?? []).map(row => row.id));
        const next = body.meta?.nextCursor;
        if (!next) break;
        cursors.push(next);
        after = `&after=${encodeURIComponent(next)}`;
    }
    return { ids, cursors };
}
const whole = async (table: string, order: string) =>
    (await stand.rows(`SELECT id FROM ${table} ORDER BY ${order}, id DESC`)).map(row => row.id);
const page = async (table: string, orderBy: OrderByTuple[], row: Row, id: unknown) =>
    stand.rest(PLAIN, `${table}?limit=3&after=${encodeURIComponent(encodeCursor(orderBy, row, id) ?? "")}`);

describe("a cursor over numbers a JS number cannot hold", () => {
    it.each(["wei", "snow", "price", "ratio"])("pages %s in both directions, each row once", async (column) => {
        expect((await walk("cur_amounts", `${column}:asc`)).ids).toEqual(await whole("cur_amounts", `${column} ASC`));
        expect((await walk("cur_amounts", `${column}:desc`)).ids).toEqual(await whole("cur_amounts", `${column} DESC`));
    });

    it("pages them through the in-process SDK", async () => {
        const data = await stand.sdk(PLAIN);
        const rows = await data.table("cur_amounts").findAll({ orderBy: ["wei", "asc"], pageSize: 2 });
        expect(rows.map(row => row.id)).toEqual(await whole("cur_amounts", "wei ASC"));
    });

    it("continues where the page ended when its last row is gone", async () => {
        const { status, body } = await page("cur_amounts", [["snow", "asc"]], { snow: 6 }, 999);
        expect(status).toBe(200);
        expect(body.data?.map(row => row.id)).toEqual([2, 1, 3]);
    });
});

describe("a cursor over a column afterRead replaces", () => {
    it.each(["cur_people", "cur_in_place"])("pages %s by the stored value, each row once", async (table) => {
        expect((await walk(table, "name:asc")).ids).toEqual(await whole(table, "name ASC"));
        expect((await walk(table, "name:desc")).ids).toEqual(await whole(table, "name DESC"));
    });

    it("carries neither the stored value nor the one served in its place", async () => {
        const { cursors } = await walk("cur_people", "name:asc");
        expect(cursors.map(cursor => decodeCursor(cursor).values)).toEqual(cursors.map(() => ({})));
        expect(cursors.map(cursor => Buffer.from(cursor, "base64url").toString()).join()).not.toMatch(/ann|bob|\*\*\*/);
    });

    it("still carries a value afterRead left alone, so a page survives its last row", async () => {
        const { cursors } = await walk("cur_people", "city:asc");
        expect(decodeCursor(cursors[0]).values).toEqual({ city: "x" });
        await stand.db.exec("DELETE FROM cur_people WHERE id = 1");
        try {
            const { status, body } = await stand.rest(PLAIN, `cur_people?orderBy=city:asc&limit=2&after=${encodeURIComponent(cursors[0])}`);
            expect(status).toBe(200);
            expect(body.data?.map(row => row.id)).toEqual([4, 3]);
        } finally {
            await stand.db.exec("INSERT INTO cur_people (id, name, city) VALUES (1, 'eve', 'x')");
        }
    });

    /** A cursor issued before cursors said so: it may hold what was served. */
    const before = (values: Row, id: unknown) => encodeURIComponent(Buffer.from(
        JSON.stringify({ k: [["name", "asc"]], v: values, i: id })
    ).toString("base64url"));

    it("does not write an included row into the cursor that sorts by its relation", async () => {
        await stand.db.exec("UPDATE cur_people SET friend_id = 7 - id");
        const { ids, cursors } = await walk("cur_people", "friend:asc&include=friend");
        expect(ids).toEqual([6, 5, 4, 3, 2, 1]);
        expect(cursors.map(cursor => decodeCursor(cursor).values)).toEqual(cursors.map(() => ({})));
    });

    it("reads a cursor that holds the served value by its row, not its value", async () => {
        const { status, body } = await stand.rest(PLAIN, `cur_people?orderBy=name:asc&limit=3&after=${before({ name: "***" }, 4)}`);
        expect(status).toBe(200);
        expect(body.data?.map(row => row.id)).toEqual([5, 2, 6]);
    });

    it("refuses one whose row is gone rather than guess where it stood", async () => {
        const { status, body } = await stand.rest(PLAIN, `cur_people?orderBy=name:asc&limit=3&after=${before({ name: "***" }, 99)}`);
        expect({ status, code: body.error?.code }).toEqual({ status: 400, code: "INVALID_CURSOR" });
    });
});
