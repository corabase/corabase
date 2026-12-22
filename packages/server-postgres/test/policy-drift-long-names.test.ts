/**
 * The drift check on a table whose policy names Postgres cuts at 63 bytes.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { ensureTablePolicies } from "../src/schema/ensure-policies";
import { checkPolicyDrift } from "../src/security/policy-drift";
import { policyStand } from "./helpers/policy-stand";

let close: (() => Promise<void>) | undefined;
afterEach(async () => { await close?.(); close = undefined; });

describe("the policies of a table with a long name", () => {
    it.each([20, 45, 53])("match what a boot without the admin role wrote, at %i characters", async (length) => {
        const tables = [defineTable("t".repeat(length), {
            columns: { id: col.integer().primaryKey() },
            rls: [{ operation: "select", access: "public" }]
        })];
        const { db } = await policyStand(tables);
        close = () => db.close();
        const compiled = compileSchema(tables);
        const client = { query: async <R>(text: string, values?: unknown[]) => values
            ? db.query<R>(text, values)
            : { rows: ((await db.exec(text)).at(-1)?.rows ?? []) as R[] } };
        await ensureTablePolicies(client, compiled, undefined, { adminRoleAvailable: false });

        const drift = await checkPolicyDrift(client, compiled, { adminRoleAvailable: false });
        expect(drift).toEqual({ missing: [], orphaned: [], diverged: [], insecure: [], rlsDisabled: [] });
    }, 60_000);
});
