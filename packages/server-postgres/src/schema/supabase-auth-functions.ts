/**
 * Rules that keep Supabase's `auth.uid()` (`rls.identity: "supabase"`), on a
 * database that does not have it, or not for that column.
 *
 * Up to 0.44 every such rule compiled to `cora.uid()` with a cast, which held
 * on a text column and on a laptop's database with no `auth` schema. Kept as it
 * is, it does not, and a boot had dropped the old policy by the time Postgres
 * refused the new one.
 */
import type { CompiledTable } from "@corabase/types";

import type { Queryable } from "../security/policy-drift";
import { extractPgError } from "../utils/pg-error-utils";
import { planTablePolicies } from "./generate-postgres-ddl-logic";
import { callsSupabaseAuth } from "./introspect-foreign";
import { policyKey, type RewrittenSupabasePolicy } from "./supabase-policies-kept";

/**
 * Supabase's four functions, where the database has no `auth` schema at all:
 * the local or preview copy of a project. They read what
 * `identity: "supabase"` sets for each request, as Supabase's do. A database
 * that has the schema, whoever made it, is left as it is.
 */
export const SUPABASE_AUTH_STAND_IN_SQL = `DO $cora_supabase_auth$
BEGIN
    IF to_regnamespace('auth') IS NOT NULL THEN RETURN; END IF;
    CREATE SCHEMA auth;
    COMMENT ON SCHEMA auth IS 'Made by Corabase in place of the one Supabase has, for rules that call its functions (rls.identity "supabase").';
    CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS
        $f$ SELECT nullif(coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'), '')::uuid $f$;
    CREATE FUNCTION auth.role() RETURNS text LANGUAGE sql STABLE AS
        $f$ SELECT coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role') $f$;
    CREATE FUNCTION auth.email() RETURNS text LANGUAGE sql STABLE AS
        $f$ SELECT coalesce(nullif(current_setting('request.jwt.claim.email', true), ''), nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'email') $f$;
    CREATE FUNCTION auth.jwt() RETURNS jsonb LANGUAGE sql STABLE AS
        $f$ SELECT coalesce(nullif(current_setting('request.jwt.claims', true), ''), '{}')::jsonb $f$;
    GRANT USAGE ON SCHEMA auth TO PUBLIC;
EXCEPTION
    -- Another process made it first, or this login may not: the policy says so then.
    WHEN duplicate_schema OR duplicate_function OR unique_violation OR insufficient_privilege THEN NULL;
END
$cora_supabase_auth$;`;

/** The planned policies that call Supabase's functions; only `identity: "supabase"` leaves such a call in one. */
const onSupabaseAuth = (compiledTables: readonly CompiledTable[]): { table: string; name: string; create: string }[] =>
    planTablePolicies(compiledTables).flatMap(plan => plan.policies.flatMap(({ name, statements }) => {
        const create = statements.find(statement => /^\s*CREATE POLICY/i.test(statement));
        return create && callsSupabaseAuth(create) ? [{ table: plan.qualified, name, create }] : [];
    }));

/** Make Supabase's functions where a rule calls them and the database has no `auth` schema. */
export async function ensureSupabaseAuth(client: Queryable, compiledTables: readonly CompiledTable[]): Promise<void> {
    if (onSupabaseAuth(compiledTables).length > 0) await client.query(SUPABASE_AUTH_STAND_IN_SQL);
}

/** A policy the database would refuse, with what it said. */
export interface RefusedSupabasePolicy extends RewrittenSupabasePolicy {
    error: string;
}

/** The policies that call none of Supabase's functions. */
const OTHER_POLICIES_SQL = `
    SELECT n.nspname || '.' || c.relname AS "table", p.polname AS name
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE NOT EXISTS (
        SELECT 1 FROM pg_depend d
        JOIN pg_proc f ON f.oid = d.refobjid
        JOIN pg_namespace fn ON fn.oid = f.pronamespace
        WHERE d.classid = 'pg_policy'::regclass AND d.objid = p.oid AND d.refclassid = 'pg_proc'::regclass AND fn.nspname = 'auth'
    )`;

/** No such function or operator, no such schema, a wrong type. */
const DOES_NOT_FIT = ["42883", "3F000", "42804"];

/**
 * The policies this database holds in another form and would refuse in the one
 * that calls Supabase's functions. Each is tried in a statement that always
 * fails, so nothing of it stays.
 */
export async function refusedSupabasePolicies(client: Queryable, compiledTables: readonly CompiledTable[]): Promise<RefusedSupabasePolicy[]> {
    const wanted = onSupabaseAuth(compiledTables);
    if (wanted.length === 0) return [];
    const { rows } = await client.query<{ table: string; name: string }>(OTHER_POLICIES_SQL);
    const inAnotherForm = new Set(rows.map(row => policyKey(row.table, row.name)));
    const refused: RefusedSupabasePolicy[] = [];
    for (const { table, name, create } of wanted) {
        if (!inAnotherForm.has(policyKey(table, name))) continue;
        const probe = create.replace(/^(\s*CREATE POLICY\s+)"(?:[^"]|"")+"/i, "$1\"cora_policy_probe\"");
        try {
            await client.query(`DO $cora_try$ BEGIN
                PERFORM set_config('lock_timeout', '2s', true);
                EXECUTE $cora_made$${SUPABASE_AUTH_STAND_IN_SQL}$cora_made$;
                EXECUTE $cora_made$${probe}$cora_made$;
                RAISE EXCEPTION 'tried';
            END $cora_try$`);
        } catch (err) {
            const answer = extractPgError(err);
            // A function of Corabase's own that is missing is one this run has yet to make.
            if (answer?.code && DOES_NOT_FIT.includes(answer.code) && !/\bcora\./.test(answer.message)) {
                refused.push({ table, name, error: answer.message });
            }
        }
    }
    return refused;
}

/** Which rules, what Postgres said, and how to write one. */
export function refusedSupabasePolicyLines(policies: readonly RefusedSupabasePolicy[]): string[] {
    return [
        "Under rls.identity \"supabase\" a rule that calls auth.uid() keeps that function, and this database refuses:",
        ...policies.map(policy => `  ${policy.table} → "${policy.name}": ${policy.error}`),
        "auth.uid() is a uuid: beside a text column, write auth.uid()::text in the rule. The policies in force stay until then."
    ];
}
