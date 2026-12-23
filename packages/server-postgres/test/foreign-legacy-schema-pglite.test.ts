/**
 * Before 0.40 Corabase's schema was called `rebase`, and a push or a boot moves
 * it to `cora`. Another application may have a schema of that name too: it is
 * moved, or complained about, only when something in it is Corabase's.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { logger } from "@corabase/server";
import { prepareCoraSchema } from "../src/schema/cora-schema-boot";
import { cliRlsSettings } from "../src/security/rls-settings";
import { readCoraSchemaState, revertCoraSchema, syncCompatSchema } from "../src/schema/legacy-schema";

let pg: PGlite;
const run = async (text: string) => (await pg.query<Record<string, unknown>>(text)).rows;
const inRebase = async () => (await run(`
    SELECT relkind::text || ' ' || relname AS name FROM pg_class WHERE relnamespace = to_regnamespace('rebase')
    UNION ALL SELECT 'f ' || proname || ' ' || prosrc FROM pg_proc WHERE pronamespace = to_regnamespace('rebase') ORDER BY 1`)).map(row => row.name);

/** An application's own, with names Corabase uses too. */
const THEIRS = `
    CREATE SCHEMA rebase;
    CREATE TABLE rebase.projects (id int PRIMARY KEY);
    CREATE TABLE rebase.users (id uuid PRIMARY KEY, email text);
    CREATE TABLE rebase.jobs (id int); CREATE TABLE rebase.branches (id int, name text);
    CREATE FUNCTION rebase.uid() RETURNS uuid LANGUAGE sql AS 'SELECT NULL::uuid';`;

beforeEach(async () => { pg = new PGlite(); });
afterEach(async () => pg.close());

describe("a `rebase` schema nothing of Corabase's is in", () => {
    const rls = cliRlsSettings(undefined, {});

    it("is left as it is, and the database beside it is a fresh one", async () => {
        await pg.exec(THEIRS);
        const before = await inRebase();
        expect(await readCoraSchemaState(run)).toEqual({ state: "fresh", compat: false, foreign: true });
        await prepareCoraSchema(pg, { provision: true, rls });
        await prepareCoraSchema(pg, { provision: false, rls });

        // As the boot goes on: `cora` with a function, then the compatibility schema.
        await pg.exec("CREATE SCHEMA cora; CREATE FUNCTION cora.uid() RETURNS text LANGUAGE sql AS 'SELECT NULL::text'");
        expect(await readCoraSchemaState(run)).toEqual({ state: "current", compat: false, foreign: true });
        await prepareCoraSchema(pg, { provision: true, rls });
        await syncCompatSchema(run);
        expect(await inRebase()).toEqual(before);
        expect(await run("SELECT obj_description(to_regnamespace('rebase'), 'pg_namespace') AS note")).toEqual([{ note: null }]);
        expect(await revertCoraSchema(run)).toMatchObject({ reverted: false });
    });

    it("is said to be taken for another's while `cora` is made beside it, with the way to claim it", async () => {
        const warned = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        try {
            await pg.exec(THEIRS);
            await prepareCoraSchema(pg, { provision: true, rls });
            await prepareCoraSchema(pg, { provision: false, rls });
            expect(warned).toHaveBeenCalledTimes(2);
            expect(warned.mock.calls[0][0]).toMatch(/taken for another application's.*ALTER SCHEMA rebase RENAME TO cora/s);
            await pg.exec("CREATE SCHEMA cora");
            await prepareCoraSchema(pg, { provision: true, rls });
            expect(warned).toHaveBeenCalledTimes(2);
        } finally {
            warned.mockRestore();
        }
    });

    it("is left alone when it is empty", async () => {
        await pg.exec("CREATE SCHEMA rebase");
        expect(await readCoraSchemaState(run)).toEqual({ state: "fresh", compat: false, foreign: true });
    });
});

it.each([
    ["the auth tables of 0.10", "CREATE TABLE rebase.users (id text); CREATE TABLE rebase.user_identities (id text)"],
    ["the users alone, as a restore of one table leaves it", "CREATE TABLE rebase.users (id text, email text, password_hash text, is_anonymous boolean)"],
    ...["table_meta", "storage_policies", "mcp_confirmations", "oauth_clients"].map(name => [name, `CREATE TABLE rebase.${name} (id text)`]),
    ["the schema stamp", "CREATE TABLE rebase.schema_meta (key text)"],
    ["Atlas's revisions", "CREATE TABLE rebase.atlas_schema_revisions (version text)"],
    ["the branch registry", "CREATE TABLE rebase.branches (name text, db_name text, parent_db text)"],
    ["the helpers", "CREATE FUNCTION rebase.uid() RETURNS text LANGUAGE sql AS $$ SELECT NULLIF(current_setting('app.uid', true), '') $$"],
    ["the change trigger", "CREATE FUNCTION rebase.rebase_cdc_notify() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$"]
])("one with %s is Corabase's, and moves", async (_what, sql) => {
    await pg.exec(`CREATE SCHEMA rebase; ${sql}`);
    expect(await readCoraSchemaState(run)).toEqual({ state: "legacy", compat: false, foreign: false });
    await pg.exec("CREATE SCHEMA cora");
    expect((await readCoraSchemaState(run)).state).toBe("conflict");
});
