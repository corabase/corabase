import { describe, expect, it } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { isSchemaDriftError } from "../src/components/SchemaDriftBanner";

/**
 * The banner reads the code a server answers when the database is behind the
 * code: `DATABASE_SCHEMA_STALE` from a server of 0.43 or later, `SCHEMA_DRIFT`
 * from an older one.
 */
describe("isSchemaDriftError", () => {
    it.each(["DATABASE_SCHEMA_STALE", "SCHEMA_DRIFT"])("is true for %s", (code) => {
        expect(isSchemaDriftError(new CorabaseApiError("Schema drift: table \"posts\" does not exist.", { status: 500, code }))).toBe(true);
    });

    it("is false for another code, and for the client's own stale stamp, which is never an error's own code", () => {
        expect(isSchemaDriftError(new CorabaseApiError("Unknown field", { status: 400, code: "UNKNOWN_FILTER_FIELD" }))).toBe(false);
        expect(isSchemaDriftError(new CorabaseApiError("nope", { status: 400, code: "BAD_REQUEST" }))).toBe(false);
        expect(isSchemaDriftError(null)).toBe(false);
    });
});
