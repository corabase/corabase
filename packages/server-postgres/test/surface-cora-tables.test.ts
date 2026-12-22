/**
 * The tables Corabase creates in the `cora` schema, held against
 * `contracts/surfaces/cora-tables.txt`: every column, its type and whether it
 * may be null, read from the catalog.
 *
 * The tables are internal, and are held for the server rather than for an
 * application. Two versions of the server share one database for the length of
 * a rolling deploy, and again after a rollback: a column the new one renames is
 * a column the old one still reads.
 *
 *     pnpm write:surfaces:recorded     # record a change on purpose
 */
import { describe, expect, it, jest } from "@jest/globals";
import { CORABASE_INTERNAL_TABLES } from "@corabase/common";
import { createSavedAppStore } from "../../server/src/apps/saved-apps";
import { createSqlSnippetStore } from "../../server/src/api/sql-snippet-store";
import type { SqlExec } from "../../server/src/boot/ddl-bootstrap";
import { provisionFirstUseTables } from "../../server/src/boot/provision";
import { createStagedChangeStore } from "../../plugin-review/src/server/store";
import { DatabasePoolManager } from "../src/databasePoolManager";
import { ATLAS_REVISIONS_TABLE_SQL } from "../src/schema/atlas-revisions";
import { SQL_FILES_LEDGER_SQL } from "../src/schema/sql-files";
import { BranchService } from "../src/services/BranchService";
import { ChannelPresenceStore } from "../src/services/channel-presence";
import { holdSurface } from "./helpers/record-surface";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { surfaceStand, type SurfaceStand } from "./helpers/surface-stand";

// The review plugin names this entry point, which jest is not told where to find in source.
jest.mock("@corabase/server/functions", () => jest.requireActual("../../server/src/functions"));

/** The stores that make their table the first time somebody uses them, used. */
async function useEveryStore({ db, driver }: SurfaceStand): Promise<void> {
    const exec: SqlExec = async (text, options) => (await db.query<Record<string, unknown>>(text, options?.params)).rows;
    const nobody = { uid: "nobody", roles: [] };
    await provisionFirstUseTables(driver);
    await createSqlSnippetStore(exec).list(nobody);
    await createSavedAppStore(exec).list(nobody);
    await createStagedChangeStore((text, params) => exec(text, { params })).ensureTable();
    const connection = pgliteNodePg(db);
    await new ChannelPresenceStore(connection, "surface").ensureTables();
    await new BranchService(connection, new DatabasePoolManager("postgresql://surface@127.0.0.1:1/surface")).ensureBranchMetadataTable();
    for (const statement of SQL_FILES_LEDGER_SQL) await db.exec(statement);
    await db.exec(ATLAS_REVISIONS_TABLE_SQL);
}

describe("the cora tables", () => {
    it("are what contracts/surfaces/cora-tables.txt records", async () => {
        const stand = await surfaceStand({ ownUsers: false });
        try {
            await useEveryStore(stand);
            const { rows } = await stand.db.query<{ table: string; column: string; type: string; required: boolean }>(`
                SELECT c.relname AS "table", a.attname AS "column", format_type(a.atttypid, a.atttypmod) AS type, a.attnotnull AS required
                  FROM pg_attribute a
                  JOIN pg_class c ON c.oid = a.attrelid
                 WHERE c.relnamespace = 'cora'::regnamespace AND c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
                 ORDER BY 1, 2`);

            // Every table Corabase says is its own was there to be read: a new
            // store has to be used above, or it would be recorded nowhere.
            const read = new Set(rows.map(row => row.table));
            expect([...CORABASE_INTERNAL_TABLES, "users"].filter(table => !read.has(table))).toEqual([]);

            holdSurface("cora-tables", rows.map(({ table, column, type, required }) => ({
                section: table,
                subject: `${table}.${column} ${type} ${required ? "not null" : "null"}`
            })));
        } finally {
            await stand.close();
        }
    }, 120_000);
});
