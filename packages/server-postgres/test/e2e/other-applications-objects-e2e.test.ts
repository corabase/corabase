/**
 * `cora db push` in a database shared with another application, over a login
 * that application granted nothing.
 *
 * `information_schema` lists an object only to a role with a privilege on it,
 * and Atlas reads the catalogue, which lists every one. So the list of what to
 * leave alone missed the other application's tables, Atlas planned
 * `DROP TABLE` for them, and `--yes` dropped them with their rows.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "fs";
import path from "path";
import { CliProjects, type CliProject } from "./cli-project.js";

const notes = (columns = "") => `export const notes = defineTable("notes", {
    columns: { id: col.integer().primaryKey(), body: col.text()${columns} }, rls: "admin-only"
});`;

/** The simplest case: a table with rows, and nothing else. */
const TABLE = `
    CREATE TABLE public.crm_customers (id int PRIMARY KEY, name text);
    INSERT INTO public.crm_customers SELECT i, 'Customer ' || i FROM generate_series(1, 10) i;
    ALTER TABLE public.crm_customers OWNER TO crm;
`;

/** One of every kind of object, each `crm_*`, owned by `crm` and granted to nobody. */
const CRM = `
    GRANT CREATE ON SCHEMA public TO crm;
    CREATE EXTENSION postgres_fdw;
    CREATE SERVER crm_server FOREIGN DATA WRAPPER postgres_fdw;
    GRANT USAGE ON FOREIGN SERVER crm_server TO crm;
    SET ROLE crm;
    CREATE TYPE public.crm_status AS ENUM ('open', 'won');
    CREATE TYPE public.crm_unused AS ENUM ('a', 'b');
    CREATE DOMAIN public.crm_email AS text CHECK (VALUE LIKE '%@%');
    CREATE TYPE public.crm_address AS (street text, city text);
    CREATE TABLE public.crm_customers (id int PRIMARY KEY, name text, status public.crm_status, email public.crm_email);
    CREATE INDEX crm_customers_name ON public.crm_customers (name);
    CREATE TABLE public.crm_events (id int, at date NOT NULL) PARTITION BY RANGE (at);
    CREATE TABLE public.crm_events_2026 PARTITION OF public.crm_events FOR VALUES FROM ('2026-01-01') TO ('2027-01-01');
    CREATE VIEW public.crm_names AS SELECT name FROM public.crm_customers;
    CREATE MATERIALIZED VIEW public.crm_counts AS SELECT count(*) AS n FROM public.crm_customers;
    CREATE SEQUENCE public.crm_numbers;
    CREATE FUNCTION public.crm_one() RETURNS int LANGUAGE sql AS 'SELECT 1';
    REVOKE ALL ON FUNCTION public.crm_one() FROM PUBLIC;
    CREATE FOREIGN TABLE public.crm_remote (id int, status public.crm_status) SERVER crm_server;
    INSERT INTO public.crm_customers SELECT i, 'Customer ' || i, 'open', 'a@b' FROM generate_series(1, 10) i;
    RESET ROLE;
`;

describe("db push beside another application's objects", () => {
    let projects: CliProjects;

    const crmObjects = async ({ client }: CliProject): Promise<string[]> => (await client.query<{ name: string }>(`
        SELECT relkind::text || ' ' || relname AS name FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relname LIKE 'crm%'
        UNION ALL SELECT 'type ' || typname FROM pg_type WHERE typnamespace = 'public'::regnamespace AND typname LIKE 'crm%'
        UNION ALL SELECT 'function ' || proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname LIKE 'crm%'
        ORDER BY 1`)).rows.map(row => row.name);

    beforeAll(async () => {
        projects = await CliProjects.start();
    }, 120_000);

    afterAll(async () => {
        await projects?.stop();
    }, 30_000);

    it.each([["a table", "shop_table", TABLE], ["one of every kind", "shop_kinds", CRM]])("plans nothing for %s and leaves it as it is, whatever it is told to approve", async (_what, name, sql) => {
        const shop = await projects.create(name, { login: `${name}_app` });
        await shop.client.query("DO $$ BEGIN CREATE ROLE crm; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
        await shop.client.query(sql);
        const before = await crmObjects(shop);
        expect(before).toContain("r crm_customers");

        shop.schema(notes());
        expect(await shop.cora("db", "push", "--dry-run")).not.toMatch(/crm/);
        expect(await shop.cora("db", "push")).not.toMatch(/crm/);
        shop.schema(notes(", title: col.text()"));
        expect(await shop.cora("db", "push", "--allow-destructive")).not.toMatch(/crm/);

        expect(await crmObjects(shop)).toEqual(before);
        expect((await shop.client.query("SELECT count(*)::int AS n FROM public.crm_customers")).rows).toEqual([{ n: 10 }]);
    }, 300_000);

    it("leaves an object with an awkward name as it is, and changes the table of ours it resembles", async () => {
        const shop = await projects.create("shop_names");
        const { client } = shop;
        const ours = (columns = "") => `${notes(columns)}\nexport const oursB = defineTable("ours_b", { columns: { id: col.integer().primaryKey()${columns} }, rls: "admin-only" });`;
        shop.schema(ours());
        await shop.cora("db", "push");
        const names = ["by body, newest", "say \"crm\"", "crm[v1]*?", "ours.b", "\\crm\n"].map(name => `"${name.replace(/"/g, "\"\"")}"`);
        for (const name of names) await client.query(`CREATE TABLE ${name} (id int); CREATE TYPE ${name.slice(0, -1)} e" AS ENUM ('a'); CREATE INDEX ${name.slice(0, -1)} i" ON notes (body)`);
        await client.query(`CREATE INDEX "body, only" ON notes (body); ALTER TABLE notes ADD CONSTRAINT "len, max" CHECK (length(body) < 100)`);
        const all = async () => (await client.query(`
            SELECT relkind::text || ' ' || relname AS o FROM pg_class WHERE relnamespace = 'public'::regnamespace
            UNION ALL SELECT 'type ' || typname FROM pg_type WHERE typnamespace = 'public'::regnamespace
            UNION ALL SELECT 'constraint ' || conname FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1`)).rows.map(row => row.o);
        const before = await all();
        shop.schema(ours(", n: col.integer()"));
        await shop.cora("db", "push");
        expect(await all()).toEqual(before);
        expect((await client.query("SELECT count(*)::int AS n FROM pg_attribute WHERE attrelid IN ('notes'::regclass, 'ours_b'::regclass) AND attname = 'n'")).rows).toEqual([{ n: 2 }]);
    }, 300_000);

    it("adds a column named like an index or a constraint made by hand, and stops over a table named like a type", async () => {
        const shop = await projects.create("shop_namesakes");
        const { client } = shop;
        shop.schema(notes());
        await shop.cora("db", "push");
        await client.query(`CREATE INDEX total ON notes (body); ALTER TABLE notes ADD CONSTRAINT short CHECK (length(body) < 100), ADD CONSTRAINT once UNIQUE (id, body); CREATE TYPE tag AS ENUM ('a')`);
        const more = notes(", total: col.integer(), short: col.text(), once: col.text()");
        shop.schema(more);
        await shop.cora("db", "push");
        const { rows: [state] } = await client.query(`SELECT to_regclass('total') IS NOT NULL AS index,
            (SELECT count(*)::int FROM pg_constraint WHERE conname IN ('short', 'once')) AS constraints,
            (SELECT count(*)::int FROM pg_attribute WHERE attrelid = 'notes'::regclass AND attname IN ('total', 'short', 'once')) AS columns`);
        expect(state).toEqual({ index: true, constraints: 2, columns: 3 });

        shop.schema(`${more}\nexport const tag = defineTable("tag", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });`);
        for (const args of [["--dry-run"], ["--allow-destructive"]]) {
            const stopped = await shop.tryCora("db", "push", ...args);
            expect(stopped.exitCode).toBe(1);
            expect(stopped.output).toContain("The table public.tag cannot be made: the database has a type of that name");
        }
    }, 300_000);

    it("leaves a `rebase` schema that may be Corabase's own, says so, and takes it once claimed as it says", async () => {
        const project = await projects.create("shop_claim", { login: "shop_claim_app" });
        const as = (sql: string) => project.client.query(`SET ROLE shop_claim_app; ${sql}; RESET ROLE`);
        await as("CREATE SCHEMA rebase; CREATE TABLE rebase.users (id text PRIMARY KEY, email varchar(255) UNIQUE NOT NULL); INSERT INTO rebase.users VALUES ('u1', 'ana@shop.test')");
        project.schema(`export const orders = defineTable("orders", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });`);
        for (const command of [["push", "--dry-run"], ["schema-rename"], ["push"], ["schema-rename"]]) {
            const said = await project.cora("db", ...command);
            expect(said).toContain("taken for another application's");
            expect(said).not.toContain("Nothing to do");
        }
        expect((await project.client.query("SELECT email FROM rebase.users")).rows).toEqual([{ email: "ana@shop.test" }]);
        await as("ALTER SCHEMA cora RENAME TO cora_unused; ALTER SCHEMA rebase RENAME TO cora");
        await project.cora("db", "push");
        expect((await project.client.query("SELECT email FROM cora.users")).rows).toEqual([{ email: "ana@shop.test" }]);
    });

    it("are introspected whole or not at all, and the push after it plans nothing", async () => {
        const shop = await projects.create("shop_introspect", { login: "shop_introspect_app" });
        await shop.client.query("DO $$ BEGIN CREATE ROLE crm; EXCEPTION WHEN duplicate_object THEN NULL; END $$");
        await shop.client.query(`${TABLE}
            CREATE TABLE public.crm_readable (id int PRIMARY KEY, status text NOT NULL DEFAULT 'open', secret text);
            ALTER TABLE public.crm_readable OWNER TO crm;
            GRANT SELECT (id, status) ON public.crm_readable TO shop_introspect_app;
        `);
        shop.schema("");
        const introspected = await shop.cora("schema", "introspect");
        expect(introspected).toMatch(/Skipping table "crm_customers": this login neither owns it nor was granted anything on it/);
        expect(fs.readdirSync(path.join(shop.dir, "schema")).sort()).toEqual(["crm_readable.ts", "index.ts"]);
        // A column the login was not granted is still a column: left out of the file, the next push plans its drop.
        expect(fs.readFileSync(path.join(shop.dir, "schema", "crm_readable.ts"), "utf8")).toMatch(/secret: col\.text\(\)/);
        expect(await shop.cora("db", "push", "--dry-run")).not.toMatch(/Planned changes/);
    }, 300_000);
});
