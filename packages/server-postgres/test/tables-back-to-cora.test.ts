import { describe, expect, it } from "@jest/globals";
import { requalify } from "../src/schema/tables-back-to-cora";

/**
 * The rewrite of a function body after its tables came back from `corabase`
 * to `cora`. The move itself, against a real database, is in
 * `e2e/tables-back-to-cora-e2e.test.ts`.
 */
describe("requalify", () => {
    const names = new Set(["users", "schema_meta", "Mixed Case"]);

    it("writes cora.<name> for a moved object, bare or quoted, whatever the spacing", () => {
        expect(requalify("SELECT 1 FROM corabase.users u", names)).toBe("SELECT 1 FROM cora.users u");
        expect(requalify("SELECT 1 FROM \"corabase\".\"users\"", names)).toBe("SELECT 1 FROM cora.\"users\"");
        expect(requalify("UPDATE corabase . schema_meta SET value = '3'", names)).toBe("UPDATE cora . schema_meta SET value = '3'");
        expect(requalify("SELECT * FROM corabase.USERS", names)).toBe("SELECT * FROM cora.USERS");
        expect(requalify("SELECT * FROM corabase.\"Mixed Case\"", names)).toBe("SELECT * FROM cora.\"Mixed Case\"");
        expect(requalify("corabase.users", names)).toBe("cora.users");
    });

    it("rewrites every occurrence", () => {
        expect(requalify("SELECT (SELECT count(*) FROM corabase.users), (SELECT value FROM corabase.schema_meta)", names))
            .toBe("SELECT (SELECT count(*) FROM cora.users), (SELECT value FROM cora.schema_meta)");
    });

    it("leaves a name that did not move, and a longer identifier ending in corabase", () => {
        expect(requalify("SELECT * FROM corabase.something_else", names)).toBe("SELECT * FROM corabase.something_else");
        expect(requalify("SELECT * FROM mycorabase.users", names)).toBe("SELECT * FROM mycorabase.users");
        expect(requalify("SELECT * FROM x.corabase.users", names)).toBe("SELECT * FROM x.corabase.users");
        expect(requalify("SELECT * FROM corabase.\"Users\"", names)).toBe("SELECT * FROM corabase.\"Users\"");
        expect(requalify("SELECT cora.uid() FROM cora.users", names)).toBe("SELECT cora.uid() FROM cora.users");
    });
});
