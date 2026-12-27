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
 * `rls.identity: "supabase"` compiles such a rule as it stands. Without it, the
 * boot, `db migrate` and `db push` stop here before they replace one. A run
 * with it stamps the policies, so a stamp does not make them Corabase's to
 * move: a laptop or a CI job without the declaration would.
 */
import type { CompiledTable, SecurityRule } from "@corabase/types";
import { getPolicyNamesForRule, toPostgresIdentifier } from "@corabase/utils";

import { isPolicyStamp, type Queryable } from "../security/policy-drift";
import { rawSqlIn } from "../security/rls-enforcement";
import { planTablePolicies } from "./generate-postgres-ddl-logic";
import { callsSupabaseAuth } from "./introspect-foreign";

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

/** Every piece of SQL a rule was written with. */
const sqlOf = (rule: SecurityRule): string[] =>
    [rule.using, rule.withCheck, ...rawSqlIn(rule.condition), ...rawSqlIn(rule.check)].flatMap(sql => typeof sql === "string" ? [sql] : []);

/** `schema.table` and a policy name, as Postgres would shorten it. */
export const policyKey = (table: string, name: string): string => JSON.stringify([table, toPostgresIdentifier(name)]);

/**
 * The policies the rules would move from Supabase's functions to Corabase's.
 *
 * Not one Corabase stamped whose rule does not call `auth.uid()`: that rule was
 * edited, or its policy is from before 1.0, and the move is what it says.
 */
export async function rewrittenSupabasePolicies(client: Queryable, compiledTables: readonly CompiledTable[]): Promise<RewrittenSupabasePolicy[]> {
    const { rows } = await client.query<{ table: string; name: string; comment: string | null }>(SUPABASE_POLICIES_SQL);
    if (rows.length === 0) return [];
    const moved = new Set(planTablePolicies(compiledTables).flatMap(plan => plan.policies
        .filter(policy => policy.statements.some(statement => CORABASE_CALLER.test(statement)))
        .map(policy => policyKey(plan.qualified, policy.name))));
    const asksSupabase = new Set(compiledTables.flatMap(({ descriptor: { schema, table, rls } }) => rls.rules
        .filter(rule => sqlOf(rule).some(callsSupabaseAuth))
        .flatMap(rule => getPolicyNamesForRule(rule, table).map(name => policyKey(`${schema ?? "public"}.${table}`, name)))));
    return rows
        .filter(row => moved.has(policyKey(row.table, row.name)) && (!isPolicyStamp(row.comment) || asksSupabase.has(policyKey(row.table, row.name))))
        .map(({ table, name }) => ({ table, name }));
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

const quoted = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;

/**
 * What they are, what replacing them does, and the two ways on. A database on
 * migrations leaves Supabase by dropping them: `db migrate` then writes the
 * new ones, and a push would run ahead of its history.
 */
export function rewrittenSupabasePolicyLines(policies: readonly RewrittenSupabasePolicy[], command: "push" | "migrate" = "push"): string[] {
    const one = policies.length === 1;
    const leaving = command === "push"
        ? ["If none of its clients uses this database any more, `cora db push --allow-destructive` replaces them."]
        : [
            "If none of its clients uses this database any more, drop them and run `cora db migrate` again, which writes the new ones:",
            ...policies.map(({ table, name }) => `  DROP POLICY ${quoted(name)} ON ${table.split(".").map(quoted).join(".")};`)
        ];
    return [
        `${policies.length} ${one ? "policy calls" : "policies call"} Supabase's auth.uid(), and the rules in backend/schema would put cora.uid() in its place.`,
        `That one is empty for Supabase's own clients (supabase-js, PostgREST), so ${one ? "the policy" : "the policies"} would refuse them their rows:`,
        ...policies.map(policy => `  ${policy.table} → "${policy.name}"`),
        "If Supabase stays on this database, declare that in backend/resources.ts, and the policies keep auth.uid():",
        ...SUPABASE_RLS_DECLARATION.map(line => `  ${line}`),
        "If it is declared, the rules themselves say cora.uid(): write auth.uid() there, as the database has it.",
        ...leaving
    ];
}
