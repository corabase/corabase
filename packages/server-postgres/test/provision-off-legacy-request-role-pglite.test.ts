/**
 * A non-provisioning boot (`CORABASE_PROVISION=false`) refuses a database whose
 * requests ran as `rebase_user` and whose move to `cora_user` was never made.
 *
 * `cora db schema-rename` of 0.40 and 0.41 renamed the schema and left the
 * request role behind, and a non-provisioning process never moves it. The
 * process then booted with at most a warning, and every signed-in request
 * failed: `role "cora_user" does not exist`, or, once an admin had created
 * the role from the printed setup SQL, `permission denied` on every table.
 * It now refuses up front and names the command that finishes the move.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { openPostgresDriver } from "../src/PostgresBootstrapper";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

let db: PGlite | undefined;

afterEach(async () => {
    await db?.close();
    db = undefined;
});

/** A 0.39 database whose schema an earlier `cora db schema-rename` moved, and nothing else. */
const RENAMED_ONLY = `
    CREATE SCHEMA rebase;
    CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
    CREATE TABLE public.songs (id int PRIMARY KEY, title text);
    ALTER TABLE public.songs ENABLE ROW LEVEL SECURITY;
    CREATE ROLE rebase_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
    GRANT USAGE ON SCHEMA public, rebase TO rebase_user;
    GRANT SELECT ON public.songs TO rebase_user;
    GRANT rebase_user TO CURRENT_USER;
    ALTER SCHEMA rebase RENAME TO cora;
`;

const open = (pglite: PGlite) =>
    openPostgresDriver({ connection: pgliteNodePg(pglite) }, { introspectCollections: false, provision: false, realtime: false });

describe("a non-provisioning boot over a database that ran as rebase_user", () => {
    it("refuses when cora_user does not exist, naming cora db schema-rename", async () => {
        db = new PGlite();
        await db.exec(RENAMED_ONLY);
        await expect(open(db)).rejects.toThrow(/rebase_user[\s\S]*"cora_user" does not exist[\s\S]*cora db schema-rename/);
    });

    it("refuses when cora_user exists holding no grant (the admin's setup SQL), naming cora db schema-rename", async () => {
        db = new PGlite();
        await db.exec(RENAMED_ONLY);
        await db.exec("CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT; GRANT cora_user TO CURRENT_USER;");
        await expect(open(db)).rejects.toThrow(/"cora_user" holds no grant[\s\S]*cora db schema-rename/);
    });

    it("does not refuse once the move is made", async () => {
        db = new PGlite();
        await db.exec(RENAMED_ONLY);
        await db.exec(`
            CREATE ROLE cora_user NOLOGIN NOSUPERUSER NOBYPASSRLS NOINHERIT;
            GRANT cora_user TO CURRENT_USER;
            GRANT USAGE ON SCHEMA public, cora TO cora_user;
            GRANT SELECT ON public.songs TO cora_user;
            INSERT INTO cora.schema_meta (key, value) VALUES ('request_roles', 'cora_user'), ('legacy_request_roles', 'rebase_user');
        `);
        const failure = await open(db).then(() => undefined, (err: unknown) => err);
        expect(String(failure ?? "")).not.toMatch(/schema-rename/);
    });
});
