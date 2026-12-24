/**
 * What a write leaves of its rows' history, and what that costs.
 *
 * Every entry queued its own prune, so a bulk of 1,000 rows was followed by
 * 1,000 DELETEs, and one row written three times in a batch by three of the
 * same. One statement for each table of the write leaves the same entries.
 *
 * The real routes, driver and history table, over PGlite.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PgDialect } from "drizzle-orm/pg-core";
import { is, SQL } from "drizzle-orm";
import { col, defineTable, type SecurityRule } from "@corabase/types";

import { ensureHistoryTableExists } from "../src/history/ensure-history-table";
import { HistoryService } from "../src/history/HistoryService";
import { pgliteStand, PLAIN, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const all: [SecurityRule] = [{ operation: "all", access: "authenticated" }];
const columns = { id: col.integer().primaryKey(), body: col.text() };
const notes = defineTable("notes", { columns, history: true, rls: all });
const tasks = defineTable("tasks", { columns, history: true, rls: all });

const KEPT = 3;

let stand: PgliteStand;
let statements: string[];

beforeAll(async () => {
    stand = await pgliteStand([notes, tasks], "");
    const orm = pgliteNodePg(stand.db);
    stand.driver.historyService = new HistoryService(orm, { maxEntries: KEPT, ttlDays: 2 }, await ensureHistoryTableExists(orm));
    const dialect = new PgDialect();
    const execute = orm.execute.bind(orm);
    jest.spyOn(orm, "execute").mockImplementation(query => {
        statements.push(is(query, SQL) ? dialect.sqlToQuery(query).sql.trim() : String(query));
        return execute(query);
    });
});
afterAll(() => stand.close());

/** Entries of row `id`: `count` of them an hour apart from now back, and one more at the time of each `tied`. */
const seed = (table: string, id: number, count: number, tied = 0) => stand.db.exec(`
    INSERT INTO cora.entity_history (table_name, entity_id, action, updated_at)
        SELECT '${table}', '${id}', 'update', NOW() - g * INTERVAL '1 hour' FROM generate_series(1, ${count}) g;
    INSERT INTO cora.entity_history (table_name, entity_id, action, updated_at)
        SELECT '${table}', '${id}', 'update', NOW() - INTERVAL '30 hours' FROM generate_series(1, ${tied}) g;`);

const entries = () => stand.rows(`
    SELECT id::text AS id, table_name, entity_id, updated_at < NOW() - INTERVAL '2 days' AS expired
    FROM cora.entity_history ORDER BY table_name, entity_id, updated_at DESC, id DESC`);

beforeEach(async () => {
    await stand.db.exec(`
        TRUNCATE notes, tasks, cora.entity_history;
        INSERT INTO notes SELECT g, 'old' FROM generate_series(1, 6) g;
        INSERT INTO tasks SELECT g, 'old' FROM generate_series(1, 6) g;`);
    await seed("notes", 1, 60); // past the cap and past the age
    await seed("notes", 2, 1); // under both
    await seed("notes", 3, 2, 5); // the cap falls among entries of one time
    await seed("notes", 4, 60); // not written: nothing of it goes
    await seed("tasks", 1, 60); // the same key in another table
    statements = [];
});

/**
 * Run a write and wait for its prunes. Of each row in `written` the newest
 * `KEPT` live entries must be left, the write's own first; of the others, all.
 */
async function pruned(written: string[], write: () => Promise<{ status: number }>) {
    const rowOf = (entry: Row) => `${entry.table_name}/${entry.entity_id}`;
    const before = await entries();
    statements = [];
    expect((await write()).status).toBe(200);
    await settled();
    const left = await entries();

    const known = new Set(before.map(entry => entry.id));
    const recorded = left.filter(entry => !known.has(entry.id));
    const kept = [...new Set(before.map(rowOf))].flatMap(row => {
        const newestFirst = [...recorded, ...before].filter(entry => rowOf(entry) === row);
        return written.includes(row) ? newestFirst.filter(entry => !entry.expired).slice(0, KEPT) : newestFirst;
    });
    expect(left.map(entry => entry.id).sort()).toEqual(kept.map(entry => entry.id).sort());

    const counts: Record<string, number> = {};
    for (const entry of left) counts[rowOf(entry)] = (counts[rowOf(entry)] ?? 0) + 1;
    return { counts, prunes: statements.filter(statement => /^delete from cora\.entity_history/i.test(statement)).length };
}

/** The prunes are not awaited by the write. They queue on the one connection, ahead of this. */
async function settled() {
    await new Promise(resolve => setTimeout(resolve, 0));
    await stand.driver.executeSql("SELECT 1");
}

describe("the history a write prunes", () => {
    it("is one statement for the rows of a bulk update", async () => {
        const { counts, prunes } = await pruned(["notes/1", "notes/2", "notes/3"], () =>
            stand.rest(PLAIN, "notes/bulk", "PATCH", { updates: [1, 2, 3].map(id => ({ id, data: { body: "new" } })) }));
        expect(counts).toEqual({ "notes/1": 3, "notes/2": 2, "notes/3": 3, "notes/4": 60, "tasks/1": 60 });
        expect(prunes).toBe(1);
    });

    it("is one statement for each table of a batch, whichever row it writes again", async () => {
        const update = (table: string, id: number, body: string) => ({ op: "update", table, id, values: { body } });
        const { counts, prunes } = await pruned(["notes/1", "notes/3", "tasks/1"], () =>
            stand.rest(PLAIN, "_batch", "POST", { operations: [
                update("notes", 1, "a"), update("notes", 1, "b"), update("tasks", 1, "a"), update("notes", 3, "a"), update("notes", 1, "c")
            ] }));
        expect(counts).toEqual({ "notes/1": 3, "notes/2": 1, "notes/3": 3, "notes/4": 60, "tasks/1": 3 });
        expect(prunes).toBe(2);
    });

    it("is one statement for one row", async () => {
        const { counts, prunes } = await pruned(["notes/1"], () => stand.rest(PLAIN, "notes/1", "PATCH", { body: "new" }));
        expect(counts["notes/1"]).toBe(3);
        expect(prunes).toBe(1);
    });
});
