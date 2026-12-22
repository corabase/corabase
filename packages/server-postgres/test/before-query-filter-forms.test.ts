/**
 * A `beforeQuery` filter the server cannot read refuses the read.
 *
 * A hook states a scope as `[op, value]`. One in a bare form — `{ tenant: "t1" }`,
 * from plain JavaScript or a value of a wider type — names no condition, and a
 * scope with no condition serves the whole table.
 */
import { col, defineTable, type FilterValues, type LogicalCondition } from "@corabase/types";

import { pgliteStand, PLAIN, type PgliteStand } from "./helpers/pglite-tables-stand";

let scope: unknown;
let group: LogicalCondition | undefined;

const docs = defineTable("form_docs", {
    columns: { id: col.integer().primaryKey(), tenant: col.text() },
    hooks: { beforeQuery: () => group ? { logical: group } : { filter: parsed(scope) } },
    rls: "admin-only"
});

/** What a hook written in plain JavaScript hands over: typed as a filter, whatever it holds. */
function parsed(value: unknown): FilterValues<string> {
    return JSON.parse(JSON.stringify(value));
}

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([docs], "INSERT INTO form_docs (id, tenant) VALUES (1, 't1'), (2, 't2')");
}, 300_000);
afterAll(async () => { await stand?.close(); });

describe("the filter a beforeQuery hook returns", () => {
    it.each([
        ["a bare value", { tenant: "t1" }],
        ["a null", { tenant: null }],
        ["an empty list", { tenant: [] }],
        ["one bare entry beside a good one", { id: [">", 0], tenant: "t1" }]
    ])("refuses the read for %s, naming the table, the field and the form", async (_label, filter) => {
        scope = filter;
        const data = await stand.sdk(PLAIN);
        const read = data.table("form_docs").find();
        await expect(read).rejects.toThrow(/form_docs/);
        await expect(read).rejects.toThrow(/tenant/);
        await expect(read).rejects.toThrow(/\["==", value\]/);
        const { status } = await stand.rest(PLAIN, "form_docs");
        expect(status).toBe(500);
    });

    it("refuses a group of no conditions, at any depth", async () => {
        const inside = { column: "id", operator: ">" as const, value: 0 };
        try {
            for (const empty of [{ type: "or" as const, conditions: [] }, { type: "and" as const, conditions: [inside, { type: "or" as const, conditions: [] }] }]) {
                group = empty;
                await expect((await stand.sdk(PLAIN)).table("form_docs").find()).rejects.toThrow(/empty `or` group/);
            }
            group = { type: "or", conditions: [inside] };
            expect((await (await stand.sdk(PLAIN)).table("form_docs").find()).data).toHaveLength(2);
        } finally {
            group = undefined;
        }
    });

    it.each([
        ["one condition", { tenant: ["==", "t1"] }, [1]],
        ["a list of them", { id: [[">", 0], ["<", 2]] }, [1]],
        ["one that matches every row", { tenant: ["not-in", []] }, [2, 1]]
    ])("applies %s", async (_label, filter, expected) => {
        scope = filter;
        const { body } = await stand.rest(PLAIN, "form_docs");
        expect(body.data?.map(row => row.id)).toEqual(expected);
    });
});
