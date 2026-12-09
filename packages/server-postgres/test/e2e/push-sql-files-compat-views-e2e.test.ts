/**
 * E2E: `cora db push` applies a `backend/sql` file that retypes a column of a
 * table moved to `cora`, as a boot does.
 *
 * On a moved database every moved table has a compatibility view
 * `rebase.<table>` over it, and Postgres refuses to retype or drop a column a
 * view reads. Boot applies the files inside the lift that puts those views
 * back after (36d41191b7); the push applied them bare, so the same file failed
 * there with "cannot alter type of a column used by a view or rule".
 *
 * Requires Docker.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import pg from "pg";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { applySqlFiles, closeAppClients } from "../../src/cli-helpers.js";
import { moveLegacySchema } from "../../src/schema/legacy-schema.js";

let container: PgContainer;
let admin: pg.Client;
let database = 0;
const clients: pg.Client[] = [];

/** A database moved from `rebase` to `cora`, with `rebase.notes` the compatibility view over `cora.notes`. */
async function movedDatabase(): Promise<{ url: string; client: pg.Client }> {
    const name = `push_sql_compat_${++database}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(container.connectionString);
    url.pathname = `/${name}`;
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    clients.push(client);
    await client.query(`
        CREATE SCHEMA rebase;
        CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text, updated_at timestamptz DEFAULT now());
        CREATE TABLE rebase.notes (id int PRIMARY KEY, body varchar(10));
        INSERT INTO rebase.notes VALUES (1, 'hello');
    `);
    await moveLegacySchema(async (text) => (await client.query<Record<string, unknown>>(text)).rows, { authSchemaVersion: 3 });
    return { url: url.toString(), client };
}

function project(files: Record<string, string>): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-push-sql-compat-"));
    for (const [name, sql] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), sql, "utf8");
    return dir;
}

beforeAll(async () => {
    container = await startPgContainer();
    admin = new pg.Client({ connectionString: container.connectionString });
    await admin.connect();
}, 120_000);

afterAll(async () => {
    await closeAppClients();
    await Promise.all(clients.map(client => client.end().catch(() => undefined)));
    await admin?.end().catch(() => undefined);
    if (container) await stopPgContainer(container.containerName);
});

describe("db push's backend/sql step on a database moved to cora", () => {
    it("retypes a moved table's column, with the compatibility view put back after", async () => {
        const { url, client } = await movedDatabase();
        const dir = project({ "010_widen.sql": "ALTER TABLE cora.notes ALTER COLUMN body TYPE text;" });

        const plan = await applySqlFiles(url, dir);

        expect(plan.apply.map(file => file.name)).toEqual(["010_widen.sql"]);
        const { rows } = await client.query<Record<string, unknown>>(`
            SELECT format_type(a.atttypid, a.atttypmod) AS type,
                   (SELECT relkind FROM pg_class WHERE oid = to_regclass('rebase.notes'))::text AS compat_view
            FROM pg_attribute a WHERE a.attrelid = 'cora.notes'::regclass AND a.attname = 'body'
        `);
        expect(rows[0]).toEqual({ type: "text", compat_view: "v" });
        expect((await client.query<{ body: string }>("SELECT body FROM rebase.notes")).rows).toEqual([{ body: "hello" }]);
    });

    it("leaves the compatibility views alone when no file has to run, and on a dry run", async () => {
        const { url, client } = await movedDatabase();
        const dir = project({ "010_a.sql": "CREATE TABLE public.a (id int);" });
        await applySqlFiles(url, dir);
        const oid = async () => (await client.query<{ oid: number }>("SELECT 'rebase.notes'::regclass::oid AS oid")).rows[0].oid;
        const before = await oid();

        expect((await applySqlFiles(url, dir)).apply).toEqual([]);
        expect((await applySqlFiles(url, project({ "010_b.sql": "SELECT 1;" }), { dryRun: true })).apply.map(file => file.name)).toEqual(["010_b.sql"]);

        expect(await oid()).toBe(before);
    });
});
