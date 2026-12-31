/**
 * E2E: a database an unreleased build left with its tables in a `corabase`
 * schema, met by this tree. The tables come back to `cora`, in place.
 *
 * TEMPORARY, with `src/schema/tables-back-to-cora.ts`: delete both, and the
 * `tables-back-to-cora/` fixtures, after the release that follows 0.41.
 *
 * The starting points are recordings, made on 2026-12-06 from the last commit
 * that had the split (f1987617bf), through that tree's whole server boot,
 * Cloud-shaped: a non-superuser owner `app`, the framework roles created ahead
 * of it. One user registered and wrote a note.
 *
 * - `split-fresh.sql`: a database that build created. The tables are in
 *   `corabase`, the helper functions in `cora`, and `cora.schema_meta` is a view.
 * - `split-moved.sql`: a 0.41 database that build moved. As above, plus a
 *   view `cora.<table>` over each of the 19 tables and the list of them under
 *   `table_compat_views`.
 *
 * Every assertion reads the catalogue or the data. Requires Docker.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { execa } from "execa";
import pg from "pg";
import { Hono } from "hono";
import { col, defineAuthTable, defineTable } from "@corabase/types";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresAdapter, createPostgresDatabaseConnection } from "../../src/index.js";
import { initializeCorabaseBackend, _resetCorabaseMock } from "../../../server/src/index.js";
import { coraRolesSetupSql } from "../../src/security/legacy-roles.js";
import { prepareCoraSchema } from "../../src/schema/cora-schema-boot.js";
import { cliRlsSettings } from "../../src/security/rls-settings.js";
import { TablesBackOwnerRequiredError, TablesInAbandonedSchemaError } from "../../src/schema/tables-back-to-cora.js";

const FIXTURES = fileURLToPath(new URL("./tables-back-to-cora/", import.meta.url));
const SPLIT_MOVED = readFileSync(`${FIXTURES}split-moved.sql`, "utf8");
const SPLIT_FRESH = readFileSync(`${FIXTURES}split-fresh.sql`, "utf8");

const ADA = "479b8d2a-5580-48cd-9b1c-579a28dad477";

async function psql(container: PgContainer, database: string, sql: string): Promise<void> {
    await execa("docker", ["exec", "-i", container.containerName, "psql", "-U", "rebase", "-d", database, "-v", "ON_ERROR_STOP=1", "-q"], { input: sql });
}

function urlFor(container: PgContainer, database: string, user = "app", password = "app"): string {
    const url = new URL(container.connectionString);
    url.pathname = `/${database}`;
    url.username = user;
    url.password = password;
    return url.toString();
}

async function query(url: string, text: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
        return (await client.query(text, params)).rows;
    } finally {
        await client.end();
    }
}

async function restore(container: PgContainer, database: string, dump: string): Promise<string> {
    await psql(container, "rebase", `CREATE DATABASE ${database} OWNER app`);
    await psql(container, database, dump);
    // The recorded session expires on 2027-01-05, and a boot deletes expired ones: the row
    // these tests count would be gone from that day on, with nothing broken.
    await psql(container, database, "UPDATE corabase.refresh_tokens SET expires_at = now() + interval '30 days'");
    return urlFor(container, database);
}

/** What a provisioning process (a boot, `cora db push`, `cora db migrate`) does first. */
async function prepare(url: string, provision = true): Promise<void> {
    const pool = new pg.Pool({ connectionString: url });
    try {
        await prepareCoraSchema(pool, { provision,
rls: cliRlsSettings(undefined) });
    } finally {
        await pool.end();
    }
}

/** The project the recordings were made with, declared the way `declaredIn` spells the framework's schema. */
function project(declaredIn: "cora" | "corabase") {
    const users = defineAuthTable("users", {
        schema: declaredIn,
        columns: {
            id: col.uuid().primaryKey().defaultRandom(),
            email: col.text().notNull().unique(),
            displayName: col.text(),
            roles: col.text().array(),
            passwordHash: col.text().private(),
            emailVerified: col.boolean().default(false),
            createdAt: col.timestamp({ withTimezone: true }),
            updatedAt: col.timestamp({ withTimezone: true }).onUpdateNow()
        },
        rls: [
            { name: "users_read_policy",
operation: "select",
using: "cora.uid() IS NULL OR id::text = cora.uid() OR string_to_array(cora.roles(), ',') @> ARRAY['admin']" },
            { name: "users_write_policy",
operations: ["insert", "update", "delete"],
roles: ["admin"] }
        ]
    });
    const notes = defineTable("notes", {
        schema: declaredIn,
        columns: {
            id: col.serial().primaryKey(),
            ownerId: col.text().notNull(),
            body: col.text().notNull()
        },
        rls: [
            { operation: "select",
ownerField: "owner_id" },
            { operations: ["insert", "update", "delete"],
ownerField: "owner_id" }
        ]
    });
    const posts = defineTable("posts", {
        columns: { id: col.serial().primaryKey(),
title: col.text().notNull() },
        rls: [
            { operation: "select",
access: "public" },
            { operations: ["insert", "update", "delete"],
roles: ["admin"] }
        ]
    });
    return [users, notes, posts];
}

/** The whole server boot, as `app`. */
async function boot(url: string, declaredIn: "cora" | "corabase"): Promise<void> {
    _resetCorabaseMock?.();
    const connection = createPostgresDatabaseConnection({ connectionString: url });
    try {
        const backend = await initializeCorabaseBackend({
            app: new Hono(),
            server: createServer(),
            tables: project(declaredIn),
            database: createPostgresAdapter({ connection: connection.db,
connectionString: url }),
            auth: { jwtSecret: "tables-back-e2e-jwt-secret-tables-back-e2e",
serviceKey: "tables-back-e2e-service-key-tables-back" },
            cronPersistence: false
        });
        await backend.shutdown(1_000).catch(() => undefined);
    } finally {
        await connection.pool.end().catch(() => undefined);
    }
}

/** Every relation of the three schemas, as `schema.name kind`. */
async function relations(url: string): Promise<string[]> {
    const rows = await query(url, `
        SELECT n.nspname || '.' || c.relname || ' ' || c.relkind::text AS relation
        FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('cora', 'corabase', 'rebase') AND c.relkind IN ('r', 'p', 'v', 'S')
        ORDER BY 1
    `);
    return rows.map((row) => String(row.relation));
}

/** Where the database stands. */
async function layout(url: string): Promise<{ corabaseSchema: boolean; tablesInCora: number; tablesInCorabase: number; viewsInCora: number; stamp: string | undefined; viewsKey: boolean }> {
    const [schema] = await query(url, "SELECT to_regnamespace('corabase') IS NOT NULL AS present");
    const all = await relations(url);
    const meta = schema.present === true && all.includes("corabase.schema_meta r") ? "corabase" : "cora";
    const rows = await query(url, `SELECT key, value FROM ${meta}.schema_meta WHERE key IN ('auth_schema_version', 'table_compat_views')`);
    return {
        corabaseSchema: schema.present === true,
        tablesInCora: all.filter((relation) => /^cora\..* r$/.test(relation)).length,
        tablesInCorabase: all.filter((relation) => /^corabase\..* r$/.test(relation)).length,
        viewsInCora: all.filter((relation) => /^cora\..* v$/.test(relation)).length,
        stamp: rows.find((row) => row.key === "auth_schema_version")?.value as string | undefined,
        viewsKey: rows.some((row) => row.key === "table_compat_views")
    };
}

/** The functions, in any schema, whose body still names the abandoned schema. */
async function functionsNamingCorabase(url: string): Promise<string[]> {
    const rows = await query(url, `
        SELECT p.oid::regprocedure::text AS signature FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND p.prosrc ~* '(^|[^a-z0-9_$."])"?corabase"?\\s*\\.'
        ORDER BY 1
    `);
    return rows.map((row) => String(row.signature));
}

const BACK_IN_CORA = { corabaseSchema: false,
tablesInCora: 19,
tablesInCorabase: 0,
viewsInCora: 0,
stamp: "3",
viewsKey: false };

describe("a database with its tables in corabase comes back to cora (E2E)", () => {
    let container: PgContainer;
    let superuser: string;
    const quiet: Array<{ mockRestore(): void }> = [];

    beforeAll(async () => {
        container = await startPgContainer();
        superuser = container.connectionString;
        quiet.push(
            vi.spyOn(console, "log").mockImplementation(() => undefined),
            vi.spyOn(console, "info").mockImplementation(() => undefined),
            vi.spyOn(console, "debug").mockImplementation(() => undefined),
            vi.spyOn(console, "warn").mockImplementation(() => undefined)
        );
        await query(superuser, "CREATE ROLE app LOGIN PASSWORD 'app' NOSUPERUSER NOCREATEROLE NOCREATEDB");
        await query(superuser, "CREATE ROLE stranger LOGIN PASSWORD 'stranger' NOSUPERUSER NOCREATEROLE NOCREATEDB");
        await psql(container, "rebase", coraRolesSetupSql("app"));
    }, 180_000);

    afterAll(async () => {
        for (const spy of quiet) spy.mockRestore();
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it("the recordings are what they say: tables in corabase, stamp 4", async () => {
        const moved = await restore(container, "recorded_moved", SPLIT_MOVED);
        const fresh = await restore(container, "recorded_fresh", SPLIT_FRESH);
        expect(await layout(moved)).toEqual({ corabaseSchema: true,
tablesInCora: 0,
tablesInCorabase: 19,
viewsInCora: 19,
stamp: "4",
viewsKey: true });
        expect(await layout(fresh)).toEqual({ corabaseSchema: true,
tablesInCora: 0,
tablesInCorabase: 19,
viewsInCora: 1,
stamp: "4",
viewsKey: false });
    }, 120_000);

    describe.each([
        ["a database that build moved", SPLIT_MOVED, "moved"],
        ["a database that build created", SPLIT_FRESH, "fresh"]
    ] as const)("%s", (_title, dump, slug) => {
        it("a process that may not provision refuses, and changes nothing", async () => {
            const url = await restore(container, `${slug}_refused`, dump);
            const before = await relations(url);
            await expect(prepare(url, false)).rejects.toBeInstanceOf(TablesInAbandonedSchemaError);
            expect(await relations(url)).toEqual(before);
            expect((await layout(url)).stamp).toBe("4");
        }, 120_000);

        it("a connection that does not own the tables refuses with the statements, and changes nothing", async () => {
            const url = await restore(container, `${slug}_stranger`, dump);
            await psql(container, `${slug}_stranger`, "GRANT USAGE ON SCHEMA corabase, cora TO stranger; GRANT SELECT ON ALL TABLES IN SCHEMA corabase TO stranger;");
            const before = await relations(url);
            const refusal = await prepare(urlFor(container, `${slug}_stranger`, "stranger", "stranger")).then(() => undefined, (err: unknown) => err);
            expect(refusal).toBeInstanceOf(TablesBackOwnerRequiredError);
            expect((refusal as TablesBackOwnerRequiredError).statements).toContain("ALTER TABLE corabase.users SET SCHEMA cora");
            expect((refusal as TablesBackOwnerRequiredError).statements.at(-1)).toBe("DROP SCHEMA corabase RESTRICT");
            expect(await relations(url)).toEqual(before);
        }, 120_000);

        it("a provisioning process moves the tables back: the 0.41 layout, with every row", async () => {
            const url = await restore(container, `${slug}_back`, dump);
            const tables = (await relations(url)).filter((relation) => /^corabase\..* r$/.test(relation)).map((relation) => relation.replace(/^corabase\./, "cora."));

            await prepare(url);

            expect(await layout(url)).toEqual(BACK_IN_CORA);
            expect((await relations(url)).filter((relation) => /^cora\..* r$/.test(relation))).toEqual(tables);
            expect(await functionsNamingCorabase(url)).toEqual([]);
            const [users] = await query(url, "SELECT id::text, email FROM cora.users");
            expect(users).toEqual({ id: ADA,
email: "ada@example.test" });
            const [note] = await query(url, "SELECT owner_id, body FROM cora.notes");
            expect(note).toEqual({ owner_id: ADA,
body: "written before the move back" });
            const [tokens] = await query(url, "SELECT count(*)::int AS n FROM cora.refresh_tokens");
            expect(tokens.n).toBe(1);
            // The policies followed their tables.
            const policies = await query(url, "SELECT DISTINCT schemaname FROM pg_policies WHERE tablename IN ('users', 'notes')");
            expect(policies.map((row) => row.schemaname)).toEqual(["cora"]);

            // And again: nothing left to do, nothing changed.
            const settled = await relations(url);
            await prepare(url);
            await prepare(url, false);
            expect(await relations(url)).toEqual(settled);
        }, 120_000);

        it.each(["cora", "corabase"] as const)("the whole boot of a project declaring its tables in `%s` serves it from cora", async (declaredIn) => {
            const url = await restore(container, `${slug}_boot_${declaredIn}`, dump);

            await boot(url, declaredIn);

            expect(await layout(url)).toEqual(BACK_IN_CORA);
            expect(await functionsNamingCorabase(url)).toEqual([]);
            const [users] = await query(url, "SELECT count(*)::int AS n FROM cora.users");
            expect(users.n).toBe(1);
            const [note] = await query(url, "SELECT count(*)::int AS n FROM cora.notes");
            expect(note.n).toBe(1);
            // The request role reads its own row through the policy, by the name every release uses.
            const client = new pg.Client({ connectionString: url });
            await client.connect();
            try {
                await client.query("BEGIN");
                await client.query("SET LOCAL ROLE cora_user");
                await client.query("SELECT set_config('app.user_id', $1, true), set_config('app.user_roles', 'user', true)", [ADA]);
                const mine = await client.query("SELECT body FROM cora.notes");
                expect(mine.rows).toEqual([{ body: "written before the move back" }]);
                await client.query("ROLLBACK");
            } finally {
                await client.end();
            }

            // A second boot finds the 0.41 layout and leaves it.
            const settled = await relations(url);
            await boot(url, declaredIn);
            expect(await relations(url)).toEqual(settled);
            expect(await layout(url)).toEqual(BACK_IN_CORA);
        }, 180_000);
    });

    it("leaves a schema of yours that happens to be named corabase", async () => {
        const url = await restore(container, "own_schema", SPLIT_FRESH);
        await prepare(url);
        expect(await layout(url)).toEqual(BACK_IN_CORA);
        await query(url, "CREATE SCHEMA corabase");
        await query(url, "CREATE TABLE corabase.invoices (id int PRIMARY KEY)");
        await query(url, "CREATE TABLE corabase.schema_meta (key text PRIMARY KEY, value text)");
        await query(url, "INSERT INTO corabase.schema_meta VALUES ('auth_schema_version', '3')");
        const before = await relations(url);

        await prepare(url);
        await prepare(url, false);

        expect(await relations(url)).toEqual(before);
        expect(before).toContain("corabase.invoices r");
        expect((await layout(url)).tablesInCora).toBe(19);
    }, 120_000);

    it("refuses, and changes nothing, when cora already holds a name that would come back", async () => {
        const url = await restore(container, "taken", SPLIT_FRESH);
        await query(url, "CREATE TABLE cora.notes (id int)");
        const before = await relations(url);
        await expect(prepare(url)).rejects.toThrow(/"cora" already holds "notes"/);
        expect(await relations(url)).toEqual(before);
        expect((await layout(url)).stamp).toBe("4");
    }, 120_000);
});
