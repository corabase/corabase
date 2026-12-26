/**
 * When a RESTRICTIVE policy softens `USING (true)`: when it takes a row away from
 * the caller, as Postgres answers it.
 *
 * Any restrictive policy covering the command used to count, `USING (true)`
 * included, so a table anyone could read was `medium` and passed the default
 * `--fail-on high`.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { notesSql, openPglite, reach, snapshotOf, SUPABASE_ANON, SUPABASE_SQL, type Pglite } from "../test/helpers/pglite";
import { runChecks } from "./index";

describe("a RESTRICTIVE policy beside an unconditional one", () => {
    let db: Pglite;
    beforeAll(async () => {
        db = await openPglite();
        await db.exec(SUPABASE_SQL);
    });
    afterAll(() => db.close());

    const mine = "user_id = auth.uid()";
    const scan = async (open: string, ...gates: string[]) => {
        await db.exec(notesSql(
            `CREATE POLICY open ON notes FOR ${open};` +
            gates.map((gate, i) => `CREATE POLICY gate${i} ON notes AS RESTRICTIVE FOR ${gate};`).join(""),
            ["anon", "authenticated"]
        ));
        const finding = runChecks(await snapshotOf(db)).find((f) => f.id === "policy-always-true");
        return { finding, open: await reach(db, SUPABASE_ANON) };
    };

    it.each([
        ["SELECT USING (true)", "SELECT USING (true)"],
        ["SELECT USING (true)", "SELECT USING (1 = 1)"],
        ["SELECT USING (true)", "SELECT"],
        ["SELECT USING (true)", `ALL USING (true) WITH CHECK (${mine})`],
        ["INSERT WITH CHECK (true)", "INSERT WITH CHECK (true)"],
        ["DELETE USING (true)", "ALL USING (true)"],
        ["ALL USING (true)", "ALL USING (true)"],
        ["ALL USING (true) WITH CHECK (true)", `ALL USING (${mine}) WITH CHECK (true)`]
    ])("FOR %s stays critical beside RESTRICTIVE FOR %s", async (open, gate) => {
        const result = await scan(open, gate);
        expect(result.open.length).toBeGreaterThan(0);
        expect(result.finding?.severity).toBe("critical");
        expect(result.finding?.detail).not.toContain("gate0");
    });

    it.each([
        ["SELECT USING (true)", `SELECT USING (${mine})`],
        ["INSERT WITH CHECK (true)", `INSERT WITH CHECK (${mine})`],
        ["INSERT WITH CHECK (true)", `ALL USING (${mine})`],
        ["ALL USING (true)", `ALL USING (${mine})`],
        ["ALL USING (true) WITH CHECK (true)", `ALL USING (${mine})`],
        ["UPDATE USING (true) WITH CHECK (true)", `UPDATE USING (${mine}) WITH CHECK (true)`]
    ])("FOR %s is softened by RESTRICTIVE FOR %s", async (open, gate) => {
        const result = await scan(open, gate);
        expect(result.open).toEqual([]);
        expect(result.finding?.severity).toBe("medium");
    });

    it("names only the policy that gates", async () => {
        const { finding } = await scan("SELECT USING (true)", "SELECT USING (true)", `SELECT USING (${mine})`);
        expect(finding?.severity).toBe("medium");
        expect(finding?.detail).toContain("gate1");
        expect(finding?.detail).not.toContain("gate0");
    });
});
