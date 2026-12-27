import { describe, expect, it } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import type { Properties } from "@corabase/cms-types";
import { refusalReason } from "../../src/util/error_reason";
import { inEnglish } from "../../src/util/in_english";

const properties: Properties = { email: { type: "string", name: "E-mail" }, sku: { type: "string" } };
const SAID = "Cannot complete operation: a unique constraint (customers_email_key) was violated in \"customers\".";

const refused = (...violations: object[]) => new CorabaseApiError(SAID, { status: 409, code: "PG_23505", details: { violations } });

describe("what a refused write says to the person", () => {

    it("names the field whose value another record has, not the constraint", () => {
        expect(refusalReason(refused({ field: "email", code: "23505" }), properties, inEnglish))
            .toBe("E-mail must be unique: another record already has this value");
    });

    it("reads a field without a name of its own", () => {
        expect(refusalReason(refused({ field: "sku", code: "23505" }), properties, inEnglish)).toMatch(/^Sku must be unique/i);
        expect(refusalReason(refused({ field: "stock_code", code: "23505" }), undefined, inEnglish)).toMatch(/^Stock Code must be unique/i);
    });

    it("leaves every other refusal in the server's words", () => {
        expect(refusalReason(refused(), properties, inEnglish)).toBe(SAID);
        // Unique together: neither of the two has to be the one to change.
        expect(refusalReason(refused({ field: "email", code: "23505" }, { field: "sku", code: "23505" }), properties, inEnglish)).toBe(SAID);
        expect(refusalReason(refused({ field: "email", code: "23503" }), properties, inEnglish)).toBe(SAID);
        expect(refusalReason(new Error("Nope"), properties, inEnglish)).toBe("Nope");
    });
});
