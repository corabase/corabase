import { CORABASE_USER_ROLE } from "@corabase/common";
import { adminRequestRoleFor, CORABASE_SCHEMA, LEGACY_CORABASE_USER_ROLE } from "@corabase/types";

const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** The rows of an `executeSql` answer, whichever of its two shapes it came in. */
function rowsOf(result: unknown): unknown[] {
    if (Array.isArray(result)) return result;
    if (result && typeof result === "object" && "rows" in result && Array.isArray(result.rows)) return result.rows;
    return [];
}

function textOf(row: unknown, column: string): string | undefined {
    if (!row || typeof row !== "object") return undefined;
    const value: unknown = Reflect.get(row, column);
    return typeof value === "string" ? value : undefined;
}

/**
 * The tables of Corabase's own schema, without row-level security, that a role
 * a request runs as (or PUBLIC, and so every role) holds a privilege on.
 *
 * Corabase keeps its own tables there and takes the request roles off them, so
 * RLS has nothing to protect on those. But the project's tables live there too
 * (`cora.users`, any table declared with `schema: "cora"`), and a grant made by
 * hand opens one of ours: the name says neither, so the database is asked.
 *
 * `undefined` when it could not say: the caller must not call them closed.
 */
export async function readReachableOwnTables(executeSql: (sql: string) => Promise<unknown>): Promise<ReadonlySet<string> | undefined> {
    // The names a provisioning boot recorded; a database from before that ran as the default ones.
    const recorded = await executeSql(`SELECT value FROM "${CORABASE_SCHEMA}"."schema_meta" WHERE key IN ('request_roles', 'legacy_request_roles')`)
        .then(rowsOf, () => []);
    const names = recorded.flatMap(row => (textOf(row, "value") ?? "").split(",")).map(name => name.trim()).filter(Boolean);
    const roles = names.length > 0 ? names : [CORABASE_USER_ROLE, LEGACY_CORABASE_USER_ROLE];
    const asked = [...new Set(roles.flatMap(role => [role, adminRequestRoleFor(role)]))];
    const holds = (role: string): string =>
        `(has_table_privilege(${role}, c.oid, 'SELECT, INSERT, UPDATE, DELETE') OR has_any_column_privilege(${role}, c.oid, 'SELECT, INSERT, UPDATE'))`;
    try {
        const reachable = await executeSql(`
            SELECT c.relname AS reachable
            FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = ${literal(CORABASE_SCHEMA)}
              AND c.relkind IN ('r', 'p')
              AND NOT c.relrowsecurity
              AND (${holds("'public'")}
                   OR EXISTS (SELECT 1 FROM pg_roles r WHERE r.rolname IN (${asked.map(literal).join(", ")}) AND ${holds("r.oid")}))
        `);
        return new Set(rowsOf(reachable).map(row => textOf(row, "reachable")).filter((name): name is string => name !== undefined));
    } catch (e) {
        console.warn("Could not read who holds privileges on the tables of Corabase's schema:", e);
        return undefined;
    }
}
