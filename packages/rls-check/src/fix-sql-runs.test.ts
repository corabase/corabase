/**
 * The SQL a finding prints — for a person (`fix`) and for an agent
 * (`remediation.sql`) — run on the database it was printed for.
 *
 * Two questions, for every command a policy can govern: does Postgres accept it,
 * and is the hole closed afterwards? The person's text was written apart from
 * the agent's and got both wrong: a WITH CHECK on a DELETE policy, which is a
 * syntax error, and on a `FOR ALL` policy a USING that left `WITH CHECK (true)`
 * standing, or a WITH CHECK that left every row readable.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
    as,
    CORABASE_ANON,
    CORABASE_SQL,
    CORABASE_USER,
    openPglite,
    snapshotOf,
    SUPABASE_ANON,
    SUPABASE_SQL,
    SUPABASE_USER,
    type Caller,
    type Pglite
} from "../test/helpers/pglite";
import { runChecks } from "./index";
import { remediationFor } from "./remediation";
import type { Finding } from "./types";

type Verb = "SELECT" | "INSERT" | "UPDATE" | "DELETE";
const VERBS: Verb[] = ["SELECT", "INSERT", "UPDATE", "DELETE"];
const OTHER_USER = "11111111-2222-4333-8444-555555555555";
const STATEMENT: Record<Verb, string> = {
    SELECT: "SELECT 1 FROM notes",
    INSERT: `INSERT INTO notes (id, user_id) VALUES (2, '${OTHER_USER}')`,
    UPDATE: "UPDATE notes SET body = 'changed'",
    DELETE: "DELETE FROM notes"
};

/** The commands `caller` gets through on a row that belongs to someone else. */
async function reach(db: Pglite, caller: Caller): Promise<Verb[]> {
    const out: Verb[] = [];
    for (const verb of VERBS) {
        const result = await as(db, caller, STATEMENT[verb]);
        if ("rows" in result && (verb === "SELECT" ? result.rows.length : result.affected) > 0) out.push(verb);
    }
    return out;
}

/** The clauses to write for a command, with `expr` in each one it takes. */
const clausesFor = (command: Verb | "ALL", expr: string): string[] => {
    if (command === "INSERT") return [`WITH CHECK (${expr})`];
    if (command === "SELECT" || command === "DELETE") return [`USING (${expr})`];
    return [`USING (${expr})`, `USING (${expr}) WITH CHECK (${expr})`];
};

// `mine` on Corabase is spelled without `cora.uid()`: a policy calling the helper
// is taken for a compiled one, whose fix is the rule and not SQL.
describe.each([
    { platform: "Supabase", setup: SUPABASE_SQL, roles: ["anon", "authenticated"], anon: SUPABASE_ANON, user: SUPABASE_USER, mine: "user_id = auth.uid()" },
    { platform: "Corabase", setup: CORABASE_SQL, roles: ["cora_user"], anon: CORABASE_ANON, user: CORABASE_USER, mine: "user_id::text = current_setting('app.uid', true)" }
])("the SQL printed for a hand-written policy on $platform", ({ platform, setup, roles, anon, user, mine }) => {
    let db: Pglite;
    beforeAll(async () => {
        db = await openPglite();
        await db.exec(setup);
    });
    afterAll(() => db.close());

    const recreate = (policySql: string, ownerType = "uuid") => db.exec(`
        DROP TABLE IF EXISTS notes;
        CREATE TABLE notes (id int PRIMARY KEY, user_id ${ownerType}, body text);
        INSERT INTO notes VALUES (1, '${OTHER_USER}');
        ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
        ${policySql}
        GRANT SELECT, INSERT, UPDATE, DELETE ON notes TO ${roles.join(", ")};`);

    /** Each finding's two texts, applied to a fresh copy, must run, clear it and close the policy. */
    async function expectFixesToClose(policySql: string, ownerType?: string): Promise<Finding[]> {
        await recreate(policySql, ownerType);
        const snap = await snapshotOf(db);
        const findings = runChecks(snap).filter((f) => f.target.policy === "p");
        expect(findings.length, policySql).toBeGreaterThan(0);
        expect((await reach(db, user)).length, `${policySql}: open before`).toBeGreaterThan(0);

        for (const finding of findings) {
            const remediation = remediationFor(snap, finding);
            // The REVOKE a person is offered beside the policy would hide a
            // policy fix that does nothing.
            const person = (finding.fix ?? "").split("\n").filter((line) => !line.startsWith("REVOKE")).join("\n");
            for (const [reader, sql] of [["person", person], ["agent", remediation.sql ?? ""]]) {
                await recreate(policySql, ownerType);
                const label = `${finding.id}, ${reader}: ${policySql}\n${sql}`;
                await expect(db.exec(sql), label).resolves.toBeDefined();
                expect(await reach(db, anon), label).toEqual([]);
                expect(await reach(db, user), label).toEqual([]);
                const left = runChecks(await snapshotOf(db)).filter((f) => f.target.policy === "p").map((f) => f.id);
                expect(left, label).not.toContain(finding.id);
            }
            await recreate(policySql, ownerType);
            await expect(db.exec(finding.fix ?? ""), `${finding.id} in full`).resolves.toBeDefined();
        }
        return findings;
    }

    const signedIn = platform === "Supabase"
        ? ["auth.role() = 'authenticated'", "auth.uid() IS NOT NULL AND auth.uid()::text <> 'anonymous'"]
        : [];
    const signedOut = platform === "Supabase" ? ["auth.role() IS NOT NULL"] : [];

    describe.each(["true", ...signedOut, ...signedIn])("%s", (expr) => {
        it.each(["ALL", ...VERBS] as const)("FOR %s", async (command) => {
            for (const clauses of clausesFor(command, expr)) {
                const findings = await expectFixesToClose(`CREATE POLICY p ON notes FOR ${command} ${clauses};`);
                if (expr === "true" && command !== "SELECT") {
                    expect(findings.map((f) => f.id)).toContain("anonymous-write-allowed");
                }
            }
        });
    });

    it("FOR ALL with only the check open keeps the USING it has", async () => {
        const sql = `CREATE POLICY p ON notes FOR ALL USING (${mine}) WITH CHECK (true);`;
        await expectFixesToClose(sql);
        await recreate(sql);
        const [finding] = runChecks(await snapshotOf(db)).filter((f) => f.target.policy === "p");
        expect(finding.fix).not.toMatch(/^\s+USING/m);
    });

    it("compares a text owner column without a type error", async () => {
        await expectFixesToClose("CREATE POLICY p ON notes FOR ALL USING (true) WITH CHECK (true);", "text");
    });

    it.each(["no policies", "RLS off"])("the policy suggested for a table with %s runs", async (state) => {
        for (const ownerType of ["uuid", "text"]) {
            await recreate(state === "RLS off" ? "ALTER TABLE notes DISABLE ROW LEVEL SECURITY;" : "", ownerType);
            const snap = await snapshotOf(db);
            const id = state === "RLS off" ? "rls-disabled" : "rls-enabled-no-policies";
            const [finding] = runChecks(snap).filter((f) => f.id === id);
            const fix = finding.fix ?? "";
            // `rls-disabled` prints its policy as an example, commented out.
            const sql = state === "RLS off" ? fix.slice(fix.indexOf("-- CREATE POLICY")).replace(/^-- /gm, "") : fix;
            await expect(db.exec(sql), sql).resolves.toBeDefined();
        }
    });
});

describe("the REVOKE offered with anonymous-write-allowed", () => {
    it("does not take every Corabase caller's writes away", async () => {
        const db = await openPglite();
        try {
            await db.exec(`${CORABASE_SQL}
                CREATE TABLE notes (id int PRIMARY KEY, user_id uuid, body text);
                ALTER TABLE notes ENABLE ROW LEVEL SECURITY;
                CREATE POLICY open_insert ON notes FOR INSERT WITH CHECK (true);
                GRANT INSERT ON notes TO cora_user;`);
            const [finding] = runChecks(await snapshotOf(db)).filter((f) => f.id === "anonymous-write-allowed");
            expect(finding.fix).toContain("WITH CHECK");
            expect(finding.fix).not.toContain("REVOKE");
        } finally {
            await db.close();
        }
    });
});
