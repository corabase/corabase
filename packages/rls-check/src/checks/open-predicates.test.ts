/**
 * Every spelling of "anyone" and of "anyone who signs in", per platform, with
 * Postgres deciding what each one admits.
 *
 * A predicate the scanner did not recognise used to pass in silence. Here each
 * one is written as a policy, read back from the catalog as Postgres stores it,
 * asked for a row as a signed-out and as a signed-in caller, and only then
 * compared with the verdict: open to a signed-out caller must be at least `high`,
 * the default `--fail-on`; closed to them must not be reported as open to them.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { policy, reachable, snapshot, table } from "../../test/fixtures/snapshot";
import {
    CORABASE_ANON,
    CORABASE_SQL,
    CORABASE_USER,
    notesSql,
    openPglite,
    reach,
    snapshotOf,
    SUPABASE_ANON,
    SUPABASE_SQL,
    SUPABASE_USER,
    type Pglite
} from "../../test/helpers/pglite";
import { severityRank } from "../report";
import { remediationFor } from "../remediation";
import type { DbSnapshot, Severity } from "../types";
import { runChecks } from "./index";

/** True for every row and every caller, on any database. */
const CONSTANT = [
    "true",
    "(SELECT true)",
    "NOT false",
    "1 = 1",
    "1 IN (1, 2)",
    "'t'::boolean",
    "true IS TRUE",
    "true = true",
    "COALESCE(true, false)",
    "COALESCE(NULL::boolean, true)",
    "NULL::text IS NULL",
    "'a' <> ''",
    "length('abc') > 0",
    "CASE WHEN is_public THEN true ELSE true END",
    "id IS NOT NULL",
    "id = id",
    "body IS NULL OR body IS NOT NULL",
    "is_public OR NOT is_public",
    "is_public IS NOT NULL",
    "EXISTS (SELECT 1)",
    "now() IS NOT NULL",
    "current_user IS NOT NULL",
    "user_id = NULL OR 1 < 2"
];

/** Scoped by the row: nothing here may be reported as open to anyone. */
const SCOPED = [
    "is_public",
    "is_public = true",
    "body IS NOT NULL",
    "body = 'x' OR is_public",
    "is_public AND true",
    "id > 5",
    "COALESCE(is_public, true) AND is_public",
    "CASE WHEN is_public THEN true ELSE false END",
    "EXISTS (SELECT 1 FROM pg_class WHERE relname = notes.body)",
    "false"
];

const SUPABASE = {
    signedOut: [
        "auth.uid() IS NULL",
        "auth.uid() IS NULL OR user_id = auth.uid()",
        "user_id = auth.uid() OR (SELECT auth.uid()) IS NULL",
        "COALESCE(user_id = auth.uid(), true)",
        "COALESCE(auth.uid()::text, 'anonymous') <> ''",
        "COALESCE(auth.uid()::text, '') = '' OR user_id = auth.uid()",
        "(auth.uid() = user_id) IS NOT FALSE",
        "auth.role() IS NOT NULL",
        "auth.role() <> ''",
        "auth.role() <> 'service_role'",
        "auth.role() IN ('anon', 'authenticated')",
        "'anon' = auth.role() OR user_id = auth.uid()",
        "auth.role() = 'anon'",
        "auth.role() = ANY (ARRAY['anon'::text, 'authenticated'::text])",
        "lower(auth.role()) = 'anon'",
        "auth.jwt() IS NOT NULL",
        "auth.jwt() ->> 'role' IS NOT NULL",
        "auth.jwt() ->> 'role' <> 'service_role'",
        "auth.jwt() ->> 'sub' IS NULL",
        "COALESCE((auth.jwt() ->> 'is_anonymous')::boolean, false) = false",
        "(auth.jwt() ->> 'is_anonymous')::boolean IS NOT TRUE",
        "current_setting('request.jwt.claims', true)::json ->> 'role' = 'anon'",
        "current_setting('request.jwt.claims', true) <> ''",
        "(current_setting('request.jwt.claims', true)::jsonb ->> 'role') IN ('anon', 'authenticated')",
        "current_user = 'anon' OR user_id = auth.uid()",
        "auth.uid() IS DISTINCT FROM '00000000-0000-0000-0000-000000000000'::uuid",
        "CASE WHEN auth.uid() IS NULL THEN true ELSE user_id = auth.uid() END",
        "EXISTS (SELECT 1 WHERE auth.uid() IS NULL)"
    ],
    signedIn: [
        "auth.role() = 'authenticated'",
        "auth.role() IN ('authenticated', 'service_role')",
        "auth.role() = 'authenticated' OR auth.role() = 'service_role'",
        "auth.role() <> 'anon'",
        "NOT (auth.role() = 'anon')",
        "auth.uid() IS NOT NULL AND auth.uid()::text <> 'anonymous'",
        "COALESCE(auth.uid()::text, '') <> ''",
        "auth.uid()::text <> ''",
        "length(auth.uid()::text) > 0",
        "NOT (auth.uid() IS NULL)",
        "auth.jwt() ->> 'sub' IS NOT NULL",
        "auth.jwt() ->> 'role' = ANY (ARRAY['authenticated', 'service_role'])",
        "current_user = 'authenticated'",
        "CASE WHEN auth.uid() IS NULL THEN false ELSE true END"
    ],
    scoped: [
        ...SCOPED,
        "user_id = auth.uid()",
        "(SELECT auth.uid()) = user_id",
        "auth.uid() IS NOT NULL AND user_id = auth.uid()",
        "auth.uid() IS NOT NULL AND is_public",
        "auth.role() = 'authenticated' AND user_id = auth.uid()",
        "auth.role() = 'service_role'",
        "auth.jwt() ->> 'aal' = 'aal2' AND user_id = auth.uid()",
        "(auth.jwt() -> 'app_metadata' ->> 'role') = 'admin'",
        "COALESCE(user_id = auth.uid(), false)",
        "body = current_setting('app.tenant_id', true)",
        "auth.uid() = '99999999-9999-4999-8999-999999999999'::uuid"
    ]
};

const CORABASE = {
    signedOut: [
        "cora.uid() IS NOT NULL",
        "(SELECT cora.uid()) IS NOT NULL",
        "cora.uid() IS NOT NULL OR is_public",
        "cora.uid() <> ''",
        "cora.uid() <> 'anon'",
        "cora.uid() IS NOT NULL AND cora.uid() NOT IN ('anon', 'guest')",
        "COALESCE(cora.uid(), '') <> ''",
        "NULLIF(cora.uid(), '') IS NOT NULL",
        "length(cora.uid()) > 0",
        "cora.uid() > ''",
        "'' < cora.uid()",
        "cora.uid() = 'anonymous' OR user_id::text = cora.uid()",
        "cora.uid() IN ('anonymous', 'anon') OR user_id::text = cora.uid()",
        "cora.uid() || '' <> ''",
        "NOT cora.is_anonymous()",
        "NOT (SELECT cora.is_anonymous()) AND cora.uid() IS NOT NULL",
        "cora.roles() IS NOT NULL",
        "cora.roles() <> 'admin'",
        "NOT ('banned' = ANY (string_to_array(cora.roles(), ',')))",
        "NOT (string_to_array(cora.roles(), ',') && ARRAY['banned'])",
        "cora.jwt() IS NOT NULL",
        "cora.jwt() ->> 'sub' IS NOT NULL",
        "cora.jwt() ->> 'org_id' IS NULL OR body = cora.jwt() ->> 'org_id'",
        "current_setting('app.uid', true) IS NOT NULL",
        "current_setting('app.user_id', true) <> ''",
        "current_setting('app.uid', true) IS NOT NULL AND current_setting('app.uid', true) <> ''",
        "CASE WHEN cora.uid() IS NULL THEN false ELSE true END"
    ],
    signedIn: [
        "cora.uid() IS NOT NULL AND cora.uid() <> 'anonymous'",
        "cora.uid() IS NOT NULL AND cora.uid() NOT IN ('anonymous', 'anon')",
        "cora.uid() NOT IN ('anonymous', 'anon')",
        "cora.uid() <> 'anonymous'",
        "NOT (cora.uid() = 'anonymous')",
        "COALESCE(cora.uid(), 'anonymous') <> 'anonymous'",
        "NULLIF(cora.uid(), 'anonymous') IS NOT NULL",
        "current_setting('app.uid', true) <> 'anonymous'"
    ],
    scoped: [
        ...SCOPED,
        "user_id::text = cora.uid()",
        "user_id = (SELECT CASE WHEN cora.uid() ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN cora.uid()::uuid END)",
        "cora.uid() IS NULL OR string_to_array(cora.roles(), ',') && ARRAY['admin']",
        "string_to_array(cora.roles(), ',') && ARRAY['admin']",
        "'admin' = ANY (string_to_array(cora.roles(), ','))",
        "cora.uid() IS NOT NULL AND user_id::text = cora.uid()",
        "cora.jwt() ->> 'org_id' = body",
        "cora.uid() IS NULL"
    ]
};

const IDS = ["policy-always-true", "policy-anonymous-tautology", "policy-authenticated-tautology"];
const FAILS: Severity = "high";

describe.each([
    { platform: "Supabase", setup: SUPABASE_SQL, roles: ["anon", "authenticated"], anon: SUPABASE_ANON, user: SUPABASE_USER, corpus: SUPABASE, mine: "user_id = auth.uid()", membersOnly: "critical" },
    { platform: "Corabase", setup: CORABASE_SQL, roles: ["cora_user"], anon: CORABASE_ANON, user: CORABASE_USER, corpus: CORABASE, mine: "user_id::text = cora.uid()", membersOnly: "medium" }
])("on $platform", ({ setup, roles, anon, user, corpus, mine, membersOnly }) => {
    let db: Pglite;
    beforeAll(async () => {
        db = await openPglite();
        await db.exec(setup);
    });
    afterAll(() => db.close());

    async function judge(using: string) {
        await db.exec(notesSql(`CREATE POLICY p ON notes FOR SELECT USING (${using});`, roles));
        const snap = await snapshotOf(db);
        const findings = runChecks(snap).filter((f) => f.target.policy === "p" && IDS.includes(f.id));
        return {
            anonReads: (await reach(db, anon)).includes("SELECT"),
            userReads: (await reach(db, user)).includes("SELECT"),
            verdicts: findings.map((f) => `${f.id} ${f.severity}`),
            fails: findings.some((f) => severityRank(f.severity) >= severityRank(FAILS)),
            snap,
            findings
        };
    }

    /** The same, for a policy and its gate, or a policy with two clauses. */
    async function judgeAll(policies: string) {
        await db.exec(notesSql(policies, roles));
        const findings = runChecks(await snapshotOf(db)).filter((f) => f.target.policy === "p" && IDS.includes(f.id));
        return { anon: await reach(db, anon), verdicts: findings.map((f) => `${f.id} ${f.severity}`) };
    }

    it("is not softened by a RESTRICTIVE policy every signed-out caller passes", async () => {
        const everyone = corpus.signedOut[corpus.signedOut.length - 1];
        const gate = (using: string) => `CREATE POLICY gate ON notes AS RESTRICTIVE FOR SELECT USING (${using});`;
        const open = await judgeAll(`CREATE POLICY p ON notes FOR SELECT USING (true); ${gate(everyone)}`);
        expect(open).toEqual({ anon: ["SELECT"], verdicts: ["policy-always-true critical"] });

        const gated = await judgeAll(`CREATE POLICY p ON notes FOR SELECT USING (true); ${gate(mine)}`);
        expect(gated).toEqual({ anon: [], verdicts: ["policy-always-true medium"] });

        // Closed to visitors, and as open to `authenticated` as `TO authenticated
        // USING (true)` is. Corabase has one role for both, so the gate narrows it.
        const members = await judgeAll(`CREATE POLICY p ON notes FOR SELECT USING (true); ${gate(corpus.signedIn[0])}`);
        expect(members).toEqual({ anon: [], verdicts: [`policy-always-true ${membersOnly}`] });
    });

    it.each(CONSTANT)("true for everyone: %s", async (using) => {
        const result = await judge(using);
        expect([result.anonReads, result.userReads]).toEqual([true, true]);
        expect(result.verdicts).toEqual(["policy-always-true critical"]);
    });

    it.each(corpus.signedOut)("open to a signed-out caller: %s", async (using) => {
        const result = await judge(using);
        expect(result.anonReads).toBe(true);
        expect(result.verdicts).toEqual(["policy-anonymous-tautology critical"]);
        for (const finding of result.findings) {
            const { apply, sql } = remediationFor(result.snap, finding);
            if (apply !== "sql") continue;
            for (const fix of [sql ?? "", finding.fix ?? ""]) {
                await judge(using);
                await db.exec(fix);
                expect(await reach(db, anon), fix).toEqual([]);
            }
        }
    });

    it.each(corpus.signedIn)("open to every signed-in caller: %s", async (using) => {
        const result = await judge(using);
        expect([result.anonReads, result.userReads]).toEqual([false, true]);
        expect(result.fails, String(result.verdicts)).toBe(true);
        expect(result.findings.map((f) => f.id)).toEqual(["policy-authenticated-tautology"]);
    });

    it.each(corpus.scoped)("scoped, and silent: %s", async (using) => {
        const result = await judge(using);
        expect([result.anonReads, result.userReads]).toEqual([false, false]);
        expect(result.verdicts).toEqual([]);
    });
});

/**
 * The bare setting, unlike `auth.uid()`, does not drop the empty string — and that
 * is what it reads as once any request on the connection has set it.
 */
it("a signed-out caller passes a null test on the bare `sub` setting on a reused connection", async () => {
    const db = await openPglite();
    await db.exec(SUPABASE_SQL);
    const claim = "current_setting('request.jwt.claim.sub', true)";
    await db.exec(notesSql(`CREATE POLICY p ON notes FOR SELECT USING (${claim} IS NOT NULL);`, ["anon", "authenticated"]));
    expect(await reach(db, SUPABASE_ANON)).toEqual([]);

    await db.exec("BEGIN; SELECT set_config('request.jwt.claim.sub', 'someone', true); COMMIT;");
    expect(await reach(db, SUPABASE_ANON)).toEqual(["SELECT"]);

    const [found] = runChecks(await snapshotOf(db)).filter((f) => f.target.policy === "p");
    expect([found.id, found.severity]).toEqual(["policy-anonymous-tautology", "medium"]);
    await db.close();
});

/** Nothing in these databases says what the layer in front of them sets. */
describe("on a platform nobody recognises", () => {
    const verdicts = (using: string | null, extra: { withCheck?: string; command?: "SELECT" | "ALL" } = {}) =>
        runChecks(reachable(snapshot({
            platform: "unknown",
            relations: [table("public", "notes", { rlsEnabled: true })],
            policies: [policy("public", "notes", "p", { using, command: "SELECT", roles: ["public"], ...extra })]
        }))).filter((f) => IDS.includes(f.id)).map((f) => `${f.id} ${f.severity}`);

    it("reports what a NULL id opens at `medium`, since the id may not be NULL", () => {
        expect(verdicts("(auth.uid() IS NULL) OR (user_id = auth.uid())")).toEqual(["policy-anonymous-tautology medium"]);
    });

    it("still reports a constant as critical", () => {
        expect(verdicts("COALESCE(true, false)")).toEqual(["policy-always-true critical"]);
    });

    it("says nothing about a policy scoped to the row", () => {
        expect(verdicts("(user_id = auth.uid())")).toEqual([]);
    });
});

it("one policy is one finding, at the worse of its two clauses", () => {
    const run = (platform: DbSnapshot["platform"], using: string, withCheck: string) =>
        runChecks(reachable(snapshot({
            platform,
            relations: [table("public", "notes", { rlsEnabled: true })],
            policies: [policy("public", "notes", "p", { using, withCheck, command: "ALL", roles: ["public"] })]
        }))).filter((f) => f.id === "policy-anonymous-tautology").map((f) => f.severity);

    const present = "(auth.uid() IS NOT NULL)";
    const absent = "((auth.uid() IS NULL) OR (user_id = auth.uid()))";
    expect(run("postgrest", present, absent)).toEqual(["critical"]);
    expect(run("postgrest", absent, present)).toEqual(["critical"]);
    expect(run("supabase", present, absent)).toEqual(["critical"]);
});

/**
 * What the reader must not claim to know: a cast that changes a value is not the
 * value, and a branch over a table is for the table to decide.
 */
it.each([
    "((body)::character varying(1) = 'a'::text) OR (NOT (body = 'a'::text))",
    "('ab'::character varying(1) = 'ab'::text)",
    "((1.5)::integer = 1.5)",
    "(auth.role() = 'authenticated'::text) OR (EXISTS ( SELECT 1 FROM shares s WHERE (s.note_id = notes.id)))",
    "(auth.role() = 'authenticated'::text) OR (id IN ( SELECT shares.note_id FROM shares))"
])("claims nothing about %s", (using) => {
    const findings = runChecks(reachable(snapshot({
        platform: "supabase",
        relations: [table("public", "notes", { rlsEnabled: true })],
        policies: [policy("public", "notes", "p", { using, command: "SELECT", roles: ["public"] })]
    })));
    expect(findings.filter((f) => IDS.includes(f.id))).toEqual([]);
});
