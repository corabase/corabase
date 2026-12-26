/**
 * New rows upserted without their key are plain inserts, written together.
 *
 * The panel imports every file as an upsert, and a file of new rows names no
 * id: nothing to conflict on, so each row went out as an INSERT of its own, and
 * 50,000 of them took nineteen times as long as the same rows with ids.
 */
import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), code: col.text().unique(), title: col.text() },
    rls: "admin-only"
});

let s: PgliteStand;
let inserts: string[];
beforeEach(async () => {
    s = await pgliteStand([notes], "INSERT INTO notes (code, title) VALUES ('a', 'stored')");
    inserts = [];
    const query = s.db.query.bind(s.db);
    jest.spyOn(s.db, "query").mockImplementation((statement, ...rest) => {
        if (/^insert into "notes"/i.test(statement)) inserts.push(statement);
        return query(statement, ...rest);
    });
});
afterEach(async () => {
    jest.restoreAllMocks();
    await s.close();
});

const stored = async () => (await s.rows("SELECT id, code, title FROM notes ORDER BY id")).map(row => [row.id, row.code, row.title]);
const fifty = Array.from({ length: 50 }, (_, i) => ({ title: `n${i}` }));

it("writes them as one statement, and answers each in the order sent", async () => {
    const answered = await s.driver.saveMany({ path: "notes", rows: fifty, upsert: true });
    expect(answered.map(row => [row.id, row.title])).toEqual(fifty.map(({ title }, i) => [i + 2, title]));
    expect(await stored()).toHaveLength(51);
    expect(inserts).toHaveLength(1);
});

it("does so where they miss the column named to conflict on", async () => {
    await s.driver.saveMany({ path: "notes", rows: fifty, upsert: true, onConflict: ["code"] });
    expect(await stored()).toHaveLength(51);
    expect(inserts).toHaveLength(1);
});

it("still refuses one that collides elsewhere, and writes none", async () => {
    await expect(s.driver.saveMany<Row>({ path: "notes", rows: [{ title: "n" }, { title: "again", code: "a" }], upsert: true }))
        .rejects.toThrow(/^Row 1 of 2/);
    expect(await stored()).toEqual([[1, "a", "stored"]]);
});

it("still updates the stored row of a batch that names some keys", async () => {
    await s.driver.saveMany<Row>({ path: "notes", rows: [{ title: "new" }, { id: 1, title: "changed" }], upsert: true });
    expect((await stored()).map(row => row[2]).sort()).toEqual(["changed", "new"]);
});
