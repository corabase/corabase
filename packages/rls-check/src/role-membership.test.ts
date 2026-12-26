/**
 * Which callers a policy TO a group role lets in, compared with what Postgres
 * returns to each of them.
 *
 * Only the first exposed role that inherited the group was judged. With `anon`
 * and `authenticated` both in it and the grant made to the second, `USING (true)`
 * was reported as latent: "anon holds no SELECT".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { as, openPglite, snapshotOf, SUPABASE_SQL, type Pglite } from "../test/helpers/pglite";
import { runChecks } from "./index";
import type { DbSnapshot } from "./types";

describe("a policy TO a role the exposed ones are members of", () => {
    let db: Pglite;
    let snap: DbSnapshot;

    const open = (name: string, to: string, grants: string) => `
        CREATE TABLE ${name} (id int PRIMARY KEY);
        INSERT INTO ${name} VALUES (1);
        ALTER TABLE ${name} ENABLE ROW LEVEL SECURITY;
        ALTER TABLE ${name} FORCE ROW LEVEL SECURITY;
        CREATE POLICY ${name}_read ON ${name} FOR SELECT TO ${to} USING (true);
        GRANT SELECT ON ${name} TO ${grants};`;

    beforeAll(async () => {
        db = await openPglite();
        await db.exec(`${SUPABASE_SQL}
            CREATE ROLE app_reader NOLOGIN;
            GRANT app_reader TO anon, authenticated;
            CREATE ROLE inner_group NOLOGIN;
            CREATE ROLE outer_group NOLOGIN;
            GRANT inner_group TO outer_group;
            GRANT outer_group TO authenticated;
            CREATE ROLE switch_only NOLOGIN;
            GRANT switch_only TO anon WITH INHERIT FALSE;
            CREATE ROLE behind_switch NOLOGIN;
            GRANT behind_switch TO switch_only;
            ${open("second_only", "app_reader", "authenticated")}
            ${open("either_one", "app_reader", "app_reader")}
            ${open("nested", "inner_group", "authenticated")}
            ${open("not_inherited", "switch_only", "anon")}
            ${open("granted_to_group", "anon", "switch_only")}
            ${open("behind", "behind_switch", "anon")}
            ${open("gated", "anon", "anon")}
            CREATE POLICY gated_gate ON gated AS RESTRICTIVE FOR SELECT TO switch_only USING (id > 1);`);
        snap = await snapshotOf(db);
    });
    afterAll(() => db.close());

    const reads = async (name: string, role: string): Promise<boolean> => {
        const result = await as<{ id: number }>(db, { role, settings: {} }, `SELECT id FROM ${name}`);
        return "rows" in result && result.rows.length > 0;
    };
    const verdict = (name: string) =>
        runChecks(snap).find((f) => f.id === "policy-always-true" && f.target.table === name);

    it.each([
        ["second_only", false, true],
        ["either_one", true, true],
        ["nested", false, true],
        ["not_inherited", false, false],
        ["granted_to_group", false, false],
        ["behind", false, false],
        ["gated", true, false]
    ])("%s: anon reads %s, authenticated reads %s", async (name, anon, authenticated) => {
        expect(await reads(name, "anon")).toBe(anon);
        expect(await reads(name, "authenticated")).toBe(authenticated);

        const finding = verdict(name);
        if (!anon && !authenticated) {
            expect(finding === undefined || finding.severity === "info").toBe(true);
            return;
        }
        expect(finding?.severity).toBe("critical");
        const named = [anon ? "anon" : "", authenticated ? "authenticated" : ""].filter(Boolean).join(" and ");
        expect(finding?.title).toMatch(new RegExp(`for ${named}$`));
    });
});
