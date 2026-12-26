/**
 * An import with history reads no history, and pruning reads what it deletes.
 *
 * Every entry is stamped after its row's latest one, looked up in the history
 * table. Postgres 18 keeps the plan of a function's statement while the
 * connection lives, and one made over the empty table of a new project read
 * all of it for each entry: 95 million rows for the first 20,000 creates.
 * Counted here as the rows the entries read, not in milliseconds.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

import { HistoryService, PRUNE_BATCH_SIZE } from "../src/history/HistoryService";
import { ensureHistoryIndexes, ensureHistoryTableExists } from "../src/history/ensure-history-table";
import { runInWriteScope, WriteTransactionScope } from "../src/services/write-transaction-scope";

const ENTRIES = 300;

let pglite: PGlite;
let db: NodePgDatabase;

beforeAll(async () => {
    pglite = new PGlite();
    await pglite.waitReady;
    db = pgliteNodePg(pglite);
});

afterAll(async () => {
    await pglite.close();
});

describe("a bulk create on a table with history", () => {
    it("does not read the entries of the other rows", async () => {
        const state = await ensureHistoryTableExists(db);
        // What autovacuum leaves of a table nothing was written to yet.
        await pglite.exec("ANALYZE cora.entity_history");
        const history = new HistoryService(db, undefined, { ...state, pruneOnRecord: false });

        const scope = new WriteTransactionScope();
        const read = await runInWriteScope(scope, () => db.transaction(async tx => {
            scope.bind(tx, async () => []);
            for (let id = 1; id <= ENTRIES; id++) {
                await history.recordHistory({ tableName: "notes", id: String(id), action: "create", values: { id, body: "b" } });
            }
            await scope.settle();
            const { rows } = await tx.execute<{ inserted: string; read: string }>(
                "SELECT n_tup_ins AS inserted, seq_tup_read AS read FROM pg_stat_xact_all_tables WHERE relid = 'cora.entity_history'::regclass");
            expect(Number(rows[0].inserted)).toBe(ENTRIES);
            return Number(rows[0].read);
        }));

        expect(read).toBe(0);
    });
});

describe("the retention sweep", () => {
    it("reads the expired entries once, not the table for each batch", async () => {
        await ensureHistoryTableExists(db);
        const batches = 3;
        const kept = 20_000;
        await pglite.exec(`
            TRUNCATE cora.entity_history;
            INSERT INTO cora.entity_history (id, table_name, entity_id, action, updated_at)
            SELECT 'e' || g, 'notes', g::text, 'update', now() - CASE WHEN g <= ${kept} THEN interval '1 day' ELSE interval '400 days' END
            FROM generate_series(1, ${kept + batches * PRUNE_BATCH_SIZE}) g;
            ANALYZE cora.entity_history;
        `);
        for (const index of await ensureHistoryIndexes(db)) await pglite.exec(index.sql);
        const scans = async () => Number((await pglite.query<{ n: string }>(
            "SELECT seq_scan AS n FROM pg_stat_xact_all_tables WHERE relid = 'cora.entity_history'::regclass")).rows[0].n);
        const history = new HistoryService(db, { ttlDays: 90 });
        await pglite.exec("BEGIN");
        const before = await scans();
        expect(await history.pruneExpired()).toBe(batches * PRUNE_BATCH_SIZE);
        expect(await scans() - before).toBe(0);
        await pglite.exec("COMMIT");
        expect((await pglite.query("SELECT count(*)::int AS n FROM cora.entity_history")).rows).toEqual([{ n: kept }]);
    });
});
