/**
 * A rule that counts rows ("keep one owner", "three at most") is asked again
 * after each row of a bulk write. One statement for them all asks it of the
 * rows as they were before the first: both owners went, and any number came in.
 *
 * Such a rule can only be written in SQL, through a function, so those are the
 * tables whose rows are written one at a time.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { rulesMayCountRows } from "../src/security/rules-that-call";
import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const columns = { id: col.integer().primaryKey(), team: col.integer(), role: col.text() };
const owners = "(SELECT public.owners_of(team)) > 1";
const members = defineTable("members", {
    columns,
    rls: [
        { operation: "select", access: "authenticated" },
        { operation: "insert", withCheck: "(SELECT public.members_of(team)) < 4" },
        { operation: "update", using: `role <> 'owner' OR ${owners}`, withCheck: "true" },
        { operation: "delete", using: `role <> 'owner' OR ${owners}` }
    ]
});
/** The same table under rules that only read the row and the caller. */
const plain = defineTable("plain", {
    columns, rls: [{ operation: "all", using: "(role IN ('owner', 'guest')) AND (cora.uid() IS NOT NULL)", withCheck: "true" }]
});

const FUNCTIONS = ["owners_of", "members_of"].map(name => `
    CREATE FUNCTION public.${name}(of_team int) RETURNS bigint LANGUAGE plpgsql STABLE SECURITY DEFINER AS $$
    BEGIN RETURN (SELECT count(*) FROM members WHERE team = of_team ${name === "owners_of" ? "AND role = 'owner'" : ""}); END $$;`).join("");

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([members, plain], "", { policies: true, functions: FUNCTIONS });
});
afterAll(() => s.close());
beforeEach(() => s.db.exec(`
    TRUNCATE members, plain;
    INSERT INTO members VALUES (1, 1, 'owner'), (2, 1, 'owner');
    INSERT INTO plain VALUES (1, 1, 'owner'), (2, 1, 'owner');
`));

const held = (table: string) => s.rows(`SELECT id, role FROM ${table} ORDER BY id`);
const BOTH = [{ id: 1, role: "owner" }, { id: 2, role: "owner" }];

describe("a rule that counts the table's rows", () => {
    it("keeps the last owner from a bulk delete by id", async () => {
        const { status } = await s.rest(PLAIN, "members/bulk/delete", "POST", { ids: [1, 2] });
        expect({ status, held: await held("members") }).toEqual({ status: 403, held: BOTH });
    });

    it("keeps the last owner from a delete by filter", async () => {
        await s.driver.withAuth(PLAIN).then(driver => driver.deleteWhere?.({ path: "members", filter: { team: ["==", 1] } })).catch(() => undefined);
        expect((await held("members")).length).toBeGreaterThan(0);
    });

    it.each([[[1], 200, 1], [[1, 2], 403, 2]])("lets a bulk update of %j leave an owner, and not take the last", async (ids, status, owners) => {
        const answer = await s.rest(PLAIN, "members/bulk", "PATCH", { updates: ids.map(id => ({ id, data: { role: "guest" } })) });
        expect({ status: answer.status, owners: (await held("members")).filter(row => row.role === "owner").length }).toEqual({ status, owners });
    });

    it("keeps the last owner from an update by filter", async () => {
        const driver = await s.driver.withAuth(PLAIN);
        await driver.updateWhere?.({ path: "members", filter: { team: ["==", 1] }, values: { role: "guest" } }).catch(() => undefined);
        expect((await held("members")).filter(row => row.role === "owner").length).toBeGreaterThan(0);
    });

    it.each([[[3, 4], 200, 4], [[3, 4, 5, 6], 403, 2]])("holds its limit against a bulk create of %j", async (ids, status, rows) => {
        const answer = await s.rest(PLAIN, "members/bulk", "POST", { rows: ids.map(id => ({ id, team: 1, role: "guest" })) });
        expect({ status: answer.status, rows: (await held("members")).length }).toEqual({ status, rows });
    });
});

it("a rule in SQL that calls nothing leaves a bulk delete one statement", async () => {
    const query = jest.spyOn(s.db, "query");
    await s.rest(PLAIN, "plain/bulk/delete", "POST", { ids: [1, 2] });
    const deletes = query.mock.calls.filter(([sql]) => /^delete from "/i.test(sql)).length;
    query.mockRestore();
    expect({ deletes, held: await held("plain") }).toEqual({ deletes: 1, held: [] });
});

it.each<[string, boolean]>([
    ["public.is_member(team_id)", true],
    ["owner_id = \"my count\"(team)", true],
    ["(SELECT count(*) FROM owners_view WHERE owners_view.team = team) > 1", true],
    ["EXISTS (SELECT 1 FROM teams WHERE (teams.id = team) AND teams.lead = cora.uid())", false],
    ["owner_id = (SELECT cora.uid())", false],
    ["(owner_id)::text = auth.uid() AND (role IN ('a (b)', 'from it''s'))", false],
    ["cora.uid() IS NULL OR string_to_array(cora.roles(), ',') && ARRAY['admin']", false],
    ["org = current_setting('request.jwt.claims', true)::json->>'org'", false]
])("a rule that says %s may count rows: %s", (using, counts) => {
    const rls = { posture: "rules" as const, defaultPolicies: true, rules: [{ operation: "delete" as const, using }] };
    expect(rulesMayCountRows(rls, ["delete"])).toBe(counts);
    expect(rulesMayCountRows(rls, ["insert", "update"])).toBe(false);
});
