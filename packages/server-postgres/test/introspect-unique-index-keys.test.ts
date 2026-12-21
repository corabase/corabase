/**
 * Which columns a unique index makes unique, read from a live catalogue.
 *
 * The query joined the index's keys to `pg_attribute`, so an expression key
 * (attnum 0) fell out of the list: `UNIQUE (tenant_id, lower(email))` came
 * back as a unique index on `tenant_id` alone, introspection printed
 * `tenantId: col.uuid().unique()`, and the schema generated from it refused a
 * tenant's second account. An `INCLUDE` column was counted as a key the other
 * way round, so `UNIQUE (code) INCLUDE (note)` lost `code` its uniqueness.
 */
import { PGlite } from "@electric-sql/pglite";
import { UNIQUE_CONSTRAINTS_QUERY } from "../src/schema/introspect-db-queries";

describe("UNIQUE_CONSTRAINTS_QUERY", () => {
    let db: PGlite;
    beforeAll(async () => {
        db = new PGlite();
        await db.exec(`
            CREATE TABLE accounts (id integer PRIMARY KEY, tenant_id integer NOT NULL, email text NOT NULL, code text, note text, slug text);
            CREATE UNIQUE INDEX accounts_tenant_lower_email ON accounts (tenant_id, lower(email));
            CREATE UNIQUE INDEX accounts_code_incl ON accounts (code) INCLUDE (note);
            CREATE UNIQUE INDEX accounts_slug ON accounts (slug);
            CREATE UNIQUE INDEX accounts_tenant_slug ON accounts (tenant_id, slug);
        `);
    });
    afterAll(async () => { await db.close(); });

    it("lists the key columns of an index, and no index with an expression key", async () => {
        const { rows } = await db.query<{ constraint_name: string; column_names: string[] }>(UNIQUE_CONSTRAINTS_QUERY, ["public"]);
        expect(Object.fromEntries(rows.map(row => [row.constraint_name, row.column_names]))).toEqual({
            accounts_code_incl: ["code"],
            accounts_slug: ["slug"],
            accounts_tenant_slug: ["tenant_id", "slug"]
        });
    });
});
