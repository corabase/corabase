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
