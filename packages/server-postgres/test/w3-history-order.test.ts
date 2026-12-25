/**
 * A row's history lists its entries newest first, also when one transaction
 * recorded several of them — in the order they were written, every time.
 *
 * An entry written on the write's transaction took the column default,
 * `NOW()` — the transaction's start. A `_batch` that creates a row and then
 * updates it recorded both entries with one `updated_at`, and the history list
 * (`ORDER BY updated_at DESC`) put them in whatever order the scan met them:
 * oldest first, so the "latest" entry was the create. Stamping
 * `clock_timestamp()` left the same tie on a coarse clock (PGlite's is
 * milliseconds): the list broke it by the random entry id. Every entry is now
 * stamped after the row's latest one (`historyStampSql`).
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

import { HistoryService } from "../src/history/HistoryService";
import { ensureHistoryTableExists } from "../src/history/ensure-history-table";
import { runInWriteScope, WriteTransactionScope } from "../src/services/write-transaction-scope";

let pglite: PGlite;
let db: NodePgDatabase;

beforeEach(async () => {
    pglite = new PGlite();
    await pglite.waitReady;
    // The services run on node-postgres: a node-postgres drizzle database over this PGlite.
    db = pgliteNodePg(pglite);
});

afterEach(async () => {
    await pglite.close();
});

describe("history order within one transaction", () => {
    it("lists a create and the update after it, in the same write, newest first", async () => {
        const state = await ensureHistoryTableExists(db);
        expect(state.inTransaction).toBe(true);
        const history = new HistoryService(db, undefined, { ...state, pruneOnRecord: false });

        const scope = new WriteTransactionScope();
        await runInWriteScope(scope, () => db.transaction(async tx => {
            scope.bind(tx, async () => []);
            await history.recordHistory({ tableName: "docs", id: "1", action: "create", values: { id: 1, title: "a" } });
            await history.recordHistory({ tableName: "docs", id: "1", action: "update", values: { id: 1, title: "b" }, previousValues: { id: 1, title: "a" } });
            await history.recordHistory({ tableName: "docs", id: "1", action: "update", values: { id: 1, title: "c" }, previousValues: { id: 1, title: "b" } });
            await scope.settle();
        }));

        const { data } = await history.fetchHistory("docs", "1");
        expect(data.map(entry => (entry.values as { title: string }).title)).toEqual(["c", "b", "a"]);
    });

    it("says when in RFC 3339, to the microsecond that keeps a row's entries apart", async () => {
        const state = await ensureHistoryTableExists(db);
        const history = new HistoryService(db, undefined, { ...state, pruneOnRecord: false });
        // Postgres's own text, `2026-03-29 02:30:00.1234+02`, is an Invalid Date in Safari.
        await db.execute(sql`SET TIME ZONE 'Europe/Madrid'`);
        await db.execute(sql`INSERT INTO cora.entity_history (id, table_name, entity_id, action, updated_at) VALUES
            ('new', 'docs', '1', 'update', '2026-03-29T01:30:00.123457Z'), ('old', 'docs', '1', 'create', '2026-03-29T01:30:00.123456Z')`);

        const { data } = await history.fetchHistory("docs", "1");
        expect(data.map(entry => entry.updated_at)).toEqual(["2026-03-29T01:30:00.123457Z", "2026-03-29T01:30:00.123456Z"]);
        expect((await history.fetchHistoryEntry("old"))?.updated_at).toBe("2026-03-29T01:30:00.123456Z");
    });

    it("lists a revert and the revert of that revert in the order they were written", async () => {
        const state = await ensureHistoryTableExists(db);
        const history = new HistoryService(db, undefined, { ...state, pruneOnRecord: false });

        const scope = new WriteTransactionScope();
        await runInWriteScope(scope, () => db.transaction(async tx => {
            scope.bind(tx, async () => []);
            await history.recordHistory({ tableName: "docs", id: "1", action: "create", values: { id: 1, title: "a" } });
            await history.recordHistory({ tableName: "docs", id: "1", action: "update", values: { id: 1, title: "b" }, previousValues: { id: 1, title: "a" } });
            // Revert to "a", then revert that revert back to "b".
            await history.recordHistory({ tableName: "docs", id: "1", action: "update", values: { id: 1, title: "a" }, previousValues: { id: 1, title: "b" } });
            await history.recordHistory({ tableName: "docs", id: "1", action: "update", values: { id: 1, title: "b" }, previousValues: { id: 1, title: "a" } });
            await scope.settle();
        }));

        const { data } = await history.fetchHistory("docs", "1");
        expect(data.map(entry => [entry.action, (entry.values as { title: string }).title]))
            .toEqual([["update", "b"], ["update", "a"], ["update", "b"], ["create", "a"]]);
    });

    it("orders entries recorded outside a write's transaction too, and keeps rows apart", async () => {
        const state = await ensureHistoryTableExists(db);
        // The service's own path: each entry its own statement, no write scope.
        const history = new HistoryService(db, undefined, { ...state, inTransaction: false, pruneOnRecord: false });

        let previous: string | undefined;
        for (const title of ["a", "b", "c", "d", "e"]) {
            for (const id of [1, 2]) {
                await history.recordHistory({
                    tableName: "docs",
                    id: String(id),
                    action: previous ? "update" : "create",
                    values: { id, title },
                    previousValues: previous ? { id, title: previous } : undefined
                });
            }
            previous = title;
        }

        for (const id of ["1", "2"]) {
            const { data } = await history.fetchHistory("docs", id);
            expect(data.map(entry => (entry.values as { title: string }).title)).toEqual(["e", "d", "c", "b", "a"]);
        }
    });
});
