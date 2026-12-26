/**
 * An import with history reads no history.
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

import { HistoryService } from "../src/history/HistoryService";
import { ensureHistoryTableExists } from "../src/history/ensure-history-table";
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
