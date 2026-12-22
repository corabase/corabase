/**
 * Tables in PGlite with the policies a boot writes for them, and a caller to
 * read them as: the planner's DDL, `ensureTablePolicies`, and each statement
 * run with the settings a request's transaction gets, as the request role (the database's
 * owner bypasses row-level security).
 */
import { PGlite } from "@electric-sql/pglite";
import { compileSchema } from "@corabase/common";
import { adminRequestRoleFor, CORABASE_ADMIN_ROLE, type AnyTableDef, type CompiledTable } from "@corabase/types";

import { ensureTablePolicies, type PolicyEnsureResult } from "../../src/schema/ensure-policies";
import type { Queryable } from "../../src/schema/ensure-tables";
import { planSchema } from "../../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl";
import { RLS_BOOTSTRAP_STATEMENTS } from "../../src/schema/rls-bootstrap-sql";
import { authContextStatement, CORABASE_USER_ROLE } from "../../src/security/rls-enforcement";
import type { RequestIdentity } from "../../src/security/rls-settings";

export type PolicyRow = Record<string, unknown>;

/** Who runs a statement: the identity a request carries. */
export interface PolicyCaller {
    uid: string;
    roles: string[];
    claims?: Record<string, unknown>;
}

const ADMIN_REQUEST_ROLE = adminRequestRoleFor(CORABASE_USER_ROLE);

const IDENTITY: RequestIdentity = {
    roleFor: () => CORABASE_USER_ROLE,
    settingsFor: () => [],
    adminRoleFor: () => ADMIN_REQUEST_ROLE
};

/** A connection as the boot has it: several statements in one string are one transaction. */
export const bootConnection = (db: PGlite): Queryable => ({
    async query<T>(text: string): Promise<{ rows: T[] }> {
        const results = await db.exec(text);
        // `Queryable.query<T>` lets its caller name the row type; PGlite's `exec` answers untyped rows.
        return { rows: (results[results.length - 1]?.rows ?? []) as T[] };
    }
});

/** The roles, the `cora` functions, and each table's DDL — no policies yet. */
export async function policyDatabase(defs: readonly AnyTableDef[]): Promise<{ db: PGlite; compiled: CompiledTable[] }> {
    const compiled = compileSchema(defs);
    const db = new PGlite();
    await db.waitReady;
    for (const statement of RLS_BOOTSTRAP_STATEMENTS) await db.exec(statement);
    await db.exec(`
        CREATE ROLE ${CORABASE_USER_ROLE} NOLOGIN;
        CREATE ROLE ${CORABASE_ADMIN_ROLE} NOLOGIN NOINHERIT;
        CREATE ROLE ${ADMIN_REQUEST_ROLE} NOLOGIN NOINHERIT;
        GRANT ${CORABASE_USER_ROLE}, ${CORABASE_ADMIN_ROLE} TO ${ADMIN_REQUEST_ROLE} WITH INHERIT TRUE, SET FALSE;
        GRANT USAGE ON SCHEMA public, cora TO ${CORABASE_USER_ROLE};
    `);
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    await grantTables(db);
    return { db, compiled };
}

/** The request role's grants, on every schema but the system's and Corabase's own. */
export async function grantTables(db: PGlite): Promise<void> {
    const { rows } = await db.query<{ name: string }>(
        "SELECT nspname AS name FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('information_schema', 'cora')"
    );
    for (const { name } of rows) {
        await db.exec(`
            GRANT USAGE ON SCHEMA "${name}" TO ${CORABASE_USER_ROLE};
            GRANT ALL ON ALL TABLES IN SCHEMA "${name}" TO ${CORABASE_USER_ROLE};
            GRANT ALL ON ALL SEQUENCES IN SCHEMA "${name}" TO ${CORABASE_USER_ROLE};
        `);
    }
}

export interface PolicyStand {
    db: PGlite;
    compiled: CompiledTable[];
    connection: Queryable;
    result: PolicyEnsureResult;
}

/** {@link policyDatabase}, with the tables' policies applied as a boot applies them. */
export async function policyStand(defs: readonly AnyTableDef[], prepare?: (db: PGlite) => Promise<unknown>): Promise<PolicyStand> {
    const { db, compiled } = await policyDatabase(defs);
    await prepare?.(db);
    const connection = bootConnection(db);
    const result = await ensureTablePolicies(connection, compiled);
    return { db, compiled, connection, result };
}

/** The rows a statement answers for `caller`; committed. Throws Postgres's own error. */
export async function runAs(db: PGlite, caller: PolicyCaller, statement: string): Promise<PolicyRow[]> {
    return db.transaction(async tx => {
        const context = authContextStatement(caller, IDENTITY);
        await tx.query(context.text, context.values);
        return (await tx.query<PolicyRow>(statement)).rows;
    });
}
