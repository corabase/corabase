/**
 * A table served without code takes its settings from `cora.table_meta`, which
 * names columns. `tenant_id` is `tenantId` in the API, so beside a column that
 * is called `tenantId` in SQL the name says two, and the first was taken: the
 * rows were kept apart by a column nobody meant.
 */
import { PGlite } from "@electric-sql/pglite";
import { introspectTables } from "../src/schema/introspect-tables";
import { applyTableMetaOverlays, type TableMetaRow } from "../src/schema/table-meta-overlay";
import { queryable } from "./helpers/adopted-database";

const settings = (over: Partial<TableMetaRow>): TableMetaRow => ({
    schema_name: "public", table_name: "docs", slug: null, exposed: true, description: null, soft_delete_column: null, history_enabled: false,
    tenant_column: null, tenant_source: null, tenant_bypass_roles: null, search_config: null, column_access: null, column_storage: null,
    private_columns: null, readonly_columns: null, ...over
});

it("reads a column's name in SQL before the API's", async () => {
    const db = new PGlite();
    await db.exec(`CREATE TABLE docs (id int PRIMARY KEY, tenant_id text, "tenantId" text, deleted_at timestamptz); ALTER TABLE docs ENABLE ROW LEVEL SECURITY;`);
    const { tables } = await introspectTables(queryable(db), "public");
    const overlaid = (over: Partial<TableMetaRow>) => applyTableMetaOverlays(tables, new Map([["docs", settings(over)]]))[0];
    const columnOf = (key: string | undefined) => tables[0].columns.find(column => column.key === key)?.column;
    for (const name of ["tenantId", "tenant_id"]) {
        expect(columnOf(overlaid({ tenant_column: name, tenant_source: { claim: "org" } }).tenant?.field)).toBe(name);
        expect(overlaid({ private_columns: [name] }).columns.filter(column => column.private).map(column => column.column)).toEqual([name]);
        expect(overlaid({ column_access: { [name]: { read: ["admin"] } } }).columns.filter(column => column.access).map(column => column.column)).toEqual([name]);
    }
    // Where it says one column only, either name will do.
    for (const name of ["deletedAt", "deleted_at"]) expect(columnOf(overlaid({ soft_delete_column: name }).softDelete?.field)).toBe("deleted_at");
    await db.close();
});
