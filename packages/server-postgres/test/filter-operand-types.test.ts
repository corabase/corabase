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

describe("an array operator on a column that holds no array", () => {
    it.each(["name", "n", "code", "day", "flag"].flatMap(column =>
        (["array-contains", "array-contains-any", "array-contains-all", "array-contained-by"] as const).map(op => [column, op] as const)
    ))("%s %s is refused by name", async (column, op) => {
        await expect(find(column, op, op === "array-contains" ? "a" : ["a"])).rejects.toMatchObject({
            statusCode: 400, code: "INVALID_FILTER_OPERATOR", message: expect.stringContaining(`'${column}'`)
        });
    });

    it("still answers on an array and on JSON", async () => {
        expect(await find("tags", "array-contains", "a")).toEqual([1]);
        expect(await find("sizes", "array-contains-any", [1, 9])).toEqual([1]);
        expect(await find("props", "array-contains", "a")).toEqual([3]);
        expect(await find("tags", "array-contained-by", ["b"])).toEqual([2]);
    });
});

describe("a value that is not an array, compared with an array column", () => {
    it.each([["tags", "==", "a"], ["tags", "!=", "a"], ["sizes", "==", 1], ["sizes", "!=", 1]] as const)("%s %s %s is refused", async (column, op, value) => {
        await expect(find(column, op, value)).rejects.toMatchObject({ statusCode: 400, code: "INVALID_FILTER_VALUE" });
    });

    it.each(["in", "not-in"] as const)("%s refuses a list of bare values", async (op) => {
        await expect(find("tags", op, ["a"])).rejects.toMatchObject({ statusCode: 400, code: "INVALID_FILTER_VALUE" });
    });

    it("answers a whole array, a list of arrays and a null test", async () => {
        expect(await find("tags", "==", ["a", "b"])).toEqual([1]);
        expect(await find("tags", "!=", ["a", "b"])).toEqual([2]);
        expect(await find("tags", "in", [["b"], ["x"]])).toEqual([2]);
        expect(await find("tags", "==", null)).toEqual([3]);
    });

    it("answers over HTTP with the same refusal", async () => {
        const { status, body } = await stand.rest(ADMIN, "operand_things?name=cs.a");
        expect({ status, code: body.error?.code }).toEqual({ status: 400, code: "INVALID_FILTER_OPERATOR" });
    });
});

describe("a sum over a JSON path", () => {
    it("leaves out a value that is not a number", async () => {
        const table = (await stand.sdk(ADMIN)).table("operand_things");
        expect(await table.aggregate({ select: [{ fn: "sum", field: "props->>score", as: "total" }] })).toEqual([{ total: 1.5 }]);
    });
});
