/**
 * The drift check reads the expected policies out of the DDL a push writes, so
 * it has to read a rule's own SQL as Postgres does.
 *
 * It knew `'…'` and nothing else: one quote or parenthesis in a comment, a
 * dollar-quoted string, an `E'…'` or a quoted name and it lost the end of
 * USING, took the policy for one without a WITH CHECK, and reported drift a
 * push could never repair.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import type { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type AnyTableDef } from "@corabase/types";

import { checkPolicyDrift, formatPolicyDrift, parseExpectedPolicies } from "../src/security/policy-drift";
import { policyStand } from "./helpers/policy-stand";

const clientOf = (db: PGlite) => ({
    query: async <R>(text: string, values?: unknown[]) => ({ rows: (await db.query<R>(text, values)).rows })
});

let db: PGlite | undefined;
afterEach(async () => { await db?.close(); db = undefined; });

const WRITTEN: [string, string][] = [
    ["a line comment with a quote", "{owner} = cora.uid() -- the caller's own (\n"],
    ["a block comment with an unbalanced parenthesis", "{owner} = cora.uid() /* see (1 */"],
    ["a nested block comment", "{owner} = cora.uid() /* a /* b ) */ don't */"],
    ["a dollar-quoted string", "{owner} <> $$it's :)$$"],
    ["a tagged dollar-quoted string", "{owner} <> $q$ $$ ( ' $q$"],
    ["an escape string", String.raw`{owner} <> E'\') ('`],
    ["a quoted name", "\"it's (\" IS NOT NULL"],
    ["a statement in a string", "{owner} <> $$\nCREATE POLICY \"x\" ON \"public\".\"notes\"\n AS PERMISSIVE\n FOR ALL\n TO public\n USING (true);\n$$"]
];

const notes = (using: string, withCheck = using): AnyTableDef => defineTable("notes", {
    columns: { id: col.integer().primaryKey(), owner: col.text(), odd: col.text("it's (") },
    rls: [{ name: "notes_own", operation: "update", using, withCheck }]
});

describe("a rule's raw SQL", () => {
    it.each(WRITTEN)("with %s is in step once it is applied", async (_what, sql) => {
        const stand = await policyStand([notes(sql)]);
        db = stand.db;
        expect(stand.result.failures).toEqual([]);
        expect(formatPolicyDrift(await checkPolicyDrift(clientOf(db), stand.compiled))).toBe("");

        // And still reported once the live policy really lacks its check.
        const [{ policyname }] = (await db.query<{ policyname: string }>(
            "SELECT policyname FROM pg_policies WHERE tablename = 'notes' AND policyname LIKE 'notes_own%'")).rows;
        await db.exec(`DROP POLICY "${policyname}" ON notes; CREATE POLICY "${policyname}" ON notes FOR UPDATE USING (true)`);
        const { diverged } = await checkPolicyDrift(clientOf(db), stand.compiled);
        expect(diverged.map(entry => entry.expected.name)).toEqual([policyname]);
    }, 60_000);

    it("naming WITH CHECK in a string or a comment has none", () => {
        const [only] = parseExpectedPolicies(
            "CREATE POLICY \"p\" ON \"public\".\"t\"\n AS PERMISSIVE\n FOR SELECT\n TO public\n USING (a <> ') WITH CHECK (' /* ) WITH CHECK ( */);");
        expect(only).toMatchObject({ hasUsing: true, hasWithCheck: false });
    });
});

describe("a rule Postgres cannot read", () => {
    it("hides no policy written after it", () => {
        const policy = (name: string, using: string) =>
            `CREATE POLICY "${name}" ON "public"."t"\n AS RESTRICTIVE\n FOR UPDATE\n TO public\n USING (${using})\n WITH CHECK (${using});\n`;
        for (const broken of ["a = 'x", "a = 1 /* x", "a = $$x", "(a = 1"]) {
            const read = parseExpectedPolicies(policy("first", "true") + policy("broken", broken) + policy("last", "b = 'y'"));
            expect(read.map(entry => entry.name)).toEqual(["first", "broken", "last"]);
            expect(read[2]).toMatchObject({ hasUsing: true, hasWithCheck: true });
        }
    });
});

describe("a partitioned table", () => {
    it("is reported when its row-level security is off", async () => {
        const events = defineTable("events", {
            columns: { id: col.integer().primaryKey(), owner: col.text() },
            rls: [{ operation: "select", ownerField: "owner" }]
        });
        const stand = await policyStand([events], database => database.exec(
            "DROP TABLE events; CREATE TABLE events (id integer PRIMARY KEY, owner text) PARTITION BY RANGE (id); CREATE TABLE events_1 PARTITION OF events DEFAULT; GRANT ALL ON events TO cora_user"
        ));
        db = stand.db;
        expect((await checkPolicyDrift(clientOf(db), stand.compiled)).rlsDisabled).toEqual([]);
        await db.exec("ALTER TABLE events DISABLE ROW LEVEL SECURITY");
        expect((await checkPolicyDrift(clientOf(db), stand.compiled)).rlsDisabled).toMatchObject([{ schema: "public", table: "events" }]);
    }, 60_000);
});
