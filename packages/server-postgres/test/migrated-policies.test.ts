/**
 * `cora db migrate` leaves each table with the policies its `rls` makes.
 *
 * A migration creates the policies of its day and drops only those names. The
 * policy a rule had before it was edited kept granting beside the new one, and a
 * change to `rls` alone wrote no migration, so it never arrived.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { generatePostgresPoliciesDdl } from "../src/schema/generate-postgres-ddl-logic";
import { applyMigratedPolicies } from "../src/schema/migrate-policy-stamps";
import type { Queryable } from "../src/security/policy-drift";
import { policyDatabase, runAs } from "./helpers/policy-stand";

const schema = (rule: SecurityRule): AnyTableDef[] => ["docs", "notes"].map(slug => defineTable(slug, {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
    rls: slug === "docs" ? [rule] : [{ operation: "select", access: "public" }]
}));
const EVERYONE: SecurityRule = { operation: "select", access: "authenticated" };
const OWN: SecurityRule = { operation: "select", ownerField: "ownerId" };

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

const client = (on: PGlite): Queryable => ({
    async query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
        if (values) return on.query<R>(text, values);
        const results = await on.exec(text);
        return { rows: (results[results.length - 1]?.rows ?? []) as R[] };
    }
});
/** A migration's policies: `policies.sql`, appended to it by `db generate`. */
const migration = (rule: SecurityRule): string => generatePostgresPoliciesDdl(compileSchema(schema(rule)));

async function migrated(rule: SecurityRule): Promise<PGlite> {
    ({ db } = await policyDatabase(schema(rule)));
    await db.exec("INSERT INTO docs VALUES (1, 'u1'), (2, 'u2')");
    await db.exec(migration(rule));
    await applyMigratedPolicies(client(db), compileSchema(schema(rule)));
    return db;
}
const reads = async (on: PGlite): Promise<unknown[]> =>
    (await runAs(on, { uid: "u1", roles: ["user"] }, "SELECT id FROM docs ORDER BY id")).map(row => row.id);

describe("a rule tightened since the last migration", () => {
    it("is in force after the migration that carries it, and the old one is not", async () => {
        const on = await migrated(EVERYONE);
        await on.exec(migration(OWN));
        expect(await reads(on)).toEqual([1, 2]);

        const outcome = await applyMigratedPolicies(client(on), compileSchema(schema(OWN)));
        expect(await reads(on)).toEqual([1]);
        expect(outcome).toMatchObject({ orphansDropped: 1, failures: [], unsecured: [], unchanged: 1 });
    }, 60_000);

    it("is in force without a migration, when only `rls` changed", async () => {
        const on = await migrated(EVERYONE);
        const path = (await on.query("SHOW search_path")).rows;
        await applyMigratedPolicies(client(on), compileSchema(schema(OWN)), { searchPath: "public" });
        expect(await reads(on)).toEqual([1]);
        expect((await on.query("SHOW search_path")).rows).toEqual(path);
    }, 60_000);
});

it("rewrites no policy a migration left as its rule makes it, and neither does the boot after", async () => {
    const on = await migrated(OWN);
    const oids = async () => (await on.query("SELECT oid FROM pg_policy ORDER BY oid")).rows;
    const before = await oids();
    expect(await applyMigratedPolicies(client(on), compileSchema(schema(OWN)))).toMatchObject({ unchanged: 2, policiesApplied: 0 });
    expect(await ensureTablePolicies(client(on), compileSchema(schema(OWN)))).toMatchObject({ unchanged: 2, policiesApplied: 0 });
    expect(await oids()).toEqual(before);
}, 60_000);
