/**
 * What a server that applies no policies grants: a boot with
 * `CORABASE_MIGRATE_ON_BOOT=none`, or a driver opened on its own.
 *
 * It answers no request for a declared table the database does not protect.
 * Granted on that table all the same, the request role reaches every row of it
 * through SQL run as the caller, and through any other server on the database.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

import { createPostgresBootstrapper, openPostgresDriver } from "../src/PostgresBootstrapper";
import { generatePostgresPoliciesDdl } from "../src/schema/generate-postgres-ddl-logic";
import { RLS_BOOTSTRAP_STATEMENTS } from "../src/schema/rls-bootstrap-sql";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const columns = { id: col.integer().primaryKey() };
const PROTECTED = compileSchema([
    defineTable("ready", { columns, rls: [{ operation: "select", access: "public" }] }),
    defineTable("gated", { columns, rls: [{ operation: "select", access: "public" }, { operation: "select", mode: "restrictive", using: "{id} < 0" }] })
]);
const tables = [
    ...PROTECTED,
    ...compileSchema([
        defineTable("bare", { columns, rls: [{ operation: "select", access: "public" }] }),
        defineTable("own", { columns, rls: "unmanaged" })
    ])
];

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

/** `ready` as a push left it, `gated` without its gate, `bare` with row-level security off. */
async function database(): Promise<PGlite> {
    db = new PGlite();
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    for (const table of ["ready", "gated", "bare", "own"]) await db.exec(`CREATE TABLE public.${table} (id int PRIMARY KEY)`);
    await db.exec(generatePostgresPoliciesDdl(PROTECTED));
    const { rows } = await db.query<{ name: string }>("SELECT policyname AS name FROM pg_policies WHERE tablename = 'gated' AND permissive = 'RESTRICTIVE' AND cmd = 'SELECT'");
    expect(rows).toHaveLength(1);
    await db.exec(`DROP POLICY "${rows[0].name}" ON public.gated`);
    return db;
}

async function reached(on: PGlite): Promise<Record<string, boolean>> {
    const { rows } = await on.query<{ name: string; held: boolean }>(
        `SELECT relname AS name, has_table_privilege('cora_user', oid, 'SELECT') AS held
           FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname`);
    return Object.fromEntries(rows.map(({ name, held }) => [name, held]));
}

const ONLY_PROTECTED = { bare: false, gated: false, own: true, ready: true };

describe("the request role's grants where no policies are applied", () => {
    it("leave out the tables a boot finds unprotected", async () => {
        const on = await database();
        const bootstrapper = createPostgresBootstrapper({ connection: pgliteNodePg(on) });
        const opened = await bootstrapper.initializeDriver({ tables, introspectCollections: false, provision: true, realtime: false });
        await bootstrapper.finalizeSecurityPosture?.(opened);
        expect(await reached(on)).toEqual(ONLY_PROTECTED);
    }, 60_000);

    it("leave out the tables a driver opened on its own finds unprotected", async () => {
        const on = await database();
        await openPostgresDriver({ connection: pgliteNodePg(on) }, { tables, introspectCollections: false, provision: true, realtime: false });
        expect(await reached(on)).toEqual(ONLY_PROTECTED);
    }, 60_000);
});
