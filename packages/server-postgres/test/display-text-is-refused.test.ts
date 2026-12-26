/**
 * A date the database spelled for people is not served.
 *
 * Every connection is told to spell dates as ISO 8601. SQL of the application's
 * own can still say otherwise in the middle of a request, and `03/02/2026` is
 * then a day in March or in February: the read fails and says so, where it
 * served the text, or an instant made from a guess at it.
 */
import { describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand } from "./helpers/pglite-tables-stand";
import { rfc3339Instant, withInstantsAsRfc3339 } from "../src/utils/result-rows";

const REFUSED = { statusCode: 500, message: expect.stringContaining("DateStyle") };
const refusal = (read: () => unknown): unknown => {
    try {
        return read();
    } catch (error) {
        return error;
    }
};

describe("an instant", () => {
    it.each(["02.01.2026 03:04:05.123 GMT", "02/01/2026 03:04:05 CET", "Fri Jan 02 03:04:05 2026 GMT", "Fri 02 Jan 03:04:05 2026 GMT", "02.01.0044 03:04:05 GMT BC"])("is not guessed from %s", (text) => {
        expect(refusal(() => rfc3339Instant(text))).toMatchObject(REFUSED);
        expect(refusal(() => withInstantsAsRfc3339({ fields: [{ name: "at", dataTypeID: 1184 }] }, [{ at: text }]))).toMatchObject(REFUSED);
    });

    it.each([
        ["2026-01-02 03:04:05.5+00", "2026-01-02T03:04:05.500Z"], ["2026-01-02T03:04:05Z", "2026-01-02T03:04:05.000Z"],
        ["infinity", "infinity"], ["-infinity", "-infinity"], ["0044-03-15 12:00:00+00 BC", "0044-03-15 12:00:00+00 BC"], ["", ""], ["***", "***"]
    ])("is served from %s", (text, served) => {
        expect(rfc3339Instant(text)).toBe(served);
    });
});

it.each(["German, DMY", "SQL, DMY", "SQL, MDY", "Postgres, MDY"])("a read after the session was told %s fails rather than turn the day round", async (style) => {
    const s = await pgliteStand([defineTable("days", { columns: { id: col.integer().primaryKey(), day: col.date() }, rls: "admin-only" })], "INSERT INTO days VALUES (1, '2026-02-03')");
    try {
        expect((await s.rest(ADMIN, "days/1", "GET")).body).toMatchObject({ day: "2026-02-03" });
        await s.rows(`SET DateStyle = '${style}'`);
        const { status, body } = await s.rest(ADMIN, "days/1", "GET");
        expect({ status, day: body.day }).toEqual({ status: 500, day: undefined });
    } finally {
        await s.close();
    }
});
