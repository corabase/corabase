/**
 * An update of many rows stores what an update of one row stores, and refuses
 * what it refuses, whatever length or precision the column is declared with.
 */
import { afterAll, beforeAll, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { PersistService } from "../src/services/PersistService";

const typed = (dataType: string) => col.custom<string>({ dataType });
const held = defineTable("held", {
    columns: {
        id: col.integer().primaryKey(),
        code: col.varchar({ length: 5 }), codes: col.varchar({ length: 5 }).array(),
        pin: col.char({ length: 3 }), pins: col.char({ length: 3 }).array(),
        price: col.numeric({ precision: 6, scale: 2 }), at: typed("timestamp(1)"), atZone: typed("timestamp(0) with time zone"),
        time: typed("time(0)"), flags: typed("bit(5)"), upTo: typed("bit varying(3)"),
        took: typed("interval(0)"), age: typed("interval year to month")
    },
    rls: "admin-only"
});
const stations = defineTable("stations", { columns: { id: col.char({ length: 3 }).primaryKey(), n: col.integer() }, rls: "admin-only" });

let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([held, stations], "INSERT INTO held (id) VALUES (1), (2), (3); INSERT INTO stations VALUES ('MAD', 0), ('BCN', 0)");
});
afterAll(() => s.close());

const stored = async (column: string) =>
    (await s.rows(`SELECT ${column}::text AS value FROM held ORDER BY id`)).map(row => row.value);

/** The code a write was refused with, `null` for one that was made. */
const outcome = (write: Promise<unknown>) => write.then(() => null, (error: { code?: string }) => error.code ?? String(error));

describe("an update of two rows", () => {
    it.each<[string, string, unknown, string | null]>([
        ["code", "code", "SUMMER-2026", "PG_22001"], ["code", "code", "abcde   ", null],
        ["codes", "codes", ["short", "too long"], "PG_22001"], ["codes", "codes", ["a", "abcde"], null],
        ["pin", "pin", "1234", "PG_22001"], ["pin", "pin", "1", null],
        ["pins", "pins", ["1234"], "PG_22001"], ["pins", "pins", ["12", "123"], null],
        ["price", "price", "1.005", null], ["price", "price", "99999", "PG_22003"],
        ["at", "at", "2026-01-01T10:00:00.456Z", null], ["atZone", "at_zone", "2026-01-01T10:00:00.600Z", null],
        ["time", "time", "10:00:00.6", null],
        ["flags", "flags", "101", "PG_22026"], ["flags", "flags", "1010101", "PG_22026"], ["flags", "flags", "10101", null],
        ["upTo", "up_to", "10101", "PG_22001"], ["upTo", "up_to", "101", null],
        ["took", "took", "1.6 seconds", null], ["age", "age", "1 year 2 months 3 days", null]
    ])("does with %s (%s) = %j what an update of one does", async (field, column, value, refusal) => {
        await s.db.exec(`UPDATE held SET ${column} = NULL`);
        // In process: over REST a text longer than its column does not get this far.
        const table = (await s.sdk(ADMIN)).table("held");
        const one = await outcome(table.update(3, { [field]: value }));
        const together = jest.spyOn(PersistService.prototype, "updateRows");
        const many = await outcome(table.updateMany([1, 2].map(id => ({ id, data: { [field]: value } }))));
        const wrote = together.mock.results.map(call => call.value);
        together.mockRestore();
        const values = await stored(column);

        expect({ one, many }).toEqual({ one: refusal, many: refusal });
        expect(values).toEqual([values[2], values[2], values[2]]);
        expect(values[2] === null).toBe(refusal !== null);
        // In the one statement, not row by row after it failed. A bit string is
        // read from the catalogue as text, which no assignment turns into bits.
        if (!refusal && field !== "flags" && field !== "upTo") {
            expect(await Promise.all(wrote)).toEqual([[expect.anything(), expect.anything()]]);
        }
    });

    it("finds its rows by a key declared with a length", async () => {
        const many = await s.rest(ADMIN, "stations/bulk", "PATCH", { updates: [{ id: "MAD", data: { n: 1 } }, { id: "BCN", data: { n: 2 } }] });
        expect([many.status, many.body.error]).toEqual([200, undefined]);
        expect(await s.rows("SELECT id, n FROM stations ORDER BY id")).toEqual([{ id: "BCN", n: 2 }, { id: "MAD", n: 1 }]);
    });
});

describe("an update of many rows, by someone who owns most of the table", () => {
    it("looks its rows up in one list, not id by id for each row it reads", async () => {
        const sent: string[] = [];
        const query = jest.spyOn(s.db, "query").mockImplementation(async function (this: typeof s.db, ...args) {
            sent.push(args[0]);
            return Object.getPrototypeOf(s.db).query.apply(s.db, args);
        });
        const many = await s.rest(ADMIN, "held/bulk", "PATCH", { updates: [3, 1, 2].map(id => ({ id, data: { code: `c${id}` } })) });
        query.mockRestore();

        expect(many.status).toBe(200);
        expect(await stored("code")).toEqual(["c1", "c2", "c3"]);
        const locking = sent.find(statement => /for no key update/i.test(statement));
        expect(locking).toMatch(/"held"\."id" in \(\$\d+, \$\d+, \$\d+\)/);
        expect(locking).not.toMatch(/ or /);
    });
});
