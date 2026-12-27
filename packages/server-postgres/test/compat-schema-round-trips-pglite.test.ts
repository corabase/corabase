/**
 * Every boot brings the `rebase` compatibility schema in step with `cora`,
 * three times over, and nearly always finds nothing to do. What that costs is
 * the distance to the database times the number of statements, so the number
 * may not grow with the tables and functions there are: it asked twice per
 * table and once per function, some 150 statements on a moved database.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";

import { moveLegacySchema, syncCompatSchema } from "../src/schema/legacy-schema";

const open: PGlite[] = [];
afterEach(async () => {
    await Promise.all(open.splice(0).map(db => db.close()));
});

/** A database moved from `rebase` to `cora`, holding `count` tables and as many functions beside `schema_meta`. */
async function movedDatabase(count: number) {
    const pglite = new PGlite();
    open.push(pglite);
    const numbers = Array.from({ length: count }, (_, i) => i);
    await pglite.exec(`
        CREATE ROLE reader; CREATE ROLE "Odd Role";
        CREATE SCHEMA rebase;
        CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
        ${numbers.map(i => `CREATE TABLE rebase.t${i} (id int PRIMARY KEY); GRANT SELECT ON rebase.t${i} TO reader;`).join("\n")}
        ${numbers.map(i => `CREATE FUNCTION rebase.f${i}(p_a int) RETURNS int LANGUAGE sql AS 'SELECT p_a + ${i}';`).join("\n")}
        CREATE FUNCTION rebase.f0(p_a text) RETURNS text LANGUAGE sql AS 'SELECT p_a';
    `);
    const statements: string[] = [];
    const run = async (text: string) => {
        statements.push(text);
        return (await pglite.query<Record<string, unknown>>(text)).rows;
    };
    await moveLegacySchema(run, { authSchemaVersion: 3 });
    /** One sync, and the statements it took. */
    const sync = async (): Promise<string[]> => {
        statements.length = 0;
        await syncCompatSchema(run);
        return [...statements];
    };
    await sync();
    const value = async (text: string) => Object.values((await pglite.query<Record<string, unknown>>(text)).rows[0])[0];
    return { pglite, sync, value };
}

const changes = (statements: string[]) => statements.filter(text => /^\s*(CREATE|DROP|ALTER|GRANT|REVOKE|COMMENT)\b/.test(text));

describe("the compatibility schema, when nothing changed", () => {
    it("is checked in as many statements whatever number of tables and functions there is", async () => {
        const small = await movedDatabase(1);
        const large = await movedDatabase(12);
        const [few, many] = [await small.sync(), await large.sync()];
        expect(changes(many)).toEqual([]);
        expect(many).toHaveLength(few.length);
    });
});

describe("the compatibility schema, when something changed", () => {
    it("gives a view the grants of its own table, and takes back what the table does not have", async () => {
        const { pglite, sync, value } = await movedDatabase(3);
        await pglite.exec(`
            GRANT INSERT, TRUNCATE ON cora.t1 TO "Odd Role";
            GRANT DELETE ON rebase.t2 TO "Odd Role";
            GRANT SELECT ON cora.t0 TO PUBLIC;
        `);

        const made = changes(await sync());

        expect(made.filter(text => /"?t[012]"?\b/.test(text)).length).toBe(made.length);
        const may = (view: string, right: string) => value(`SELECT has_table_privilege('Odd Role', 'rebase.${view}', '${right}')`);
        expect(await may("t1", "INSERT")).toBe(true);
        expect(await may("t1", "TRUNCATE")).toBe(false);
        expect(await may("t0", "SELECT")).toBe(true);
        expect(await may("t2", "DELETE")).toBe(false);
        expect(await value("SELECT has_table_privilege('reader', 'rebase.t2', 'SELECT')")).toBe(true);
        expect(changes(await sync())).toEqual([]);
    });

    it("mirrors the overload that changed, the function that is new and the parameter that was renamed, and no other", async () => {
        const { pglite, sync, value } = await movedDatabase(3);
        const oidOf = (signature: string) => value(`SELECT '${signature}'::regprocedure::oid::text`);
        const kept = await oidOf("rebase.f0(int)");
        await pglite.exec(`
            CREATE OR REPLACE FUNCTION cora.f0(p_a text) RETURNS text LANGUAGE sql AS 'SELECT upper(p_a)';
            CREATE FUNCTION cora.fresh(p_a int) RETURNS int LANGUAGE sql AS 'SELECT 7';
            DROP FUNCTION cora.f1(int);
            CREATE FUNCTION cora.f1(p_b int) RETURNS int LANGUAGE sql AS 'SELECT p_b * 100';
            DROP FUNCTION cora.f2(int);
        `);

        await sync();

        expect(await value("SELECT rebase.f0('a'::text)")).toBe("A");
        expect(await value("SELECT rebase.f0(1)")).toBe(1);
        expect(await oidOf("rebase.f0(int)")).toBe(kept);
        expect(await value("SELECT rebase.fresh(1)")).toBe(7);
        expect(await value("SELECT rebase.f1(p_b => 2)")).toBe(200);
        expect(await value("SELECT to_regprocedure('rebase.f2(int)') IS NULL")).toBe(true);
        expect(changes(await sync())).toEqual([]);
    });
});
