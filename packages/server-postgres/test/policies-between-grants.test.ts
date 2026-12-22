/**
 * What `cora db push` and `cora db migrate` grant, and when: a table a boot
 * took the request role off, because it could not protect it, is given back
 * only once its policies are in.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable } from "@corabase/types";

import { policiesBetweenGrants } from "../src/cli-push";
import { CORABASE_USER_ROLE, ensureAppRoleGrants, revokeUserRoleSql, type UnprotectedTable } from "../src/security/rls-enforcement";
import { policyStand } from "./helpers/policy-stand";

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

const tables = [
    defineTable("docs", { columns: { id: col.integer().primaryKey() }, rls: [{ operation: "select", access: "public" }] }),
    defineTable("open", { columns: { id: col.integer().primaryKey() }, rls: "unmanaged" })
];

/** Both tables taken off the request role, then the command's steps, `applied` saying how the policies went. */
async function command(applied: () => Promise<boolean>) {
    const stand = await policyStand(tables);
    const on = db = stand.db;
    for (const table of ["docs", "open"]) await on.exec(revokeUserRoleSql("public", table));
    const reaches = async (table: string) => (await on.query<{ held: boolean }>(
        `SELECT has_table_privilege('${CORABASE_USER_ROLE}', 'public.${table}', 'SELECT') AS held`)).rows[0]?.held;
    const grant = (unprotectedTables?: UnprotectedTable[]) => ensureAppRoleGrants(
        async (text) => (await on.query<Record<string, unknown>>(text)).rows,
        ["public"],
        { declaredTables: [{ schema: "public", table: "docs" }, { schema: "public", table: "open" }], unprotectedTables }
    );
    let during: unknown;
    const run = policiesBetweenGrants(stand.compiled, {
        provision: grant,
        applyPolicies: async () => {
            during = { docs: await reaches("docs"), open: await reaches("open") };
            return applied();
        },
        grantRest: () => grant()
    });
    return { run, during: () => during, reaches };
}

describe("a table the request role was taken off", () => {
    it("is granted after its policies are in, not before", async () => {
        const { run, during, reaches } = await command(async () => true);
        await run;
        expect(during()).toEqual({ docs: false, open: true });
        expect(await reaches("docs")).toBe(true);
    }, 60_000);

    it("stays closed when its policies fail", async () => {
        const { run, reaches } = await command(async () => { throw new Error("function nope(text) does not exist"); });
        await expect(run).rejects.toThrow("nope");
        expect(await reaches("docs")).toBe(false);
    }, 60_000);

    it("stays closed while migrations are pending", async () => {
        const { run, reaches } = await command(async () => false);
        await run;
        expect(await reaches("docs")).toBe(false);
    }, 60_000);
});
