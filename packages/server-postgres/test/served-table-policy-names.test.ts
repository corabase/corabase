/**
 * What the served-table check makes of the policies a boot, a push or an edited
 * rule leaves: the ones past Postgres's 63 bytes, the admin companions only a
 * provisioning boot writes, and the ones no rule makes any more.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { describeSuperseded, findServedTableProtection } from "../src/security/served-table-protection";
import { policyStand } from "./helpers/policy-stand";

const table = (slug: string, rls: [SecurityRule, ...SecurityRule[]]): AnyTableDef => defineTable(slug, {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
    rls
});
const EVERYONE: SecurityRule = { operation: "select", access: "public" };
const OWN: SecurityRule = { operation: "select", ownerField: "ownerId" };

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

/** The check's answer for `now`, on a database a boot of `before` provisioned. */
async function check(before: AnyTableDef[], now: AnyTableDef[], options = {}, sql?: string) {
    const stand = await policyStand(before);
    db = stand.db;
    expect(stand.result.failures).toEqual([]);
    if (sql) await db.exec(sql);
    return findServedTableProtection(async text => (await stand.db.query<Record<string, unknown>>(text)).rows, compileSchema(now), options);
}

describe("a table a boot has just provisioned", () => {
    it.each([20, 45, 50, 53])("is served as declared, with a name of %d characters", async length => {
        const tables = [table("t".repeat(length), [EVERYONE, { operations: ["select", "update"], mode: "restrictive", ownerField: "ownerId" }])];
        expect(await check(tables, tables)).toEqual({ unprotected: [], kept: [], narrowed: [], servedUnprotected: [], superseded: [], ungranted: [], unconfirmed: [] });
    }, 60_000);

    // They spare an administrator's reads a check and grant nobody a row, and
    // neither push nor migrate is asked to write them.
    it("is not called narrower for the admin companions it does not have", async () => {
        const tables = [table("docs", [EVERYONE])];
        expect((await check(tables, tables, { adminRequestRoleAvailable: true })).narrowed).toEqual([]);
    }, 60_000);
});

describe("a policy of a rule edited since, on a server that provisions nothing", () => {
    it("is named, with what drops it", async () => {
        const { superseded, unprotected } = await check([table("docs", [EVERYONE, { ...EVERYONE, name: "readers" }])], [table("docs", [OWN])], {},
            `CREATE POLICY by_hand ON docs FOR SELECT USING (false);
             CREATE POLICY "docs_default_admin_read_ar_00000000" ON docs FOR SELECT TO cora_admin USING (true);`);
        expect(unprotected.map(found => found.problem)).toEqual([]);
        expect(superseded).toEqual([{
            qualified: "public.docs",
            policies: ["docs_default_admin_read_ar_00000000", expect.stringMatching(/^docs_select_[0-9a-f]{7}$/), "readers"]
        }]);
        expect(describeSuperseded(superseded[0])).toMatch(/"readers".*still in force.*cora db push/s);
    }, 60_000);
});
