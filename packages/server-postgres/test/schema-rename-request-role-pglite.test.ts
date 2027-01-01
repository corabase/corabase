import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";

/**
 * `cora db schema-rename` is the documented move for a deployment whose
 * servers do not provision (`CORABASE_PROVISION=false`). It moved the schema
 * and left the request role where it was: `cora_user` never created, or
 * created by the admin SQL it prints with no grant, and no provisioning boot
 * ever coming to copy `rebase_user`'s. Every signed-in request then failed.
 * The move now carries the role along as the provisioning boot does: every
 * grant `rebase_user` holds in this database copied to `cora_user`, in any
 * schema, `rebase_user` left as it was for processes of the previous release.
 */

let pglite: PGlite | undefined;

jest.mock("../src/cli-helpers", () => ({
    withAppClient: async (_url: string, step: (client: { query: (text: string) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
        if (!pglite) throw new Error("no database in this test");
        const db = pglite;
        return step({ query: async (text: string) => db.query(text) });
    },
    closeAppClients: async () => undefined
}));

// Imported after the mock, so the command's dynamic import of cli-helpers gets it.
import { schemaRenameCommand } from "../src/schema-rename-cli";

const ENV_KEYS = ["DATABASE_URL", "CORABASE_RLS_REQUEST_ROLE", "REBASE_RLS_REQUEST_ROLE"] as const;
const savedEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

beforeEach(() => {
    for (const key of ENV_KEYS) {
        savedEnv[key] = process.env[key];
        delete process.env[key];
    }
    process.env.DATABASE_URL = "postgres://localhost:1/app";
    process.exitCode = undefined;
});

afterEach(async () => {
    for (const key of ENV_KEYS) {
        if (savedEnv[key] === undefined) delete process.env[key];
        else process.env[key] = savedEnv[key];
    }
    process.exitCode = undefined;
    await pglite?.close();
    pglite = undefined;
});

/** A database 0.39 provisioned: the `rebase` schema, requests as `rebase_user`, a grant outside `public`. */
const LEGACY_039 = `
    CREATE SCHEMA rebase;
    CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
    CREATE TABLE rebase.users (id int PRIMARY KEY, email text);
    CREATE TABLE public.songs (id int PRIMARY KEY, title text);
    INSERT INTO public.songs VALUES (1, 'a'), (2, 'b');
    CREATE SCHEMA app;
    CREATE TABLE app.notes (id int PRIMARY KEY);
    CREATE ROLE rebase_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
    GRANT USAGE ON SCHEMA public, app, rebase TO rebase_user;
    GRANT SELECT ON public.songs TO rebase_user;
    GRANT SELECT, INSERT ON app.notes TO rebase_user;
    GRANT rebase_user TO CURRENT_USER;
`;

async function one(text: string): Promise<Record<string, unknown> | undefined> {
    if (!pglite) throw new Error("no database");
    const result = await pglite.query<Record<string, unknown>>(text);
    return result.rows[0];
}

describe("cora db schema-rename on a database that ran as rebase_user", () => {
    it("moves the request role with the schema: cora_user holds every grant rebase_user held", async () => {
        pglite = new PGlite();
        await pglite.exec(LEGACY_039);

        await schemaRenameCommand(["db", "schema-rename"]);

        expect(process.exitCode ?? 0).toBe(0);
        expect(await one(`
            SELECT to_regnamespace('cora') IS NOT NULL AS cora,
                   to_regrole('cora_user') IS NOT NULL AS cora_user
        `)).toEqual({ cora: true, cora_user: true });
        expect(await one(`
            SELECT has_table_privilege('cora_user', 'public.songs', 'SELECT') AS songs,
                   has_table_privilege('cora_user', 'app.notes', 'INSERT') AS notes,
                   has_schema_privilege('cora_user', 'app', 'USAGE') AS app_usage,
                   has_table_privilege('rebase_user', 'public.songs', 'SELECT') AS legacy_kept
        `)).toEqual({ songs: true, notes: true, app_usage: true, legacy_kept: true });
        expect(await one("SELECT value FROM cora.schema_meta WHERE key = 'request_roles'")).toEqual({ value: "cora_user" });
        expect(await one("SELECT value FROM cora.schema_meta WHERE key = 'legacy_request_roles'")).toEqual({ value: "rebase_user" });
    });

    it("finishes the role move on a database an earlier schema-rename moved without it", async () => {
        pglite = new PGlite();
        await pglite.exec(LEGACY_039);
        // What the command did before: the schema renamed, nothing else.
        await pglite.exec("ALTER SCHEMA rebase RENAME TO cora;");

        await schemaRenameCommand(["db", "schema-rename"]);

        expect(await one(`
            SELECT to_regrole('cora_user') IS NOT NULL AS cora_user,
                   CASE WHEN to_regrole('cora_user') IS NOT NULL
                        THEN has_table_privilege('cora_user', 'public.songs', 'SELECT') END AS songs
        `)).toEqual({ cora_user: true, songs: true });
    });

    it("gives a cora_user the admin's setup SQL created, holding nothing, the grants rebase_user holds", async () => {
        pglite = new PGlite();
        await pglite.exec(LEGACY_039);
        // What `coraRolesSetupSql` makes for an owner without CREATEROLE: the role and the switch, no grant.
        await pglite.exec("CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; GRANT cora_user TO CURRENT_USER;");

        await schemaRenameCommand(["db", "schema-rename"]);

        expect(await one(`
            SELECT has_table_privilege('cora_user', 'public.songs', 'SELECT') AS songs,
                   has_table_privilege('cora_user', 'app.notes', 'SELECT') AS notes
        `)).toEqual({ songs: true, notes: true });
    });

    it("leaves a database whose requests run as cora_user alone", async () => {
        pglite = new PGlite();
        await pglite.exec(`
            CREATE SCHEMA rebase;
            CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
            CREATE TABLE public.songs (id int PRIMARY KEY);
        `);

        await schemaRenameCommand(["db", "schema-rename"]);

        expect(await one("SELECT to_regrole('cora_user') IS NOT NULL AS cora_user")).toEqual({ cora_user: false });
    });
});

/**
 * A server shared by several projects already holds `cora_user` when the next
 * one upgrades. Its login was never granted the role, and the move went ahead
 * on the strength of the role existing: the schema renamed, then neither
 * release able to start on it.
 */
describe("cora db schema-rename where cora_user exists but this login was never granted it", () => {
    /** The 0.39 database, owned by `app`, a login that may create no role; the session runs as it. */
    async function asApp(grants: string): Promise<void> {
        pglite = new PGlite();
        await pglite.exec(LEGACY_039);
        await pglite.exec(`
            CREATE ROLE app NOSUPERUSER NOCREATEROLE;
            DO $$ BEGIN EXECUTE format('GRANT CREATE ON DATABASE %I TO app', current_database()); END $$;
            GRANT rebase_user TO app;
            ALTER SCHEMA rebase OWNER TO app;
            ALTER TABLE rebase.schema_meta OWNER TO app;
            ALTER TABLE rebase.users OWNER TO app;
            ALTER TABLE public.songs OWNER TO app;
            ALTER SCHEMA app OWNER TO app;
            ALTER TABLE app.notes OWNER TO app;
            CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
            ${grants}
            SET ROLE app;
        `);
    }

    const schemas = () => one("SELECT to_regnamespace('cora') IS NOT NULL AS cora, to_regnamespace('rebase') IS NOT NULL AS rebase");

    it("refuses before it renames anything, with the SQL to run", async () => {
        await asApp("");
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        let said = "";
        try {
            await schemaRenameCommand(["db", "schema-rename"]);
            said = errors.mock.calls.flat().join("\n");
        } finally {
            errors.mockRestore();
        }

        expect(process.exitCode).toBe(1);
        expect(await schemas()).toEqual({ cora: false, rebase: true });
        expect(said).toContain('"cora_user" exists on this server, but the connection role "app" may not switch to it');
        expect(said).toContain("Nothing was changed");
        expect(said).toContain('GRANT cora_user TO "app" WITH SET TRUE, INHERIT FALSE;');
    });

    it("refuses a membership that only inherits: the requests have to switch to the role", async () => {
        await asApp("GRANT cora_user TO app WITH INHERIT TRUE, SET FALSE;");
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await schemaRenameCommand(["db", "schema-rename"]);
        } finally {
            errors.mockRestore();
        }
        expect(process.exitCode).toBe(1);
        expect(await schemas()).toEqual({ cora: false, rebase: true });
    });

    it("moves it once the login may switch", async () => {
        await asApp("GRANT cora_user TO app WITH SET TRUE, INHERIT FALSE;");
        await schemaRenameCommand(["db", "schema-rename"]);
        expect(process.exitCode ?? 0).toBe(0);
        expect((await schemas())?.cora).toBe(true);
    });

    it("moves it when the login may grant itself the role", async () => {
        await asApp("GRANT cora_user TO app WITH ADMIN TRUE, SET FALSE, INHERIT FALSE;");
        await schemaRenameCommand(["db", "schema-rename"]);
        expect(process.exitCode ?? 0).toBe(0);
        expect((await schemas())?.cora).toBe(true);
    });
});
