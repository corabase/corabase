/**
 * A JSON column the caller may not read, asked about through a path into it.
 *
 * `?secret->token=like.a%` was refused and `?secret ->token=like.a%` answered:
 * the check read the text before the arrow as written, and the driver trimmed
 * it. A loop over the count then spelled the value out. The real routes over a
 * real Postgres, since the fault was in the two disagreeing.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable, type AnyTableDef } from "@corabase/types";
import { assertReadRequestReadable } from "../src/services/read-field-access";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const staff: AnyTableDef = defineTable("staff", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        secret: col.jsonb().private(),
        pay: col.jsonb().access({ read: ["admin"] }),
        data: col.jsonb()
    },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([staff], `
        INSERT INTO staff VALUES (1, 'ann', '{"token":"abc"}', '{"salary":"90"}', '{"token":"abc"}'),
                                 (2, 'bob', '{"token":"zzz"}', '{"salary":"10"}', '{"token":"zzz"}');
    `);
});
afterAll(() => stand.close());

const spellings = (column: string, key: string) =>
    [`${column}->${key}`, `${column} ->${key}`, ` ${column}->>${key}`, `->${column}->${key}`, `->>${column}->>${key}`];
const where = (filter: Record<string, unknown>) => `where=${encodeURIComponent(JSON.stringify(filter))}`;

describe.each([
    ["a private column", "secret", "token", "UNKNOWN_FILTER_FIELD"],
    ["a column of another role", "pay", "salary", "FIELD_NOT_READABLE"]
])("%s", (_label, column, key, code) => {
    it.each(spellings(column, key))("is not asked about as %j, on any route that filters", async (path) => {
        const filter = { [path]: ["like", "a%"] };
        const answers = await Promise.all([
            stand.rest(PLAIN, `staff?${where(filter)}`),
            stand.rest(PLAIN, `staff/count?${where(filter)}`),
            stand.rest(PLAIN, `staff?${encodeURIComponent(path)}=like.a%25`),
            stand.rest(PLAIN, `staff?or=${encodeURIComponent(`(${path}.like.a%)`)}`),
            stand.rest(PLAIN, `staff/aggregate?select=${encodeURIComponent(JSON.stringify([{ fn: "count", where: filter }]))}`),
            stand.rest(PLAIN, "staff/bulk", "PATCH", { where: filter, data: { name: "hit" } })
        ]);
        expect(answers.map(answer => answer.status)).toEqual([400, 400, 400, 400, 400, 400]);
        expect(answers[0].body.error?.code).toBe(code);
        expect(await stand.rows("SELECT id FROM staff WHERE name = 'hit'")).toEqual([]);
    });
});

it("refuses the same spellings at the driver's own check, which the socket uses", () => {
    const served = stand.registry.tableAt("staff");
    if (!served) throw new Error("staff is not served");
    for (const path of spellings("pay", "salary")) {
        expect(() => assertReadRequestReadable({ filter: { [path]: ["like", "9%"] } }, served, { roles: ["user"] }, stand.registry))
            .toThrow(/not readable/);
    }
});

it("still answers every spelling of a path the caller may read", async () => {
    for (const path of spellings("data", "token")) {
        const answer = await stand.rest(PLAIN, `staff?${where({ [path]: ["like", "a%"] })}`);
        expect(answer.body.data?.map(row => row.id)).toEqual([1]);
    }
    const allowed = await stand.rest(ADMIN, `staff?${where({ "pay ->salary": ["==", "90"] })}`);
    expect(allowed.body.data?.map(row => row.id)).toEqual([1]);
});
