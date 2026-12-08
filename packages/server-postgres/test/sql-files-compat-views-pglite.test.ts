import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";
import { moveLegacySchema } from "../src/schema/legacy-schema";

/**
 * On a database moved from `rebase` to `cora`, each moved table has a
 * compatibility view `rebase.<table>` over it, and Postgres refuses to retype
 * or drop a column a view reads. The table DDL a push or a boot runs lifts
 * those views around itself; `backend/sql` did not, so a file retyping a
 * column of a moved table failed there ("cannot alter type of a column used by
 * a view or rule") and worked on a database 0.40 created.
 */
const open: PGlite[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map(db => db.close()));
});

function project(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-sql-compat-"));
    for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql, "utf8");
    return dir;
}

async function movedDatabase(): Promise<PGlite> {
    const pglite = new PGlite();
    open.push(pglite);
    await pglite.exec(`
        CREATE SCHEMA rebase;
        CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
        CREATE TABLE rebase.notes (id int PRIMARY KEY, body varchar(10));
        INSERT INTO rebase.notes VALUES (1, 'hello');
    `);
    await moveLegacySchema(async (text) => (await pglite.query<Record<string, unknown>>(text)).rows, { authSchemaVersion: 3 });
    return pglite;
}

describe("backend/sql on a database moved to cora", () => {
    it("retypes a moved table's column, with the compatibility view put back after", async () => {
        const pglite = await movedDatabase();
        expect((await pglite.query<{ kind: string }>("SELECT relkind AS kind FROM pg_class WHERE oid = 'rebase.notes'::regclass")).rows[0].kind).toBe("v");
        const dir = project({ "010_widen.sql": "ALTER TABLE cora.notes ALTER COLUMN body TYPE text;" });

        const outcome = await createPostgresBootstrapper({ connection: drizzle(pglite) }).ensureSqlFiles!(dir);

        expect(outcome.applied).toEqual(["010_widen.sql"]);
        const { rows } = await pglite.query<Record<string, unknown>>(`
            SELECT format_type(a.atttypid, a.atttypmod) AS type,
                   (SELECT relkind FROM pg_class WHERE oid = to_regclass('rebase.notes'))::text AS compat_view
            FROM pg_attribute a WHERE a.attrelid = 'cora.notes'::regclass AND a.attname = 'body'
        `);
        expect(rows[0]).toEqual({ type: "text", compat_view: "v" });
        expect((await pglite.query<{ body: string }>("SELECT body FROM rebase.notes")).rows).toEqual([{ body: "hello" }]);
    });

    it("leaves the compatibility views in place when no file has to run", async () => {
        const pglite = await movedDatabase();
        const dir = project({ "010_a.sql": "CREATE TABLE public.a (id int);" });
        const bootstrapper = createPostgresBootstrapper({ connection: drizzle(pglite) });
        await bootstrapper.ensureSqlFiles!(dir);
        const before = (await pglite.query<{ oid: number }>("SELECT 'rebase.notes'::regclass::oid AS oid")).rows[0].oid;

        const outcome = await bootstrapper.ensureSqlFiles!(dir);

        expect(outcome.applied).toEqual([]);
        // The same view, not one dropped and made again on every boot.
        expect((await pglite.query<{ oid: number }>("SELECT 'rebase.notes'::regclass::oid AS oid")).rows[0].oid).toBe(before);
    });
});
