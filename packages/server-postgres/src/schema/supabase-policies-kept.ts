/**
 * A Supabase database's own policies, which its app still depends on.
 *
 * Before 1.0 `auth.uid()` was Corabase's own function, so a rule that calls it
 * compiles to `cora.uid()`. On a database Supabase also serves, that name is
 * Supabase's: `cora schema introspect` read `created_by = auth.uid()`, and the
 * first push or boot replaced the policy with one on `cora.uid()`, which is
 * empty for supabase-js and PostgREST. The app that owned the database could no
 * longer reach its own rows.
 *
 * `rls.identity: "supabase"` compiles such a rule as it stands. Without it,
 * nothing replaces a policy Corabase did not write: the boot, `db migrate` and
 * `db push` stop here first.
 */
import type { CompiledTable } from "@corabase/types";

import { isPolicyStamp, type Queryable } from "../security/policy-drift";
import { planTablePolicies } from "./generate-postgres-ddl-logic";

/** A policy the rules would move off Supabase's functions, as the messages name it. */
export interface RewrittenSupabasePolicy {
    /** `schema.table`. */
    table: string;
    name: string;
}

/**
 * The policies that call `auth.uid()` or `auth.jwt()`, where `auth.uid()` is
 * Supabase's: it returns uuid. The one Corabase made before 1.0 returned text.
 */
const SUPABASE_POLICIES_SQL = `
    SELECT n.nspname || '.' || c.relname AS "table", p.polname AS name, obj_description(p.oid, 'pg_policy') AS comment
    FROM pg_policy p
    JOIN pg_class c ON c.oid = p.polrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE EXISTS (
        SELECT 1 FROM pg_depend d
        JOIN pg_proc f ON f.oid = d.refobjid
        JOIN pg_namespace fn ON fn.oid = f.pronamespace
        WHERE d.classid = 'pg_policy'::regclass AND d.objid = p.oid AND d.refclassid = 'pg_proc'::regclass
          AND fn.nspname = 'auth' AND f.proname IN ('uid', 'jwt') AND f.pronargs = 0
    ) AND EXISTS (
        SELECT 1 FROM pg_proc f JOIN pg_namespace fn ON fn.oid = f.pronamespace
        WHERE fn.nspname = 'auth' AND f.proname = 'uid' AND f.pronargs = 0 AND f.prorettype = 'uuid'::regtype
    )
    ORDER BY 1, 2`;

/** Corabase's own caller functions, in the SQL a rule compiles to. */
const CORABASE_CALLER = /\bcora\.(uid|jwt)\s*\(\s*\)/i;

/** The policies Corabase did not write that its rules would move from Supabase's functions to its own. */
export async function rewrittenSupabasePolicies(client: Queryable, compiledTables: readonly CompiledTable[]): Promise<RewrittenSupabasePolicy[]> {
    const { rows } = await client.query<{ table: string; name: string; comment: string | null }>(SUPABASE_POLICIES_SQL);
    const theirs = rows.filter(row => !isPolicyStamp(row.comment));
    if (theirs.length === 0) return [];
    const moved = new Set(planTablePolicies(compiledTables).flatMap(plan => plan.policies
        .filter(policy => policy.statements.some(statement => CORABASE_CALLER.test(statement)))
        .map(policy => JSON.stringify([plan.qualified, policy.name]))));
    return theirs.filter(row => moved.has(JSON.stringify([row.table, row.name]))).map(({ table, name }) => ({ table, name }));
}

/** The declaration under which Supabase's policies hold for Corabase's requests as they are. */
export const SUPABASE_RLS_DECLARATION = [
    "export const main = database({",
    "    rls: {",
    "        requestRole: { anonymous: \"anon\", signedIn: \"authenticated\" },",
    "        identity: \"supabase\",",
    "        policyTarget: \"requestRole\"",
    "    }",
    "});"
];

/** What they are, what replacing them does, and the two ways on. */
export function rewrittenSupabasePolicyLines(policies: readonly RewrittenSupabasePolicy[]): string[] {
    const one = policies.length === 1;
    return [
        `${policies.length} ${one ? "policy calls" : "policies call"} Supabase's auth.uid(), and the rules in backend/schema would put cora.uid() in its place.`,
        `That one is empty for Supabase's own clients (supabase-js, PostgREST), so ${one ? "the policy" : "the policies"} would refuse them their rows:`,
        ...policies.map(policy => `  ${policy.table} → "${policy.name}"`),
        "If Supabase stays on this database, declare that in backend/resources.ts, and the policies keep auth.uid():",
        ...SUPABASE_RLS_DECLARATION.map(line => `  ${line}`),
        "If it is declared, the rules themselves say cora.uid(): write auth.uid() there, as the database has it.",
        "If none of its clients uses this database any more, `cora db push --allow-destructive` replaces them."
    ];
}
