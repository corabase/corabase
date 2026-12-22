/**
 * A policy changed in the database under its own name: `ALTER POLICY`, or
 * dropped and created again. Its rule and the database disagree, so whoever
 * looks says so: `cora doctor`, a boot that changes nothing, and a boot that
 * puts it back.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef, type SecurityRule } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { logger } from "@corabase/server";

import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";
import { describeRepaired, ensureTablePolicies } from "../src/schema/ensure-policies";
import { comparePolicyDefinitions, planPolicyPush } from "../src/schema/push-policy-plan";
import { addDefinitionDrift } from "../src/schema/doctor-policy-checks";
import { checkPolicyDrift, formatPolicyDrift, type Queryable } from "../src/security/policy-drift";
import { policyStand } from "./helpers/policy-stand";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const OWN: SecurityRule = { name: "own_rows", operation: "select", ownerField: "ownerId" };
const table = (rule: SecurityRule = OWN): AnyTableDef[] => [defineTable("docs", {
    columns: { id: col.integer().primaryKey(), ownerId: col.text("owner_id") },
    rls: [rule]
})];
const ALTERED = "ALTER POLICY own_rows ON docs USING (owner_id = 'u9')";
const REMADE = "DROP POLICY own_rows ON docs; CREATE POLICY own_rows ON docs FOR SELECT USING (owner_id = 'u9')";
/** The same policy as Postgres stores it, written otherwise. */
const RESPELLED = (using: string): string => `DROP POLICY own_rows ON docs; CREATE POLICY own_rows ON docs FOR SELECT USING ((  ${using}  ))`;

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

async function served(): Promise<PGlite> {
    db = (await policyStand(table())).db;
    return db;
}
/** Every statement the check ran, and those it had to be refused. */
function client(on: PGlite, refuse?: RegExp): Queryable & { ran: string[] } {
    const ran: string[] = [];
    return {
        ran,
        async query<R>(text: string, values?: unknown[]): Promise<{ rows: R[] }> {
            ran.push(text);
            if (refuse?.test(text)) throw new Error("canceling statement due to lock timeout");
            if (values) return on.query<R>(text, values);
            const results = await on.exec(text);
            return { rows: (results[results.length - 1]?.rows ?? []) as R[] };
        }
    };
}
const stored = async (on: PGlite): Promise<string> =>
    (await on.query<{ qual: string }>("SELECT qual FROM pg_policies WHERE policyname = 'own_rows'")).rows[0].qual;

/** What `cora doctor` makes of the database, as text. */
async function doctor(on: PGlite, defs = table(), refuse?: RegExp) {
    const compiled = compileSchema(defs);
    const reached = client(on, refuse);
    const drift = await checkPolicyDrift(reached, compiled, { adminRoleAvailable: true });
    const uncomparable = await addDefinitionDrift(reached, compiled, drift, { adminRoleAvailable: true });
    return { text: formatPolicyDrift(drift), diverged: drift.diverged.length, uncomparable: uncomparable.map(p => p.name) };
}

describe("`cora doctor`", () => {
    it("says nothing of a database as a boot left it, and takes no lock to say so", async () => {
        const on = await served();
        const reached = client(on);
        expect(await comparePolicyDefinitions(reached, compileSchema(table()), { adminRoleAvailable: true })).toEqual([]);
        expect(reached.ran.filter(text => /CREATE POLICY/.test(text))).toEqual([]);
    }, 60_000);

    it("names a policy altered by hand, with both expressions", async () => {
        const on = await served();
        await on.exec(ALTERED);
        const { text, diverged } = await doctor(on);
        expect(diverged).toBe(1);
        expect(text).toMatch(/public\.docs → "own_rows"/);
        expect(text).toMatch(/altered by hand since Corabase wrote it/);
        expect(text).toMatch(/owner_id = 'u9'/);
        expect(text).toMatch(/cora\.uid\(\)/);
    }, 60_000);

    it("names a policy dropped and created again with another expression", async () => {
        const on = await served();
        await on.exec(REMADE);
        const { text, diverged } = await doctor(on);
        expect(diverged).toBe(1);
        expect(text).toMatch(/no stamp of Corabase's/);
    }, 60_000);

    it("does not name one written otherwise that Postgres stores the same", async () => {
        const on = await served();
        await on.exec(RESPELLED(await stored(on)));
        expect(await doctor(on)).toEqual({ text: "", diverged: 0, uncomparable: [] });
        expect((await planPolicyPush(client(on), compileSchema(table()), { adminRoleAvailable: true })).replace).toEqual([]);
    }, 60_000);

    it("says of an edited rule that it may be either", async () => {
        const on = await served();
        const { text } = await doctor(on, table({ ...OWN, ownerField: undefined, using: "{id} = 1" } as SecurityRule));
        expect(text).toMatch(/its rule, or the policy itself, has changed since Corabase wrote it/);
        expect(text).not.toMatch(/by hand/);
    }, 60_000);

    it("says it cannot compare one it could not try, instead of calling it different or nothing", async () => {
        const on = await served();
        await on.exec(ALTERED);
        expect(await doctor(on, table(), /CREATE POLICY/)).toEqual({ text: "", diverged: 0, uncomparable: ["own_rows"] });
    }, 60_000);

    it("leaves the policy as it found it", async () => {
        const on = await served();
        await on.exec(ALTERED);
        await doctor(on);
        expect(await stored(on)).toBe("(owner_id = 'u9'::text)");
    }, 60_000);
});

describe("a boot that puts a policy back", () => {
    const boot = (on: PGlite, defs = table()) => ensureTablePolicies(client(on), compileSchema(defs), undefined, { attempts: 1, lockTimeoutMs: 500, backoffMs: () => 1 });

    it.each([["altered", ALTERED, /altered by hand since Corabase wrote it/], ["remade", REMADE, /no stamp of Corabase's/]])("says so of one %s by hand, and what it was", async (_how, sql, why) => {
        const on = await served();
        await on.exec(sql);
        const { repaired } = await boot(on);
        expect(repaired).toHaveLength(1);
        const line = describeRepaired(repaired[0]);
        expect(line).toContain("\"own_rows\" on \"public.docs\"");
        expect(line).toMatch(why);
        expect(line).toContain("FOR SELECT TO public USING (owner_id = 'u9'::text)");
        expect(await stored(on)).toContain("cora.uid()");
        expect((await boot(on)).repaired).toEqual([]);
    }, 60_000);

    it("does not say so of an edited rule, a respelled policy, or the first boot", async () => {
        const stand = await policyStand(table());
        const on = db = stand.db;
        expect(stand.result.repaired).toEqual([]);
        await on.exec(RESPELLED(await stored(on)));
        expect((await boot(on)).repaired).toEqual([]);
        const edited = await boot(on, table({ name: "own_rows", operation: "select", using: "{id} = 1" }));
        expect(edited.repaired.map(found => found.why)).toEqual(["changed"]);
        expect(describeRepaired(edited.repaired[0])).not.toMatch(/by hand since/);
    }, 60_000);
});

describe("a boot that changes nothing in the database", () => {
    let warned: string[];
    beforeEach(() => {
        warned = [];
        jest.spyOn(logger, "warn").mockImplementation((message: unknown) => { warned.push(String(message)); });
    });
    afterEach(() => { jest.restoreAllMocks(); });

    /** The boot's warnings about policies that may not be their rules'. */
    async function start(on: PGlite): Promise<string[]> {
        const bootstrapper = createPostgresBootstrapper({ connection: pgliteNodePg(on) });
        const opened = await bootstrapper.initializeDriver({ tables: compileSchema(table()), introspectCollections: false, provision: false, realtime: false });
        await bootstrapper.finalizeSecurityPosture?.(opened);
        return warned.filter(line => /own_rows/.test(line));
    }

    it("names a policy altered by hand", async () => {
        const on = await served();
        await on.exec(ALTERED);
        const lines = await start(on);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/"own_rows" on "public\.docs".*altered by hand.*cora doctor --policies/s);
    }, 60_000);

    it("says it cannot tell of one without a stamp", async () => {
        const on = await served();
        await on.exec(REMADE);
        const lines = await start(on);
        expect(lines).toHaveLength(1);
        expect(lines[0]).toMatch(/cannot compare.*no stamp/s);
    }, 60_000);

    it("does not name policies written where the admin role was not set up", async () => {
        const on = await served();
        await ensureTablePolicies(client(on), compileSchema(table()), undefined, { adminRoleAvailable: false });
        expect((await start(on)).concat(warned.filter(line => /docs_default_admin/.test(line)))).toEqual([]);
    }, 60_000);

    it("says nothing when every policy is as Corabase wrote it", async () => {
        expect(await start(await served())).toEqual([]);
    }, 60_000);
});
