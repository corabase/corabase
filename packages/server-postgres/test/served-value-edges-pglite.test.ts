/**
 * The far ends of what a column holds are served as the value they are, and a
 * listing sorted by them goes through every row once: years before 100 and
 * after 9999, a date no four digits spell, infinity, NaN.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const marks = defineTable("marks", {
    columns: {
        id: col.integer().primaryKey(), at: col.timestamp({ withTimezone: true }), day: col.date(),
        price: col.numeric(), ratio: col.doublePrecision()
    },
    rls: "admin-only"
});

/** As stored, and `at` as served where RFC 3339 can spell it. */
const AT: [stored: string, served?: string][] = [
    ["0001-01-01T00:00:00Z", "0001-01-01T00:00:00.000Z"], ["0050-06-01T12:00:00.5Z", "0050-06-01T12:00:00.500Z"],
    ["0099-12-31T23:59:59Z", "0099-12-31T23:59:59.000Z"], ["1850-06-01T00:00:00Z", "1850-06-01T00:00:00.000Z"],
    ["2026-01-02T03:04:05.123456Z", "2026-01-02T03:04:05.123Z"], ["9999-12-31T23:59:59Z", "9999-12-31T23:59:59.000Z"],
    ["10000-01-01T00:00:00Z"], ["0044-03-15 00:00:00+00 BC"], ["infinity"], ["-infinity"]
];
const DAYS = ["0001-01-01", "0044-03-15 BC", "0050-01-01", "1999-12-31", "9999-12-31", "10000-01-01", "20240-01-01", "infinity", "-infinity", null];
const NUMBERS = ["NaN", "NaN", "1", "2", "3", "NaN", null, "-1", "Infinity", "-Infinity"];

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([marks], "SET TIME ZONE 'Europe/Madrid'");
    for (let i = 0; i < AT.length * 2; i++) {
        await s.db.query("INSERT INTO marks VALUES ($1, $2::text::timestamptz, $3::text::date, $4::text::numeric, $4::text::float8)",
            [i, AT[i >> 1][0], DAYS[i >> 1], NUMBERS[i >> 1]]);
    }
});
afterAll(() => s.close());

describe("values at the ends of a type", () => {
    it("are served as the instant, or the day, the column holds", async () => {
        const { body } = await s.rest(ADMIN, "marks?orderBy=id:asc");
        const stored = await s.rows("SELECT at::text, day::text FROM marks ORDER BY id");
        expect(body.data?.map(row => row.day)).toEqual(stored.map(row => row.day));
        expect(body.data?.map(row => row.at)).toEqual(stored.map((row, i) => AT[i >> 1][1] ?? row.at));
    });

    it("are found by the value served", async () => {
        const { body } = await s.rest(ADMIN, "marks?orderBy=id:asc");
        for (const row of body.data ?? []) for (const key of ["at", "day"]) {
            if (row[key] === null || row.id === 8 || row.id === 9) continue;
            const found = await s.rest(ADMIN, `marks?${key}=eq.${encodeURIComponent(String(row[key]))}`);
            expect([key, row[key], found.body.data?.map(match => match.id)]).toEqual([key, row[key], expect.arrayContaining([row.id])]);
        }
    });

    it.each(["at", "day", "price", "ratio"].flatMap(key => ["asc", "desc"].map(direction => [key, direction])))("are walked once each, sorted by %s %s", async (key, direction) => {
        const seen: unknown[] = [];
        let after = "";
        for (let page = 0; page < 30; page++) {
            const { status, body } = await s.rest(ADMIN, `marks?orderBy=${key}:${direction}&limit=1&count=none${after}`);
            expect([status, body.error]).toEqual([200, undefined]);
            seen.push(...(body.data ?? []).map(row => row.id));
            if (!body.meta?.nextCursor) break;
            after = `&after=${encodeURIComponent(body.meta.nextCursor)}`;
        }
        expect(seen).toEqual((await s.rows(`SELECT id FROM marks ORDER BY ${key} ${direction}, id DESC`)).map(row => row.id));
    });
});
