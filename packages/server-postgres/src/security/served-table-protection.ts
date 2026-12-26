/**
 * Whether the database protects every declared table this driver is about to
 * serve — and the refusal to serve one it does not.
 *
 * A provisioning boot leaves each declared table with row-level security on
 * and its declared policies written (or, where Postgres refuses the `ENABLE`,
 * with the request role's privileges taken back). A backend that provisions
 * nothing — `CORABASE_PROVISION=false`, `provisionSchema: false`,
 * `provision: { tables: false }`, `CORABASE_MIGRATE_ON_BOOT=none` — trusts the
 * database to be in that state already, and the database may not be: a
 * hand-written migration, a `DISABLE ROW LEVEL SECURITY` left over from
 * debugging, a restore from a dump older than the policies. With RLS off,
 * every request role that holds the schema grant reads and writes every row,
 * whatever `rls` the table declares.
 *
 * So, wherever a declared table starts being served (boot, after the policies
 * step; a live schema apply's refresh, adoption included), the catalogue is
 * read — one statement, no DDL — and a table is withheld when:
 *
 * - its row-level security is **off** (`relrowsecurity`): every row would be
 *   served to every caller; or
 * - it declares policies and the database has **none of them** (by the name
 *   the provisioning path gives each — `planTablePolicies`, the same plan, so
 *   the same derived names): RLS on with no declared policy is either a table
 *   that answers nothing, or one whose access some policy this schema does
 *   not declare decides — a stray `USING (true)` would serve every row; or
 * - a **restrictive** policy it declares is missing, or is not restrictive in
 *   the database: a restrictive policy is a gate (a tenant, an `anon` deny),
 *   and the permissive grants without it reach rows it exists to keep out; or
 * - a many-to-many **junction** it reads and writes through (declared or
 *   implicit) fails any of the above, judged by the junction's own planned
 *   policies; or
 * - a table one of its **`via`** relations passes through (a step, or a
 *   `table.column` a step joins on) fails any of the above — a declared table
 *   withheld for itself or for one of these reasons, or an implicit junction
 *   judged by its own planned policies.
 *
 * A missing **permissive** policy only narrows access (Postgres ORs the
 * permissive policies), so the table is served and the boot log warns, naming
 * the policy. A policy Corabase wrote for a rule the schema no longer has is
 * named too, the table served. Any other the schema does not declare cannot be
 * judged here — it may be the database's own business — and is `cora doctor`'s
 * to report.
 *
 * Withheld is what introspection does with a table that has RLS off: not
 * served, the statements that protect it in the log. A request for it is
 * refused naming the reason (never the SQL); nothing else stops serving.
 *
 * @module
 */
import { getTableConfig } from "drizzle-orm/pg-core";
import type { CompiledTable, TableDescriptor } from "@corabase/types";
import { DEFAULT_DATA_SOURCE_KEY, declaredDatabaseRls } from "@corabase/types";
import { compileTableDescriptors, viaJoinTableNames } from "@corabase/common";
import { toPostgresIdentifier } from "@corabase/utils";
import { logger } from "@corabase/server";
import { planTablePolicies, quoteSqlLiteral, type TablePolicyPlan } from "../schema/generate-postgres-ddl-logic";
import { planSchema } from "../schema/plan/plan-schema";
import { schemaOfTable } from "../schema/catalogue-schema";
import { LIVE_POLICY_HASH_SQL, policyStampStates } from "../schema/ensure-policies";
import { isPolicyStamp, isWrittenByCorabase } from "./policy-drift";
import type { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import type { RuntimeTable } from "../model/runtime-table";
import type { ManagedTable, RawSqlRunner } from "./rls-enforcement";

/** A declared table the database does not protect, and how to protect it. */
export interface UnprotectedServedTable {
    /** The table's slug: what it is served under. */
    slug: string;
    /** `schema.table`. */
    qualified: string;
    /**
     * What is wrong: RLS off, RLS on with none of its declared policies, or a
     * declared restrictive policy missing (or permissive in the database).
     */
    problem: "rls-off" | "no-policies" | "restrictive-missing";
    /** The statements that bring the table to what a provisioning boot leaves. */
    remediationSql: string;
    /** The declared policies the database does not have as declared, by name. */
    missingPolicies: string[];
    /** Row-level security is on there, with some policy: what reaches a row is still a policy's to say. */
    guarded: boolean;
    /**
     * Set when the table is withheld for a table one of its relations reads
     * and writes through, not for itself: that table's `schema.table` — a
     * many-to-many junction, or a table a `via` passes through (then
     * {@link via} names the relation). `qualified`, `problem`,
     * `remediationSql` and `missingPolicies` are then those of the table that
     * fails the rule (for a chain of `via`s, the first one).
     */
    junction?: string;
    /** The `via` relation of this table that passes through {@link junction}, when that is why it is withheld. */
    via?: string;
}

/** A declared table served without some of its permissive policies: access is narrower than declared. */
export interface NarrowedServedTable {
    slug: string;
    qualified: string;
    /** The declared permissive policies the database does not have. */
    missingPolicies: string[];
    /** The statements that create them. */
    remediationSql: string;
}

/** What {@link findServedTableProtection} found: tables to withhold, and tables served narrower than declared. */
export interface ServedTableProtection {
    unprotected: UnprotectedServedTable[];
    /** The ones left out of {@link unprotected} because they are served already; see `serving`. */
    kept: UnprotectedServedTable[];
    narrowed: NarrowedServedTable[];
    /**
     * Tables the database does not protect that are served anyway, because
     * their declaration does not require it (`rlsRequired: false`, or their
     * database's `rls: { required: false }`): what the boot names, not withholds.
     */
    servedUnprotected: UnprotectedServedTable[];
    /**
     * Policies Corabase wrote for a rule these tables no longer have, still in
     * the database. A provisioning boot has dropped them by now; one that
     * changes nothing serves whatever they grant, and names them.
     */
    superseded: SupersededPolicies[];
    /**
     * The tables and junctions the database does not protect, for themselves
     * and not for what they read through, and whose declaration requires it:
     * what the request role is not to be granted.
     */
    ungranted: ManagedTable[];
    /**
     * Policies there by name whose stamp does not vouch for what they say now.
     * Only with `compareDefinitions`; empty otherwise.
     */
    unconfirmed: UnconfirmedPolicies[];
}

/** One table's {@link ServedTableProtection.unconfirmed} policies. */
export interface UnconfirmedPolicies {
    /** `schema.table`. */
    qualified: string;
    /** Stamped, and the policy or its rule has changed since. */
    changed: string[];
    /** Without a stamp of Corabase's. */
    unstamped: string[];
}

/** One table's {@link ServedTableProtection.superseded} policies. */
export interface SupersededPolicies {
    /** `schema.table`. */
    qualified: string;
    policies: string[];
}

/**
 * Whether the server refuses to serve this table when the database does not
 * enforce its `rls`: `false` for `rls: "unmanaged"`, else the table's
 * `rlsRequired`, else its database's `rls.required`, else yes.
 */
export function rlsRequiredFor(descriptor: Pick<TableDescriptor, "rls" | "database">): boolean {
    if (descriptor.rls?.posture === "unmanaged") return false;
    if (typeof descriptor.rls?.required === "boolean") return descriptor.rls.required;
    return declaredDatabaseRls(descriptor.database ?? DEFAULT_DATA_SOURCE_KEY).required !== false;
}

/** What {@link findUnprotectedServedTables} renders the policies with — the boot's admin switch. */
export interface ServedTableProtectionOptions {
    /** The driver's admin switch is live: admin policies go `TO cora_admin`. */
    adminRoleAvailable?: boolean;
    /** The admin request role exists: admin-only policies get their companion. */
    adminRequestRoleAvailable?: boolean;
    /**
     * The whole schema the tables are of, when `tables` is part of it: what
     * their relations point at is planned from it.
     */
    schema?: readonly CompiledTable[];
    /**
     * Whether to read what each policy says too, for a boot that did not write
     * them. One that did has compared them already.
     */
    compareDefinitions?: boolean;
    /**
     * The slugs of the tables a running server serves. A migration of the next
     * version replaces policies under the servers of this one, and a table one
     * of them serves goes on being served while the database guards it: with
     * row-level security on and a policy. A boot has none.
     */
    serving?: ReadonlySet<string>;
}

/**
 * The declared tables among `tables` that exist in the database unprotected.
 * One catalogue read; a table the database does not have is not this check's
 * (it answers "table not found" already). Views and junctions are left out:
 * a view has no row-level security of its own, and a junction is never served.
 */
export async function findUnprotectedServedTables(
    run: RawSqlRunner,
    tables: readonly CompiledTable[],
    options: ServedTableProtectionOptions = {}
): Promise<UnprotectedServedTable[]> {
    return (await findServedTableProtection(run, tables, options)).unprotected;
}

/**
 * {@link findUnprotectedServedTables}, with the tables served narrower than
 * declared (a permissive policy missing) beside them. One catalogue read.
 */
export async function findServedTableProtection(
    run: RawSqlRunner,
    tables: readonly CompiledTable[],
    options: ServedTableProtectionOptions = {}
): Promise<ServedTableProtection> {
    const served = tables.filter(table => table.descriptor.kind === "table");
    if (served.length === 0) return { unprotected: [], kept: [], narrowed: [], servedUnprotected: [], superseded: [], ungranted: [], unconfirmed: [] };
    // The tables whose declaration does not require the database to protect
    // them: served whatever the catalogue says, and named.
    const optedOut = new Set(served.filter(({ descriptor }) => !rlsRequiredFor(descriptor)).map(({ descriptor }) => descriptor.slug));
    // Planned with everything a relation may point at: a view, and a table
    // this check does not judge because the database does not have it.
    const { schema = tables, compareDefinitions = false, serving = new Set<string>(), ...policyOptions } = options;
    const planned = planTablePolicies(schema, policyOptions);
    const plans = new Map(planned.map(plan => [plan.qualified, plan]));
    // All planned junctions (including `"external"` and `"unmanaged"` ones that
    // `planTablePolicies` omits), so an `"external"` implicit junction is still
    // checked for `relrowsecurity = true` and an `"unmanaged"` one is recognised
    // as opted out.
    const allJunctions = planSchema(schema).tables.filter(t => t.kind === "junction");
    const junctionByQualified = new Map(allJunctions.map(j => [j.qualified, j]));
    const wanted = served.map(({ descriptor }) => ({
        slug: descriptor.slug,
        schema: descriptor.schema,
        name: descriptor.table
    }));
    // The many-to-many junctions, declared or implicit, and the tables that
    // read and write through each (SEC-FIX-4 R-2). A junction no table
    // declares is in the plan too, with its derived policies, and held to the
    // same rule; one that fails withholds the tables whose relations use it.
    const owners = new Map<string, Set<string>>();
    for (const { descriptor } of served) {
        for (const relation of descriptor.relations) {
            if (relation.kind !== "manyToMany") continue;
            const named = allJunctions.filter(plan => plan.table === relation.through.table);
            const junction = named.find(plan => plan.schema === descriptor.schema) ?? named[0];
            if (!junction) continue;
            const set = owners.get(junction.qualified) ?? new Set<string>();
            set.add(descriptor.slug);
            owners.set(junction.qualified, set);
        }
    }
    const declaredQualified = new Set(served.map(({ descriptor }) => `${descriptor.schema}.${descriptor.table}`));
    // The tables each `via` passes through, by `schema.table`: a declared
    // table (judged for itself), or an implicit junction (judged here by its
    // own plan). A name neither declares nor plans is no table this schema
    // protects; the driver refuses a join through a table it does not have.
    const viaSteps: ViaStep[] = [];
    for (const { descriptor } of served) {
        for (const relation of descriptor.relations) {
            if (relation.kind !== "via") continue;
            // The table it ends at is its target: a withheld target refuses
            // the relation (503), as for every kind, and withholds nothing.
            const target = served.find(({ descriptor: other }) => other.slug === relation.target)?.descriptor.table;
            for (const name of viaJoinTableNames(relation)) {
                if (name === target || name === relation.target) continue;
                const declared = served.filter(({ descriptor: other }) => other.table === name || other.slug === name);
                const own = declared.find(({ descriptor: other }) => other.schema === descriptor.schema) ?? declared[0];
                const named = allJunctions.filter(plan => plan.table === name);
                const qualified = own
                    ? `${own.descriptor.schema}.${own.descriptor.table}`
                    : (named.find(plan => plan.schema === descriptor.schema) ?? named[0])?.qualified;
                if (qualified !== undefined) viaSteps.push({ owner: descriptor.slug, relation: relation.name, through: qualified });
            }
        }
    }
    const implicit = new Set([...owners.keys(), ...viaSteps.map(step => step.through)]);
    for (const qualified of implicit) {
        if (declaredQualified.has(qualified)) continue;
        const junction = junctionByQualified.get(qualified);
        if (junction) wanted.push({ slug: "", schema: junction.schema, name: junction.table });
    }
    const rows = await run(
        `SELECT w.slug, n.nspname AS schema, c.relname AS name, c.relrowsecurity AS rls,
                (SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.polname::text, 'permissive', p.polpermissive,
                                                       'comment', obj_description(p.oid, 'pg_policy')${compareDefinitions ? `, 'live', ${LIVE_POLICY_HASH_SQL}` : ""})), '[]'::jsonb)
                   FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
           FROM jsonb_to_recordset(${quoteSqlLiteral(JSON.stringify(wanted))}::jsonb) AS w(slug text, schema text, name text)
           JOIN pg_namespace n ON n.nspname = w.schema
           JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = w.name AND c.relkind IN ('r', 'p')`
    );
    const names = new Map<string, ManagedTable>(wanted.map(({ schema: of, name }) => [`${of}.${name}`, { schema: of, table: name }]));
    const unprotected: UnprotectedServedTable[] = [];
    const narrowed: NarrowedServedTable[] = [];
    const superseded: SupersededPolicies[] = [];
    const unconfirmed: UnconfirmedPolicies[] = [];
    // Where the server-or-admin policies go follows from the login that wrote
    // them, and one written for the other answer is what its rule makes too.
    let elsewhere: Map<string, TablePolicyPlan> | undefined;
    const otherPlan = (qualified: string): TablePolicyPlan | undefined => {
        elsewhere ??= new Map(planTablePolicies(schema, { ...policyOptions, adminRoleAvailable: policyOptions.adminRoleAvailable === false })
            .map(other => [other.qualified, other]));
        return elsewhere.get(qualified);
    };
    // With the admin companions, whether or not this server would write them:
    // one it finds is a boot's, not a leftover.
    const made = new Map(planTablePolicies(schema, { ...policyOptions, adminRequestRoleAvailable: true })
        .map(plan => [plan.qualified, new Set(plan.policies.map(policy => toPostgresIdentifier(policy.name)))]));
    for (const row of rows) {
        const qualified = `${String(row.schema)}.${String(row.name)}`;
        const plan = plans.get(qualified);
        const declared = plan?.policies ?? [];
        const existing = existingPolicies(row.policies);
        const rls = row.rls === true;
        const slug = String(row.slug);
        const enable = plan?.enableRls ?? `ALTER TABLE ${qualified} ENABLE ROW LEVEL SECURITY;`;
        if (!rls) {
            unprotected.push({
                slug,
                qualified,
                problem: "rls-off",
                remediationSql: [enable, ...(plan?.policyStatements ?? [])].join("\n"),
                missingPolicies: declared.map(policy => policy.name),
                guarded: false
            });
            continue;
        }
        if (declared.length === 0) continue;
        const left = [...existing].filter(([name, { comment }]) => made.get(qualified)?.has(name) === false
            && isWrittenByCorabase({ name, table: String(row.name), stamped: isPolicyStamp(comment) })).map(([name]) => name);
        if (left.length > 0) superseded.push({ qualified, policies: left.sort() });
        if (compareDefinitions && plan) {
            const states = [...policyStampStates(plan, existing)];
            const unstamped = states.filter(([, state]) => state === "unstamped").map(([name]) => name).sort();
            let changed = states.filter(([, state]) => state === "stale").map(([name]) => name).sort();
            const other = changed.length > 0 ? otherPlan(qualified) : undefined;
            if (other) {
                const there = policyStampStates(other, existing);
                changed = changed.filter(name => there.get(name) !== "current");
            }
            if (changed.length + unstamped.length > 0) unconfirmed.push({ qualified, changed, unstamped });
        }
        // By the name Postgres stores: a long table name leaves a policy's cut.
        const stored = (policy: { name: string }) => existing.get(toPostgresIdentifier(policy.name));
        const present = declared.filter(policy => stored(policy) !== undefined);
        const restrictiveMissing = declared.filter(policy => policy.restrictive && stored(policy)?.permissive !== false);
        // The admin companions grant nothing the policy beside them does not:
        // without one an administrator's read is slower, and refused nothing.
        const permissiveMissing = declared.filter(policy => !policy.restrictive && !policy.adminRequestTarget && stored(policy) === undefined);
        if (present.length === 0 || restrictiveMissing.length > 0) {
            const missing = present.length === 0 ? declared : restrictiveMissing;
            unprotected.push({
                slug,
                qualified,
                problem: present.length === 0 ? "no-policies" : "restrictive-missing",
                remediationSql: missing.flatMap(policy => policy.statements).join("\n"),
                missingPolicies: missing.map(policy => policy.name),
                guarded: existing.size > 0
            });
            continue;
        }
        if (permissiveMissing.length > 0) {
            narrowed.push({
                slug,
                qualified,
                missingPolicies: permissiveMissing.map(policy => policy.name),
                remediationSql: permissiveMissing.flatMap(policy => policy.statements).join("\n")
            });
        }
    }
    const tableOf = new Map(served.map(({ descriptor }) => [descriptor.slug, `${descriptor.schema}.${descriptor.table}`]));
    // A table that opted out fails nothing: neither for itself nor for the
    // tables reading through it. An implicit junction (no slug of its own)
    // opted out when every table reading or writing through it did.
    const usersOf = new Map<string, Set<string>>();
    for (const [qualified, set] of owners) usersOf.set(qualified, new Set(set));
    for (const step of viaSteps) {
        const set = usersOf.get(step.through) ?? new Set<string>();
        set.add(step.owner);
        usersOf.set(step.through, set);
    }
    const isOptedOut = (table: UnprotectedServedTable): boolean => table.slug !== ""
        ? optedOut.has(table.slug)
        : [...(usersOf.get(table.qualified) ?? [])].every(slug => optedOut.has(slug)) && (usersOf.get(table.qualified)?.size ?? 0) > 0;
    const failing = unprotected.filter(table => !isOptedOut(table));
    // An owner that opted out is served even through a junction or a `via` that fails.
    const heldBack = (found: readonly UnprotectedServedTable[]): UnprotectedServedTable[] =>
        withViaOwners(found, withJunctionOwners(found, owners), viaSteps, tableOf).filter(table => !optedOut.has(table.slug));
    // Apart, because a table is named with one reason: its own policies, which
    // do not say that its junction is open.
    const open = new Map(heldBack(failing.filter(table => !table.guarded)).map(table => [table.slug, table]));
    const isKept = ({ slug }: UnprotectedServedTable): boolean => serving.has(slug) && !open.has(slug);
    const withheld = heldBack(failing);
    const kept = withheld.filter(isKept);
    const keptSlugs = new Set(kept.map(table => table.slug));
    /** Whether a table that fails is still reached through one that is kept: itself, or the owner of a junction. */
    const reached = (table: UnprotectedServedTable): boolean => table.guarded
        && (table.slug === "" ? [...usersOf.get(table.qualified) ?? []] : [table.slug]).some(slug => keptSlugs.has(slug));
    return {
        unprotected: withheld.filter(table => !isKept(table)).map(table => serving.has(table.slug) ? open.get(table.slug) ?? table : table),
        kept,
        narrowed: narrowed.filter(table => table.slug !== "" && !optedOut.has(table.slug)),
        // What the rule would have withheld, for the boot to name.
        servedUnprotected: withViaOwners(unprotected, withJunctionOwners(unprotected, owners), viaSteps, tableOf)
            .filter(table => optedOut.has(table.slug)),
        superseded,
        unconfirmed,
        ungranted: failing.filter(table => !reached(table)).map(({ qualified }) => names.get(qualified)).filter(table => table !== undefined)
    };
}

/** The policies of each set of descriptors, `TO cora_admin` and `TO public`: a process asks about the same few sets. */
const plansOf = new WeakMap<readonly TableDescriptor[], TablePolicyPlan[][]>();

/**
 * Whether the policies the database has on `table` are exactly those its rules
 * make, so that the rules say what a caller reads. No for a policy somebody
 * wrote, changed or dropped in SQL, for one without Corabase's stamp, and for a
 * table that is not there. A table with row-level security off narrows nobody.
 *
 * Read from the catalogue at each call: a policy can be written at any time.
 * `tables` is the schema the table is of.
 */
export async function holdsOnlyDeclaredPolicies(
    run: RawSqlRunner,
    table: TableDescriptor,
    tables: readonly TableDescriptor[]
): Promise<boolean> {
    const [row] = await run(
        `SELECT c.relrowsecurity AS rls,
                (SELECT coalesce(jsonb_agg(jsonb_build_object('name', p.polname::text, 'permissive', p.polpermissive,
                                                       'comment', obj_description(p.oid, 'pg_policy'), 'live', ${LIVE_POLICY_HASH_SQL})), '[]'::jsonb)
                   FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
           FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = ${quoteSqlLiteral(table.schema)} AND c.relname = ${quoteSqlLiteral(table.table)} AND c.relkind IN ('r', 'p')`
    );
    if (!row) return false;
    if (row.rls !== true) return true;
    const existing = existingPolicies(row.policies);
    if ([...existing.values()].some(({ comment }) => !isPolicyStamp(comment))) return false;
    let variants = plansOf.get(tables);
    if (!variants) {
        const compiled = compileTableDescriptors(tables);
        // Which of the two a boot wrote follows from its login.
        variants = [true, false].map(adminRoleAvailable => planTablePolicies(compiled, { adminRoleAvailable, adminRequestRoleAvailable: true }));
        plansOf.set(tables, variants);
    }
    const plans = variants.flatMap(plan => plan.filter(({ qualified }) => qualified === `${table.schema}.${table.table}`));
    if (plans.length === 0) return false;
    const current = new Set(plans.flatMap(plan =>
        [...policyStampStates(plan, existing)].filter(([, state]) => state === "current").map(([name]) => name)));
    return [...existing.keys()].every(name => current.has(name))
        && plans[0].policies.every(policy => policy.adminRequestTarget || current.has(toPostgresIdentifier(policy.name)));
}

/** A table a `via` of `owner` passes through, by `schema.table`. */
interface ViaStep {
    owner: string;
    relation: string;
    through: string;
}

/**
 * {@link withJunctionOwners}, and then every table whose `via` passes through
 * a table that fails the rule — an implicit junction found unprotected, or a
 * declared table withheld (for itself, its junction, or its own `via`s, so
 * the walk runs until nothing changes). The same choice as for a
 * many-to-many: the owner is withheld, so no read or write reaches the table
 * through its relation; the tables the `via` ends at stay served.
 */
function withViaOwners(
    found: readonly UnprotectedServedTable[],
    withheld: UnprotectedServedTable[],
    steps: readonly ViaStep[],
    tableOf: ReadonlyMap<string, string>
): UnprotectedServedTable[] {
    if (steps.length === 0) return withheld;
    // What fails, by `schema.table`: the table itself when it fails the rule,
    // else the first reason it is withheld.
    const cause = new Map<string, UnprotectedServedTable>();
    for (const table of found) cause.set(table.qualified, table);
    for (const table of withheld) {
        const own = tableOf.get(table.slug);
        if (own !== undefined && !cause.has(own)) cause.set(own, table);
    }
    const named = new Set(withheld.map(table => table.slug));
    const out = [...withheld];
    for (let changed = true; changed;) {
        changed = false;
        for (const step of steps) {
            if (named.has(step.owner)) continue;
            const reason = cause.get(step.through);
            if (!reason) continue;
            const entry: UnprotectedServedTable = { ...reason, slug: step.owner, junction: step.through, via: step.relation };
            out.push(entry);
            named.add(step.owner);
            const own = tableOf.get(step.owner);
            if (own !== undefined && !cause.has(own)) cause.set(own, entry);
            changed = true;
        }
    }
    return out;
}

/**
 * The tables to withhold: each declared table found unprotected, and each
 * table whose many-to-many junction was — once, the table's own problem
 * first. An implicit junction has no slug of its own and is never served; it
 * is reached only through its owners' relations, so withholding the owners is
 * what keeps an unprotected junction from being read or written through the
 * API. The related tables stay served: their rows are behind their own policies.
 */
function withJunctionOwners(found: readonly UnprotectedServedTable[], owners: ReadonlyMap<string, ReadonlySet<string>>): UnprotectedServedTable[] {
    const out = found.filter(table => table.slug !== "");
    const named = new Set(out.map(table => table.slug));
    for (const junction of found) {
        for (const slug of owners.get(junction.qualified) ?? []) {
            if (named.has(slug)) continue;
            named.add(slug);
            out.push({ ...junction, slug, junction: junction.qualified });
        }
    }
    return out;
}

/** The policies the catalogue read found on a table, by name. */
interface ExistingPolicy {
    permissive: boolean;
    comment: string | null;
    /** The hash of its definition, or empty when it was not read. */
    live: string;
}

function existingPolicies(value: unknown): Map<string, ExistingPolicy> {
    const out = new Map<string, ExistingPolicy>();
    const list: unknown = typeof value === "string" ? JSON.parse(value) : value;
    if (!Array.isArray(list)) return out;
    for (const entry of list) {
        if (typeof entry !== "object" || entry === null || !("name" in entry) || typeof entry.name !== "string") continue;
        out.set(entry.name, {
            permissive: !("permissive" in entry) || entry.permissive !== false,
            comment: "comment" in entry && typeof entry.comment === "string" ? entry.comment : null,
            live: "live" in entry && typeof entry.live === "string" ? entry.live : ""
        });
    }
    return out;
}

/** The warning for a table of {@link ServedTableProtection.kept}. */
export function describeKept(table: UnprotectedServedTable): string {
    const one = table.missingPolicies.length === 1;
    return `🔐 [rls] ${table.missingPolicies.map(name => `"${name}"`).join(", ")}, which "${table.slug}" declares` +
        `${table.junction === undefined ? "" : ` (through ${table.junction})`}, ${one ? "is" : "are"} no longer on ${table.qualified} as declared. ` +
        "The table is still served, under the policies the database has now: this server is of the version before them. " +
        "A server of this version that starts now does not serve it.";
}

/** What a caller asking for a withheld table is told: the reason, never the SQL. */
export function withheldTableMessage(table: Pick<UnprotectedServedTable, "slug" | "problem" | "junction" | "via">): string {
    if (table.via !== undefined) {
        return `The table "${table.slug}" is not served: its \`via\` relation "${table.via}" passes through a table that is ` +
            "not served, because the database does not protect it with row-level security as declared. The server's boot log " +
            "names the statements that protect it.";
    }
    if (table.junction !== undefined) {
        return `The table "${table.slug}" is not served: the junction table of one of its many-to-many relations is not ` +
            "protected by row-level security in the database. The server's boot log names the statements that protect it.";
    }
    if (table.problem === "rls-off") {
        return `The table "${table.slug}" is not served: row-level security is disabled on it in the database, so every ` +
            "caller would reach every row. The server's boot log names the statements that protect it.";
    }
    if (table.problem === "restrictive-missing") {
        return `The table "${table.slug}" is not served: a restrictive row-level security policy it declares is missing ` +
            "in the database, so its other policies would reach rows that policy keeps out. The server's boot log names the " +
            "statements that create it.";
    }
    return `The table "${table.slug}" is not served: it declares row-level security policies and the database has ` +
        "none of them on it. The server's boot log names the statements that create them.";
}

/**
 * Withhold every table `found` names from `registry`, and say so: one error
 * per table, with the statements that protect it, and what to run instead.
 */
export function withholdUnprotectedTables(
    registry: PostgresTableRegistry,
    found: readonly UnprotectedServedTable[]
): void {
    for (const table of found) {
        registry.withhold(table.slug, withheldTableMessage(table), table.problem === "rls-off" ? table.qualified : undefined);
        const what = table.problem === "rls-off"
            ? "row-level security is DISABLED on it in the database, so every request role would read and write every row"
            : table.problem === "restrictive-missing"
                ? `the restrictive polic${table.missingPolicies.length > 1 ? "ies" : "y"} ${table.missingPolicies.map(name => `"${name}"`).join(", ")} ` +
                    "it declares " + (table.missingPolicies.length > 1 ? "are" : "is") + " missing in the database (or not restrictive there), " +
                    "so its other policies would reach rows that gate keeps out"
                : "it declares policies, and the database has none of them on it (a policy this schema does not declare decides " +
                    "who reads it, or nobody does)";
        const subject = table.via !== undefined
            ? `its \`via\` relation "${table.via}" passes through ${table.junction}, which is not served (${table.qualified}: ${what})`
            : table.junction !== undefined
                ? `its many-to-many junction ${table.junction}: ${what}`
                : what;
        logger.error(
            `🔒 [rls] Not serving "${table.slug}" (${table.junction !== undefined ? "through " : ""}${table.qualified}): ${subject}. This boot did not change that ` +
            "(it provisions nothing, or Postgres refused it). Run, as part of your change process (or `cora db push`):\n" +
            table.remediationSql.split("\n").map(line => `      ${line}`).join("\n")
        );
    }
}

/**
 * Withhold each table the registry would answer from another schema's table of
 * the same SQL name.
 *
 * The registry holds one catalogue table per SQL name, the first schema's that
 * asked. A second table of that name would be read and written there: another
 * table's rows, under this one's column rules and hooks.
 *
 * @returns the tables left to serve.
 */
export function withholdNamesakes(registry: PostgresTableRegistry, tables: readonly RuntimeTable[], defaultSchema: string): RuntimeTable[] {
    return tables.filter(({ descriptor, pg }) => {
        const schema = schemaOfTable(descriptor, defaultSchema);
        const answering = pg && (getTableConfig(pg).schema ?? "public");
        if (answering === undefined || answering === schema) return true;
        registry.withhold(descriptor.slug, `The table "${descriptor.slug}" is not served: another table of this server has its SQL name, ` +
            "in another schema, and a server tells the tables of one database apart by that name. The server's boot log names both.");
        logger.error(
            `[schema] Not serving "${descriptor.slug}" (${schema}.${descriptor.table}): ${answering}.${descriptor.table} has the same SQL ` +
            "name and is served, and a server tells the tables of one database apart by that name, so requests for " +
            `"${descriptor.slug}" would read and write ${answering}.${descriptor.table}. Its table and policies are in the database; ` +
            "to serve it, give one of the two another SQL name (`table`)."
        );
        return false;
    });
}

/**
 * Say, in one line, which tables are served although the database does not
 * protect them, because their declaration does not require it.
 */
export function warnServedUnprotectedTables(found: readonly UnprotectedServedTable[]): void {
    if (found.length === 0) return;
    const slugs = [...new Set(found.map(table => table.slug))];
    logger.warn(
        `🔓 [rls] Serving ${slugs.length} declared table(s) the database does not protect with row-level security as declared: ` +
        `${slugs.join(", ")}. Their declaration says so (\`rls: "unmanaged"\`, \`rlsRequired: false\`, or their database's ` +
        "`rls: { required: false }`): who reads and writes their rows is the app's to enforce (hooks, scopes, who may sign in)."
    );
}

/** The warning a boot gives for one table's {@link ServedTableProtection.superseded} policies. */
export function describeSuperseded(found: SupersededPolicies): string {
    const one = found.policies.length === 1;
    return `🔐 [rls] ${found.policies.map(name => `"${name}"`).join(", ")} on "${found.qualified}" ${one ? "is" : "are"} still in force, and no rule ` +
        `of this server's schema makes ${one ? "it" : "them"} any more: ${one ? "it goes" : "they go"} on deciding who reaches the rows beside the declared ` +
        "policies. This boot changes nothing in the database. Run `cora db migrate` or `cora db push`, which drop " +
        `${one ? "it" : "them"}, as part of your change process.`;
}

/** How many policies {@link describeUnconfirmed} names of the ones without a stamp. */
const UNSTAMPED_NAMED = 10;

/**
 * The warnings a boot that changes nothing gives for
 * {@link ServedTableProtection.unconfirmed}: one for each table with a changed
 * policy, and one for every policy without a stamp, which on a database another
 * tool migrates may be all of them.
 */
export function describeUnconfirmed(found: readonly UnconfirmedPolicies[]): string[] {
    const lines = found.filter(({ changed }) => changed.length > 0).map(({ qualified, changed }) =>
        `🔐 [rls] ${changed.map(name => `"${name}"`).join(", ")} on "${qualified}" ${changed.length === 1 ? "is" : "are"} not as Corabase wrote ` +
        `${changed.length === 1 ? "it" : "them"}: altered by hand, or ${changed.length === 1 ? "its rule has" : "their rules have"} changed since. ` +
        "What the database has is what requests get, and this boot changes nothing in it. " +
        "`cora doctor --policies` compares the two; `cora db push` or `cora db migrate` puts the rule in force.");
    const unstamped = found.flatMap(({ qualified, unstamped: names }) => names.map(name => `"${name}" on "${qualified}"`));
    if (unstamped.length > 0) {
        const more = unstamped.length - UNSTAMPED_NAMED;
        lines.push(`🔐 [rls] This boot cannot compare ${unstamped.length === 1 ? "a declared policy with its rule" : `${unstamped.length} declared policies with their rules`}, ` +
            `since ${unstamped.length === 1 ? "it carries" : "they carry"} no stamp of Corabase's: ${unstamped.slice(0, UNSTAMPED_NAMED).join(", ")}` +
            `${more > 0 ? ` and ${more} more` : ""}. \`cora doctor --policies\` compares them; \`cora db migrate\` and \`cora db push\` stamp them.`);
    }
    return lines;
}

/**
 * Say, once per table, that it is served with some of its declared permissive
 * policies missing: those callers are refused rows the schema grants them. It
 * is served — a missing grant only narrows access — and the log names the
 * statements that create the policies.
 */
export function warnNarrowedTables(found: readonly NarrowedServedTable[]): void {
    for (const table of found) {
        logger.warn(
            `🔒 [rls] "${table.slug}" (${table.qualified}) is served without the polic${table.missingPolicies.length > 1 ? "ies" : "y"} ` +
            `${table.missingPolicies.map(name => `"${name}"`).join(", ")} it declares, so the callers ` +
            (table.missingPolicies.length > 1 ? "they grant" : "it grants") + " are refused rows. Run (or `cora db push`):\n" +
            table.remediationSql.split("\n").map(line => `      ${line}`).join("\n")
        );
    }
}

/**
 * One value for the policies that decide which rows each role reads: every
 * policy's reading half, and which tables have row-level security on. Another
 * value says that a query may answer other rows. The same value does not say
 * that it answers the same ones: what a policy reads or calls (a membership
 * table, a function replaced under its name) is not in it, nor is a GRANT.
 */
export async function readPoliciesKey(run: RawSqlRunner): Promise<string> {
    const [found] = await run(`
        SELECT md5(concat(
            (SELECT string_agg(concat_ws('|', p.polrelid, p.polname, p.polcmd, p.polpermissive, p.polroles::text, pg_get_expr(p.polqual, p.polrelid)), E'\\n' ORDER BY p.polrelid, p.polname)
               FROM pg_policy p),
            (SELECT string_agg(concat_ws('|', c.oid, c.relforcerowsecurity), E'\\n' ORDER BY c.oid) FROM pg_class c WHERE c.relrowsecurity)
        )) AS key`);
    return String(found?.key);
}
