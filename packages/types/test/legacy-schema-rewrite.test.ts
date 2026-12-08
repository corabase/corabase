/**
 * The pre-0.40 `rebase.<name>` → `cora.<name>` rewrite applied to app SQL,
 * rule SQL and backend/sql files.
 *
 * `rebase.` is only a schema qualifier when nothing in the statement binds
 * `rebase` as a relation: an app table or an alias called `rebase` qualifies
 * its own columns, and rewriting those produced "missing FROM-clause entry for
 * table cora". And a dollar-quoted literal nested in a function body is a
 * literal: an apostrophe inside it must not swallow the rest of the file.
 */
import {
    inCurrentSchema,
    legacySchemaReferences,
    rewriteLegacyRlsFunctions,
    rewriteLegacySchemaReferences
} from "../src/types/rls-functions";

describe("a table or alias named rebase is the app's own", () => {
    it("leaves the columns of a table named rebase alone", () => {
        const sql = "SELECT rebase.id FROM public.rebase WHERE rebase.done = false";
        expect(inCurrentSchema(sql)).toBe(sql);
        expect(rewriteLegacySchemaReferences("SELECT rebase.id FROM rebase")).toBe("SELECT rebase.id FROM rebase");
    });

    it("leaves the columns of an alias named rebase alone", () => {
        const sql = "SELECT rebase.id FROM things rebase WHERE rebase.owner = 1";
        expect(rewriteLegacySchemaReferences(sql)).toBe(sql);
        expect(rewriteLegacySchemaReferences("SELECT rebase.id FROM things AS rebase JOIN x ON x.id = rebase.x_id"))
            .toBe("SELECT rebase.id FROM things AS rebase JOIN x ON x.id = rebase.x_id");
        expect(legacySchemaReferences(sql)).toEqual([]);
    });

    it("still moves a helper call under such an alias: `rebase.uid()` can only be the schema's function", () => {
        expect(rewriteLegacyRlsFunctions("EXISTS (SELECT 1 FROM memberships rebase WHERE rebase.user_id = rebase.uid())"))
            .toBe("EXISTS (SELECT 1 FROM memberships rebase WHERE rebase.user_id = cora.uid())");
    });

    it("decides per statement", () => {
        expect(rewriteLegacySchemaReferences("SELECT rebase.id FROM things rebase; SELECT * FROM rebase.team_members"))
            .toBe("SELECT rebase.id FROM things rebase; SELECT * FROM cora.team_members");
    });

    it("still rewrites the schema everywhere nothing binds it", () => {
        expect(rewriteLegacySchemaReferences("SELECT * FROM rebase.team_members t WHERE t.user_id = rebase.uid()"))
            .toBe("SELECT * FROM cora.team_members t WHERE t.user_id = cora.uid()");
        expect(rewriteLegacySchemaReferences("UPDATE rebase.users SET x = 1")).toBe("UPDATE cora.users SET x = 1");
        expect(rewriteLegacySchemaReferences("INSERT INTO rebase.users (id) VALUES (1)")).toBe("INSERT INTO cora.users (id) VALUES (1)");
        expect(rewriteLegacySchemaReferences("SELECT u.id FROM rebase.users u JOIN \"rebase\".roles r ON r.id = u.role"))
            .toBe("SELECT u.id FROM cora.users u JOIN \"cora\".roles r ON r.id = u.role");
    });

    it("warns about a statement it left alone because of the binding", () => {
        const warnings: string[] = [];
        const sql = "SELECT rebase.id FROM things rebase WHERE rebase.owner = 42";
        expect(inCurrentSchema(sql, m => warnings.push(m))).toBe(sql);
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain("rebase.id");
    });
});

describe("dollar quotes nested in a function body", () => {
    it("keeps rewriting after a nested dollar-quoted literal that holds an apostrophe", () => {
        const sql = "CREATE FUNCTION helper() RETURNS text LANGUAGE sql AS $$ SELECT format($f$%s's row$f$, rebase.uid()) $$; "
            + "GRANT EXECUTE ON FUNCTION rebase.helper() TO cora_user;";
        expect(rewriteLegacySchemaReferences(sql)).toBe(
            "CREATE FUNCTION helper() RETURNS text LANGUAGE sql AS $$ SELECT format($f$%s's row$f$, cora.uid()) $$; "
            + "GRANT EXECUTE ON FUNCTION cora.helper() TO cora_user;"
        );
    });

    it("still reads a function body as code and its single-quoted literals as literals", () => {
        expect(rewriteLegacySchemaReferences("DO $body$ BEGIN PERFORM rebase.uid(); RAISE NOTICE 'api.rebase.pro'; END $body$"))
            .toBe("DO $body$ BEGIN PERFORM cora.uid(); RAISE NOTICE 'api.rebase.pro'; END $body$");
    });

    it("does not read a positional parameter or an identifier holding `$` as a dollar quote", () => {
        expect(rewriteLegacySchemaReferences("SELECT a$b$c, $1 FROM rebase.t WHERE x = $2 AND y = rebase.uid()"))
            .toBe("SELECT a$b$c, $1 FROM cora.t WHERE x = $2 AND y = cora.uid()");
    });
});
