/**
 * What `cora db push` will do to row-level security, read before it does it.
 *
 * Atlas has no model for a policy: its free tier neither plans nor reads one.
 * So its plan, which was everything `db push --dry-run` showed, never named
 * one. After `schema introspect` on a database whose tables had policies of
 * their own and no admin baseline, the dry run said "No changes: the database
 * already matches these tables", and the push then created eight
 * `<table>_default_admin_*` policies that let an admin read and write every
 * row.
 *
 * The plan is the push's own steps, read instead of run:
 *
 * - **RLS switched on:** the tables `lockTables` switches on
 *   ({@link tablesRlsWouldEnable}).
 * - **Policies created and replaced:** `policies.sql`, which DROPs and CREATEs
 *   every declared policy, against the database as `checkPolicyDrift` reads
 *   it: by name, `TO` list, command, mode and which clauses there are. Text
 *   is compared through the stamp the push and every boot write
 *   ({@link readPolicyStamps}), which is what catches a rule whose SQL changed
 *   under the same name. Where the stamp does not match, or there is none (a
 *   policy `db migrate` or a hand made), the policy is made again under a probe
 *   name and rolled back ({@link probePolicies}): one Postgres would
 *   store exactly as it is now is no change. Only one that could not be probed
 *   is listed as unstamped.
 * - **Policies dropped and kept:** {@link partitionOrphans}, which is how the
 *   push's reconcile step decides. With `--prune-policies`, the kept ones on
 *   declared tables are dropped too ({@link prunablePolicies}).
 */
import { CORABASE_USER_ROLE } from "@corabase/common";
import { CORABASE_ADMIN_REQUEST_ROLE, CORABASE_ADMIN_ROLE, type CompiledTable } from "@corabase/types";
import {
    checkPolicyDrift,
    expectedPolicies,
    partitionOrphans,
    resolveAdminPolicies,
    type AdminPoliciesExpectation,
    type PolicyRef,
    type Queryable
} from "../security/policy-drift";
import { probePolicies, readPolicyStamps, tablesRlsWouldEnable } from "./ensure-policies";
import { describePrunedPolicy, prunablePolicies } from "./prune-policies";

export interface PolicyPushPlan {
    /** Declared tables in the database with row-level security off, as `schema.table`: the push switches it on. */
    enableRls: string[];
    /** Logins that read or write a table of {@link enableRls} without owning it, and so get only the rows a policy gives them once it is on. */
    restricted: { login: string; tables: string[] }[];
    /** Declared policies the database does not have: the push creates them. */
    create: PolicyRef[];
    /** Declared policies the database has under the same name, defined otherwise: the push replaces them. */
    replace: { policy: PolicyRef; why: string[] }[];
    /** Policies Corabase wrote for a rule edited or removed since: the push drops them. */
    drop: PolicyRef[];
    /** Policies no table describes, which the push leaves in force. */
    keep: PolicyRef[];
    /** Of {@link keep}, the ones `--prune-policies` would drop: on declared tables, outside the `cora` schema. */
    prunable: PolicyRef[];
    /** Policies on declared tables that no table describes, which `--prune-policies` makes the push drop. */
    prune: PolicyRef[];
    /** Declared policies the database has with no stamp of Corabase's: re-created from their rules, changed or not. */
    unstamped: PolicyRef[];
}

const keyOf = (p: PolicyRef): string => `${p.schema}.${p.table}.${p.name}`;

/** What a stamp that no longer matches says. */
const STALE = "its rule, or the policy itself, has changed since Corabase wrote it";

/** What a policy with no stamp, whose rule stores something else, says. */
const UNSTAMPED_DIFFERS = "it carries no stamp of Corabase's, and its rule defines it otherwise";

/** What a policy today's rule wrote, and which holds something else now, says. */
const ALTERED = "it was altered by hand since Corabase wrote it";

const WHY = { changed: STALE, unstamped: UNSTAMPED_DIFFERS, altered: ALTERED } as const;

/** A declared policy the database does not hold, or may not hold, as its rule makes it. */
export interface PolicyDefinitionDifference {
    policy: PolicyRef;
    /** How it differs. Absent when its rule could not be tried, so nobody can tell. */
    differs?: { why: string; declared: string; stored: string };
    /** What its stamp says. */
    state: "stale" | "unstamped";
}

/**
 * The declared policies the database holds whose definition is not, or may not
 * be, the one their rule makes: what a push would write otherwise.
 *
 * The stamp settles a policy as Corabase wrote it. Any other is asked of
 * Postgres (`probePolicies`), which spells both in its own words, so one that is
 * only written differently is no difference.
 */
export async function comparePolicyDefinitions(
    client: Queryable,
    compiledTables: readonly CompiledTable[],
    options: { searchPath?: string; adminRoleAvailable: boolean; lockTimeoutMs?: number; except?: ReadonlySet<string> }
): Promise<PolicyDefinitionDifference[]> {
    const { searchPath, adminRoleAvailable, lockTimeoutMs, except } = options;
    const stamps = await underSearchPath(client, searchPath, () => readPolicyStamps(client, compiledTables, { adminRoleAvailable }));
    const unsure: { policy: PolicyRef; state: "stale" | "unstamped" }[] = [];
    for (const policy of expectedPolicies(compiledTables, adminRoleAvailable)) {
        if (except?.has(keyOf(policy))) continue;
        const state = stamps.get(`${policy.schema}.${policy.table}`)?.get(policy.name);
        if (state === "stale" || state === "unstamped") unsure.push({ policy, state });
    }
    if (unsure.length === 0) return [];
    const probed = await probePolicies(client, compiledTables, unsure.map(entry => entry.policy), { searchPath, adminRoleAvailable, lockTimeoutMs });
    return unsure.flatMap(({ policy, state }) => {
        const answer = probed.get(keyOf(policy));
        if (!answer) return [{ policy, state }];
        return answer.same ? [] : [{ policy, state, differs: { why: WHY[answer.why], declared: answer.declared, stored: answer.stored } }];
    });
}

/**
 * Read the plan.
 *
 * @param options.searchPath the `search_path` the stamps were written under
 *        when the connection's own differs — the one `db push` stamps under.
 *        See {@link readPolicyStamps}.
 * @param options.adminRoleAvailable where the push writes the server-or-admin
 *        policies (`TO cora_admin`, or `TO public` where the admin switch is
 *        not live); `"detect"` reads it off the database. Left out, as compiled.
 * @param options.prunePolicies `--prune-policies`: the policies on declared
 *        tables that no table describes are dropped, not kept.
 */
export async function planPolicyPush(
    client: Queryable,
    compiledTables: readonly CompiledTable[],
    options: { searchPath?: string; adminRoleAvailable?: AdminPoliciesExpectation; prunePolicies?: boolean } = {}
): Promise<PolicyPushPlan> {
    const adminRoleAvailable = await resolveAdminPolicies(client, options.adminRoleAvailable);
    const drift = await checkPolicyDrift(client, compiledTables, { adminRoleAvailable });
    const { dropped, kept } = partitionOrphans(drift, compiledTables);
    const enableRls = await tablesRlsWouldEnable(client, compiledTables);
    const restricted = await loginsRlsWouldRestrict(client, enableRls);

    // One that only leaves its check unsaid may do just what the rule does.
    const unsaid = new Map(drift.diverged.filter(({ expected, actual, differences }) => differences.length === 1 && expected.checkRepeatsUsing
        && actual.hasUsing && !actual.hasWithCheck && (actual.command === "ALL" || actual.command === "UPDATE")).map(d => [keyOf(d.expected), d.differences]));
    const diverged = drift.diverged.filter(d => !unsaid.has(keyOf(d.expected)));
    const replace = diverged.map(d => ({ policy: d.expected, why: d.differences }));
    const settled = new Set([...drift.missing, ...diverged.map(d => d.expected)].map(keyOf));
    const unstamped: PolicyRef[] = [];
    for (const { policy, state, differs } of await comparePolicyDefinitions(client, compiledTables, { searchPath: options.searchPath, adminRoleAvailable, except: settled })) {
        if (differs) replace.push({ policy, why: [differs.why] });
        else if (unsaid.has(keyOf(policy))) replace.push({ policy, why: unsaid.get(keyOf(policy)) ?? [] });
        else if (state === "stale") replace.push({ policy, why: [STALE] });
        else unstamped.push(policy);
    }

    const prunable = prunablePolicies(kept, compiledTables);
    if (options.prunePolicies) {
        const pruned = new Set(prunable.map(keyOf));
        return { enableRls, restricted, create: drift.missing, replace, drop: dropped, keep: kept.filter(p => !pruned.has(keyOf(p))), prunable: [], prune: prunable, unstamped };
    }
    return { enableRls, restricted, create: drift.missing, replace, drop: dropped, keep: kept, prunable, prune: [], unstamped };
}

/**
 * The logins row-level security on `tables` would apply to: another app's own
 * role, a reporting tool's. Its owner, a member of it, a superuser and a role
 * with BYPASSRLS read past it, as Postgres has it.
 */
async function loginsRlsWouldRestrict(client: Queryable, tables: readonly string[]): Promise<PolicyPushPlan["restricted"]> {
    if (tables.length === 0) return [];
    const { rows } = await client.query<{ login: string; name: string }>(
        `SELECT r.rolname AS login, n.nspname || '.' || c.relname AS name
           FROM pg_class c
           JOIN pg_namespace n ON n.oid = c.relnamespace
           JOIN pg_roles r ON r.rolcanlogin AND NOT r.rolsuper AND NOT r.rolbypassrls
          WHERE c.relkind IN ('r', 'p') AND n.nspname || '.' || c.relname = ANY($1::text[])
            AND NOT pg_has_role(r.oid, c.relowner, 'USAGE')
            AND EXISTS (
                -- As itself, or as a role it can switch to: Supabase's API signs in as "authenticator", which inherits nothing.
                SELECT 1 FROM pg_roles m
                 WHERE (m.oid = r.oid OR (pg_has_role(r.oid, m.oid, 'MEMBER') AND m.rolname <> ALL($2::text[])))
                   AND NOT m.rolsuper AND NOT m.rolbypassrls AND NOT pg_has_role(m.oid, c.relowner, 'USAGE')
                   AND has_schema_privilege(m.oid, n.oid, 'USAGE')
                   AND (has_table_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE, DELETE') OR has_any_column_privilege(m.oid, c.oid, 'SELECT, INSERT, UPDATE'))
            )
          ORDER BY 1, 2`,
        [[...tables], [CORABASE_USER_ROLE, CORABASE_ADMIN_ROLE, CORABASE_ADMIN_REQUEST_ROLE]]
    );
    const byLogin = new Map<string, string[]>();
    for (const { login, name } of rows) byLogin.set(login, [...byLogin.get(login) ?? [], name]);
    return [...byLogin].map(([login, names]) => ({ login, tables: names }));
}

/** What {@link PolicyPushPlan.restricted} means for whoever runs those logins; empty when there are none. */
function restrictedLines(plan: PolicyPushPlan): string[] {
    if (plan.restricted.length === 0) return [];
    const named = (tables: string[]): string => tables.length > 5 ? `${tables.slice(0, 5).join(", ")} and ${tables.length - 5} more` : tables.join(", ");
    return [
        "  ⚠️  Other logins use tables this switches row-level security on for. They then get only the",
        "  rows a policy gives them, which is none where every policy is for Corabase's own requests:",
        ...plan.restricted.map(({ login, tables }) => `       ${login}: ${named(tables)}`),
        "  To leave a table as it is for them, declare `rls: \"unmanaged\"` on it: Corabase then enforces no rows on it either."
    ];
}

/** Whether the push would change any row-level security. Kept and unstamped policies are not changes. */
export function policyPlanChanges(plan: PolicyPushPlan): boolean {
    return plan.enableRls.length + plan.create.length + plan.replace.length + plan.drop.length + plan.prune.length > 0;
}

const describe = (p: PolicyRef): string => `${p.schema}.${p.table} → "${p.name}" (${p.command} TO ${p.roles.join(", ")})`;

/**
 * The plan as `db push --dry-run` prints it: `changes`, what the push does,
 * and `notes`, what it leaves or cannot tell. Both empty when there is
 * nothing to say.
 */
export function formatPolicyPushPlan(plan: PolicyPushPlan): { changes: string[]; notes: string[] } {
    const changes: string[] = [];
    if (policyPlanChanges(plan)) {
        changes.push("  Planned row-level security changes:");
        for (const table of plan.enableRls) changes.push(`       switch RLS on   ${table}`);
        for (const p of plan.create) changes.push(`       create policy   ${describe(p)}`);
        for (const { policy, why } of plan.replace) changes.push(`       replace policy  ${describe(policy)}: ${why.join("; ")}`);
        for (const p of plan.drop) changes.push(`       drop policy     ${describe(p)}, left by a rule edited or removed since`);
        for (const p of plan.prune) changes.push(`       drop policy     ${describePrunedPolicy(p)}, which no table declares (--prune-policies)`);
        if (plan.prune.length > 0) {
            changes.push("  Dropping a policy changes who can read and write the table's rows: the push asks first,");
            changes.push("  and without a terminal it needs --allow-destructive.");
        }
        changes.push(...restrictedLines(plan));
    }

    const notes: string[] = [];
    if (plan.unstamped.length > 0) {
        notes.push(`  ${plan.unstamped.length} declared ${plan.unstamped.length === 1 ? "policy carries" : "policies carry"} ` +
            "no stamp of Corabase's, so the push re-creates each from its rule");
        notes.push("  and cannot tell beforehand whether that changes it:");
        for (const p of plan.unstamped) notes.push(`       ${describe(p)}`);
    }
    if (plan.keep.length > 0) {
        notes.push("  Policies in the database that no table describes, which the push leaves in force:");
        for (const p of plan.keep) notes.push(`       ${describe(p)}`);
        if (plan.prunable.length > 0) {
            notes.push(`  \`cora db push --prune-policies\` drops the ${plan.prunable.length === 1 ? "one" : plan.prunable.length} on tables backend/schema declares; ` +
                "it never touches a table it does not declare.");
        }
    }
    return { changes, notes };
}

/** What the push itself says: the counts in one line, and {@link PolicyPushPlan.restricted}; or `null` when it changes no row-level security. */
export function summarizePolicyPushPlan(plan: PolicyPushPlan): string | null {
    if (!policyPlanChanges(plan)) return null;
    const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
    const parts = [
        plan.create.length > 0 ? count(plan.create.length, "policy to create", "policies to create") : "",
        plan.replace.length > 0 ? `${plan.replace.length} to replace` : "",
        plan.drop.length > 0 ? `${plan.drop.length} to drop` : "",
        plan.prune.length > 0 ? `${plan.prune.length} no table declares to drop (--prune-policies)` : "",
        plan.enableRls.length > 0 ? `RLS to switch on for ${count(plan.enableRls.length, "table", "tables")}` : ""
    ].filter(Boolean);
    return [`  Row-level security: ${parts.join(", ")}. \`cora db push --dry-run\` lists them.`, ...restrictedLines(plan)].join("\n");
}

/**
 * Run `read` under `searchPath`, set for one transaction and gone after it, or
 * as the connection is when there is none to set.
 */
export async function underSearchPath<T>(client: Queryable, searchPath: string | undefined, read: () => Promise<T>): Promise<T> {
    if (!searchPath) return read();
    await client.query("BEGIN");
    try {
        await client.query(`SET LOCAL search_path TO ${searchPath}`);
        const result = await read();
        await client.query("COMMIT");
        return result;
    } catch (err) {
        await client.query("ROLLBACK").catch(() => undefined);
        throw err;
    }
}
