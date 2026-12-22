/**
 * An operator or a value a column's type has no answer for is the caller's
 * mistake: a 400 that says so, not the database's error passed on as a 500.
 */
import { col, defineTable, type WhereFilterOp } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const things = defineTable("operand_things", {
    columns: {
        id: col.integer().primaryKey(), name: col.text(), n: col.integer(), code: col.uuid(), day: col.date(),
        flag: col.boolean(), props: col.jsonb(), tags: col.text().array(), sizes: col.integer().array()
    },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([things], `
        INSERT INTO operand_things (id, name, n, code, day, flag, props, tags, sizes) VALUES
            (1, 'a', 1, 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', '2026-01-01', true, '{"score":"1.5"}', '{a,b}', '{1,2}'),
            (2, 'b', 2, NULL, NULL, NULL, '{"score":"1-5"}', '{b}', '{2}'),
            (3, 'c', 3, NULL, NULL, NULL, '["a","b"]', NULL, NULL);
    `);
}, 300_000);
afterAll(async () => { await stand?.close(); });

const find = async (column: string, op: WhereFilterOp, value: unknown) => {
    const page = await (await stand.sdk(ADMIN)).table("operand_things").find({ where: { [column]: [op, value] }, orderBy: ["id", "asc"] });
    return page.data.map(row => row.id);
};

describe("a sum over a JSON path", () => {
    it("leaves out a value that is not a number", async () => {
        const table = (await stand.sdk(ADMIN)).table("operand_things");
        expect(await table.aggregate({ select: [{ fn: "sum", field: "props->>score", as: "total" }] })).toEqual([{ total: 1.5 }]);
    });
});
