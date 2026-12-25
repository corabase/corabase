/**
 * An aggregate over a column's own values answers them as the rows do, and one
 * the column's type has no answer for is the caller's mistake.
 *
 * `groupBy=price` answered `"8.50"` beside rows saying `8.5`, and a
 * `timestamptz` came back as Postgres's text, which Safari's `Date` cannot
 * read. `sum(title)`, or `max` of a boolean, was a 500.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand, type Row } from "./helpers/pglite-tables-stand";

const things = defineTable("things", {
    columns: {
        id: col.integer().primaryKey(),
        title: col.text(),
        size: col.enum(["s", "l"]),
        price: col.numeric({ precision: 10, scale: 2 }),
        big: col.bigint({ mode: "number" }),
        ratio: col.doublePrecision(),
        at: col.timestamp({ withTimezone: true }),
        day: col.date(),
        clock: col.time(),
        ok: col.boolean(),
        meta: col.jsonb(),
        raw: col.json(),
        uid: col.uuid(),
        flags: col.text().array(),
        prices: col.numeric({ precision: 10, scale: 2 }).array(),
        moments: col.timestamp({ withTimezone: true }).array()
    },
    rls: "admin-only"
});

let s: PgliteStand;
let row: Row;
beforeAll(async () => {
    s = await pgliteStand([things], `
        INSERT INTO things VALUES (1, '007', 'l', 8.50, 12, 1.5, '2025-12-31 23:30:00.25+00', '2025-12-31', '03:04:05', true,
            '{"a": 1}', '{"a": 1}', '00000000-0000-0000-0000-000000000001', '{x}', '{2.50}', '{2025-12-31 23:30:00+00}');
    `);
    [row] = (await s.rest(ADMIN, "things")).body.data!;
}, 60_000);
afterAll(async () => { await s.close(); });

const aggregate = (query: string) => s.rest(ADMIN, `things/aggregate?${query}`);

describe("an aggregate over a column's own values", () => {
    it.each(["title", "size", "price", "big", "ratio", "at", "day", "clock", "ok", "meta", "uid", "flags", "prices", "moments"])(
        "answers a group by %s, its mode and its distinct values as the row spells them", async (field) => {
            const grouped = await aggregate(`select=count(),mode(${field}),distinct(${field})&groupBy=${field}`);
            expect(grouped.body.data).toEqual([{
                [field]: row[field], count: 1, [`mode_${field}`]: row[field], [`distinct_${field}`]: [row[field]]
            }]);
        });

    it.each(["title", "size", "price", "big", "ratio", "at", "day", "clock"])("answers min and max of %s as the row spells it", async (field) => {
        const { body } = await aggregate(`select=min(${field}),max(${field})`);
        expect(body.data).toEqual([{ [`min_${field}`]: row[field], [`max_${field}`]: row[field] }]);
    });

    it("answers the elements of an array as the row's array holds them", async () => {
        const { body } = await aggregate("select=count()&groupBy=unnest(prices)");
        expect(body.data).toEqual([{ unnest_prices: 2.5, count: 1 }]);
        const { body: moments } = await aggregate("select=count()&groupBy=unnest(moments)");
        expect(moments.data).toEqual([{ unnest_moments: "2025-12-31T23:30:00.000Z", count: 1 }]);
    });
});

describe("an aggregate the column's type has no answer for", () => {
    it.each([
        "sum(title)", "avg(title)", "sum(size)", "sum(ok)", "avg(at)", "sum(day)", "sum(meta)", "avg(uid)", "sum(flags)", "avg(prices)",
        "min(ok)", "max(ok)", "min(meta)", "max(raw)", "min(uid)",
        "mode(raw)", "distinct(raw)", "countDistinct(raw)"
    ])("refuses %s, naming the column and its type", async (select) => {
        const { status, body } = await aggregate(`select=${select}`);
        expect({ status, code: body.error?.code }).toEqual({ status: 400, code: "INVALID_AGGREGATE_SELECT" });
        expect(body.error?.message).toContain(`'${/\((\w+)\)/.exec(select)?.[1]}'`);
    });

    it("refuses a group by a json column", async () => {
        const { status, body } = await aggregate("select=count()&groupBy=raw");
        expect({ status, code: body.error?.code }).toEqual({ status: 400, code: "INVALID_AGGREGATE_GROUP" });
    });
});
