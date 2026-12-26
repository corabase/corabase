/**
 * Which caller helper a policy calls decides what it means, not which platform
 * the database was detected as.
 *
 * A Supabase project Corabase also serves holds both: `auth.uid()` is NULL for a
 * signed-out caller and `cora.uid()` is `'anonymous'`. Read by platform, the open
 * `USING (cora.uid() IS NOT NULL)` was `low` there and passed `--fail-on high`,
 * and its fix was an ALTER POLICY the next boot undoes. Every verdict here is
 * compared with what Postgres returns to a signed-out caller.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_ROLES, grant, policy, role, snapshot, table } from "../test/fixtures/snapshot";
import {
    as,
    CORABASE_ANON,
    CORABASE_SQL,
    openPglite,
    snapshotOf,
    SUPABASE_ANON,
    SUPABASE_SQL,
    type Caller,
    type Pglite
} from "../test/helpers/pglite";
import { runChecks } from "./index";
import { remediationFor } from "./remediation";
import type { DbSnapshot } from "./types";

describe("a Supabase database that Corabase also serves", () => {
    let db: Pglite;
    let snap: DbSnapshot;

    const tables: [name: string, policyName: string, using: string][] = [
        ["by_auth", "by_auth_read", "auth.uid() IS NOT NULL"],
        ["by_cora", "by_cora_read", "cora.uid() IS NOT NULL"],
        ["by_cora_blank", "by_cora_blank_read", "cora.uid() IS NOT NULL AND cora.uid() <> ''"],
        ["by_cora_guarded", "by_cora_guarded_read", "cora.uid() IS NOT NULL AND cora.uid() <> 'anonymous'"],
        ["by_cora_roles", "by_cora_roles_read", "cora.roles() IS NOT NULL AND cora.roles() <> ''"],
        ["by_setting", "by_setting_read", "current_setting('app.uid', true) IS NOT NULL"],
        ["compiled", "compiled_select_841c287", "true"]
    ];

    beforeAll(async () => {
        db = await openPglite();
        await db.exec(SUPABASE_SQL + CORABASE_SQL + "GRANT USAGE ON SCHEMA auth TO cora_user; GRANT USAGE ON SCHEMA cora TO anon;");
        for (const [name, policyName, using] of tables) {
            await db.exec(`
                CREATE TABLE ${name} (id int PRIMARY KEY, user_id uuid);
                INSERT INTO ${name} VALUES (1, gen_random_uuid());
                ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
                CREATE POLICY ${policyName} ON ${name} FOR SELECT USING (${using});
                GRANT SELECT ON ${name} TO anon, cora_user;`);
        }
        snap = await snapshotOf(db);
    });
    afterAll(() => db.close());

    const rowsFor = async (name: string, caller: Caller) => {
        const result = await as<{ id: number }>(db, caller, `SELECT id FROM ${name}`);
        return "rows" in result ? result.rows.length : result.error;
    };
    const findingOn = (name: string) => runChecks(snap).filter((f) => f.target.table === name && f.target.policy);

    it("is read as Supabase, with Corabase's schema beside it", () => {
        expect(snap).toMatchObject({ platform: "supabase", frameworkSchema: "cora", authHelpers: "supabase" });
    });

    it("keeps auth.uid() low: it is NULL for a signed-out caller of either", async () => {
        expect(await rowsFor("by_auth", SUPABASE_ANON)).toBe(0);
        expect(await rowsFor("by_auth", CORABASE_ANON)).toBe(0);
        expect(findingOn("by_auth").map((f) => [f.id, f.severity])).toEqual([["policy-anonymous-tautology", "low"]]);
    });

    it.each(["by_cora", "by_cora_blank", "by_cora_roles", "by_setting"])("grades %s critical: a signed-out caller reads it", async (name) => {
        expect(await rowsFor(name, CORABASE_ANON)).toBe(1);
        expect(findingOn(name).map((f) => [f.id, f.severity])).toEqual([["policy-anonymous-tautology", "critical"]]);
        expect(findingOn(name)[0].detail).not.toContain("On Supabase");
    });

    it("clears the guard that excludes Corabase's real sentinel", async () => {
        expect(await rowsFor("by_cora_guarded", CORABASE_ANON)).toBe(0);
        expect(findingOn("by_cora_guarded").map((f) => f.id)).toEqual(["policy-authenticated-tautology"]);
    });

    it("sends a policy boot recreates to its rule, by helper call or by generated name", () => {
        for (const name of ["by_cora", "compiled"]) {
            const [finding] = findingOn(name);
            expect(finding.fix, name).toContain("the table's `rls`");
            expect(finding.fix, name).not.toContain("ALTER POLICY");
            expect(remediationFor(snap, finding), name).toMatchObject({ apply: "corabase-config", sql: null });
        }
    });

    it("still fixes a Supabase policy with SQL, in Supabase's spelling", () => {
        const [finding] = findingOn("by_auth");
        expect(finding.fix).toContain(`USING ("user_id" = auth.uid())`);
        expect(remediationFor(snap, finding).sql).toContain(`"user_id" = auth.uid()`);
    });
});

describe("auth.uid() on a database that is not Supabase is read from its body", () => {
    const LEGACY = `CREATE FUNCTION auth.uid() RETURNS text LANGUAGE sql STABLE AS $$ SELECT NULLIF(current_setting('app.user_id', true), '') $$;`;
    const SUPABASES = `CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$ SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;`;

    it.each([
        ["Corabase's own, from before 1.0", LEGACY, 1, "critical"],
        ["Supabase's", SUPABASES, 0, "low"]
    ])("%s", async (_label, helper, rows, severity) => {
        const db = await openPglite();
        try {
            await db.exec(`${CORABASE_SQL} CREATE SCHEMA auth; ${helper} GRANT USAGE ON SCHEMA auth TO cora_user;
                CREATE TABLE notes (id int PRIMARY KEY);
                INSERT INTO notes VALUES (1);
                ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
                CREATE POLICY signed_in ON notes FOR SELECT USING (auth.uid() IS NOT NULL);
                GRANT SELECT ON notes TO cora_user;`);
            const read = await as<{ id: number }>(db, CORABASE_ANON, "SELECT id FROM notes");
            expect(read).toHaveProperty("rows.length", rows);
            const snap = await snapshotOf(db);
            expect(snap.platform).toBe("corabase");
            expect(runChecks(snap).filter((f) => f.target.policy).map((f) => f.severity)).toEqual([severity]);
        } finally {
            await db.close();
        }
    });
});

describe("anonymous-write-allowed on a Supabase database that Corabase also serves", () => {
    it("counts the role Corabase's signed-out requests run as", () => {
        const snap = snapshot({
            platform: "supabase",
            frameworkSchema: "cora",
            roles: [...DEFAULT_ROLES, role("cora_user")],
            exposedRoles: ["PUBLIC", "anon", "authenticated", "cora_user"],
            requestRoles: ["cora_user"],
            relations: [table("public", "notes", { rlsEnabled: true })],
            policies: [policy("public", "notes", "open_insert", { command: "INSERT", withCheck: "true", roles: ["cora_user"] })],
            grants: [grant("public", "notes", "cora_user", ["INSERT"])]
        });
        expect(runChecks(snap).map((f) => f.id)).toContain("anonymous-write-allowed");
    });
});

describe("rls-enabled-not-forced on a Supabase database that Corabase also serves", () => {
    it("does not FORCE a table Corabase writes as its owner", () => {
        const forced = (name: string, using: string) => {
            const snap = snapshot({
                platform: "supabase",
                frameworkSchema: "cora",
                roles: [...DEFAULT_ROLES, role("app_owner", { canLogin: true })],
                relations: [table("public", "notes", { rlsEnabled: true, owner: "app_owner" })],
                policies: [policy("public", "notes", name, { using, roles: ["authenticated"] })],
                grants: [grant("public", "notes", "authenticated", ["SELECT"])]
            });
            const [finding] = runChecks(snap).filter((f) => f.id === "rls-enabled-not-forced");
            return remediationFor(snap, finding).sql ?? "";
        };
        expect(forced("notes_select_841c287", "(user_id = cora.uid())")).not.toContain("FORCE");
        expect(forced("own", "(user_id = auth.uid())")).toContain("FORCE");
    });
});
