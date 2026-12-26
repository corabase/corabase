/**
 * `.rollup()`, as database triggers: an aggregate of a `hasMany` relation
 * stored on the parent row and recomputed by Postgres on every child write.
 *
 * ## Recompute, not increment
 *
 * Each trigger recomputes the aggregate from the child table for every parent
 * the statement touched, rather than adding the difference to the stored
 * value. An increment is cheaper and wrong in every case nobody tests: a value
 * that was already off stays off forever, a `min` / `max` cannot be
 * decremented at all, and a filter transition (a child that starts or stops
 * matching `where`) needs a case analysis per aggregate. A recompute is
 * correct by construction — the stored value is the aggregate of the rows as
 * they are — so it is the one that can be argued right.
 *
 * ## Under concurrent writes
 *
 * One function per rollup, bound three times (`AFTER INSERT`, `UPDATE`,
 * `DELETE`, `FOR EACH STATEMENT`, with transition tables). For the parents a
 * statement touched it runs two statements:
 *
 * 1. `SELECT … FOR NO KEY UPDATE` on those parent rows, `ORDER BY` their key:
 *    every transaction locks parents in one order, so two statements touching
 *    the same parents queue rather than deadlock. Not `FOR UPDATE`: each new
 *    child's foreign key already holds a key-share lock on the parent, which
 *    that would wait for, so two children added at once waited for each other.
 * 2. `UPDATE … SET column = (<aggregate>)` on them.
 *
 * In PL/pgSQL each statement of a volatile function takes a fresh snapshot
 * under READ COMMITTED, so step 2 runs after step 1's lock is held, and sees
 * every child write committed by a transaction that held that lock before.
 * Every child write is followed, in its own transaction, by the lock and the
 * recompute; so whichever transaction recomputes a parent last sees every
 * child change committed before it — and the stored value is the aggregate
 * of the committed rows. (A single `UPDATE` with the aggregate as a
 * subquery is not enough: after waiting for a row lock, Postgres re-checks
 * the row but evaluates the subquery under the statement's original
 * snapshot, and loses the other transaction's child.) Under REPEATABLE READ
 * or SERIALIZABLE the second writer fails with a serialization error instead,
 * which is the documented retry, never a wrong value.
 *
 * ## Why SECURITY DEFINER, and why it is safe
 *
 * The caller who inserts an order usually may not update the customer. The
 * function runs with its owner's rights, so the recompute happens whoever
 * writes, and RLS on the parent does not stop it. What makes that safe:
 *
 * - It can only ever write one thing: the declared column, set to the
 *   aggregate of the child rows as they stand. Every table and column name is
 *   written into the body at plan time; nothing is read from the trigger's
 *   arguments or from the row beyond the parent keys. The only influence a
 *   writer has is *which* parents get recomputed, and a recompute writes the
 *   true value — so binding the function to some other table, were anyone
 *   able to, would at worst make it correct a few rows early.
 * - `search_path` is pinned to `pg_catalog, pg_temp`, and every relation in
 *   the body is schema-qualified, so no object a caller creates is resolved
 *   in its place.
 * - It lives in `cora`, with `EXECUTE` revoked from `PUBLIC`: no request role
 *   can bind it to a table (Postgres checks that privilege at
 *   `CREATE TRIGGER`; a trigger fires whatever the writer's privileges).
 * - The `where` is data compiled by the policy compiler. A `policy.raw()`
 *   escape hatch is written by the project's author, who owns the schema the
 *   function writes to anyway.
 *
 * ## Carved out of Atlas
 *
 * Like `set_updated_at`: functions are invisible to Atlas's free tier, the
 * triggers are excluded by name, the statements are written to
 * `triggers.sql`, and the boot plans them against the catalogue.
 */
import { createHash } from "node:crypto";
import {
    columnByKey,
    columnBySqlName,
    compilePolicyExpression,
    rollupChildColumn,
    rollupConditionExpression,
    rollupConditionFields,
    type ResolvePolicyTable
} from "@corabase/common";
import { CORABASE_SCHEMA, normalizeRollup, type ColumnDescriptor, type PolicyExpression, type PolicyOperand, type RollupDescriptor, type TableDescriptor } from "@corabase/types";
import { toPostgresIdentifier, toWireKey } from "@corabase/utils";
import type { TablePlan } from "./types";

/** The prefix of every rollup function's name in `cora`. A frozen derived name. */
export const ROLLUP_FUNCTION_PREFIX = "rollup_";

/** The prefix of every rollup function's comment. Frozen: introspection reads it back. */
export const ROLLUP_COMMENT_PREFIX = "cora:rollup:";

/** The dollar-quote tag of every rollup function body. */
const BODY_TAG = "$cora_rollup$";

/** One of the three bindings of a rollup's function. */
export interface RollupTriggerPlan {
    /** Frozen derived name: `<function name>_ins` / `_upd` / `_del`. */
    name: string;
    event: "INSERT" | "UPDATE" | "DELETE";
}

/** What the comment on a rollup's function records: enough to print the rollup back. */
export interface RollupComment {
    /** The parent table, `schema.table`. */
    table: string;
    /** The parent column, by SQL name. */
    column: string;
    /** The child table, `schema.table`. */
    child: string;
    /** The child's column pointing at the parent. */
    foreignKey: string;
    /** The parent's column the children point at, by SQL name, when it is not its key. */
    sourceKey?: string;
    /** The aggregated child column, by SQL name, for every aggregate but `count`. */
    value?: string;
    /**
     * The SQL names of the child columns the `where` names, by key: only those
     * whose key introspection would not derive from the SQL name.
     */
    where?: Record<string, string>;
    rollup: RollupDescriptor;
    /** A hash of every statement that installs the rollup: a changed one is re-installed, and backfilled unless only its lock changed. */
    hash: string;
}

/** One rollup column, as everything the database needs for it. */
export interface RollupPlan {
    /** Unqualified function name in `cora`. A frozen derived name. */
    name: string;
    /** `cora.<name>`. */
    fn: string;
    parent: {
        schema: string;
        table: string;
        /** The rollup column. */
        column: string;
        /** The column the children point at: the key, or the relation's `sourceKey`. */
        key: string;
        /** The tenant column, when both tables are tenant-scoped. */
        tenant?: string;
    };
    child: {
        schema: string;
        table: string;
        /** The child's column pointing at {@link RollupPlan.parent}'s key. */
        foreignKey: string;
        tenant?: string;
        /** The soft-delete column: a stamped child does not count. */
        softDelete?: string;
    };
    rollup: RollupDescriptor;
    /** The aggregated child column, for every aggregate but `count`. */
    value?: string;
    /** The compiled `where`, columns unqualified (they resolve to the child). */
    filter?: string;
    /**
     * The child columns an update must change to move the aggregate; an
     * update changing none of them recomputes nothing. Absent when that is
     * not decidable (a raw `where`, or a column type without equality), and
     * every update recomputes.
     */
    relevant?: string[];
    triggers: RollupTriggerPlan[];
    /** `cora:rollup:<json>`, the function's comment. */
    comment: string;
}

const q = (identifier: string): string => `"${identifier.replace(/"/g, "\"\"")}"`;
const qualified = (schema: string, table: string): string => `${q(schema)}.${q(table)}`;
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/**
 * The function's name: `rollup_[<schema>_]<table>_<column>`, the schema left
 * out for `public`. Kept short enough that `_ins` still fits in the 63 bytes
 * Postgres keeps; a longer one ends in a hash of the full name, so two
 * rollups that share a long prefix still differ.
 */
export function rollupFunctionName(schema: string, table: string, column: string): string {
    const full = `${ROLLUP_FUNCTION_PREFIX}${schema === "public" ? "" : `${schema}_`}${table}_${column}`;
    if (Buffer.byteLength(full) <= 59) return full;
    const hash = createHash("sha1").update(`${schema}.${table}.${column}`).digest("hex").slice(0, 8);
    let prefix = full;
    while (Buffer.byteLength(prefix) > 50) prefix = prefix.slice(0, -1);
    return toPostgresIdentifier(`${prefix}_${hash}`);
}

/** Types whose `=` the `EXCEPT ALL` that finds a changed row needs, and lacks. */
const WITHOUT_EQUALITY = new Set(["json", "custom", "vector"]);
const hasEquality = (column: ColumnDescriptor): boolean =>
    !WITHOUT_EQUALITY.has(column.type.kind)
    && !(column.type.kind === "array" && WITHOUT_EQUALITY.has(column.type.of.kind));

/**
 * Every rollup the descriptors declare, planned against the tables already
 * planned (for their resolved schemas).
 */
export function planRollups(
    descriptors: readonly TableDescriptor[],
    tables: readonly TablePlan[],
    resolvePolicyTable: ResolvePolicyTable
): RollupPlan[] {
    const bySlug = new Map(descriptors.map(d => [d.slug, d]));
    const planOf = (slug: string): TablePlan | undefined => tables.find(t => t.kind === "collection" && t.slug === slug);
    const out: RollupPlan[] = [];
    for (const parent of descriptors) {
        for (const column of parent.columns) {
            const rollup = column.rollup;
            if (!rollup) continue;
            const fail = (message: string): never => {
                throw new Error(`The rollup "${parent.name}.${column.key}" cannot be planned: ${message}`);
            };
            const relation = parent.relations.find(r => r.name === rollup.relation);
            if (!relation || relation.kind !== "hasMany") return fail(`"${rollup.relation}" is no \`hasMany\` relation of the table.`);
            const child = bySlug.get(relation.target) ?? fail(`its target "${relation.target}" is not planned.`);
            const parentPlan = planOf(parent.slug) ?? fail("the table is not planned.");
            const childPlan = planOf(child.slug) ?? fail(`"${child.name}" is not planned.`);
            const parentKey = (relation.sourceKey !== undefined
                ? (columnBySqlName(parent, relation.sourceKey) ?? columnByKey(parent, relation.sourceKey))?.column ?? relation.sourceKey
                : columnByKey(parent, parent.primaryKey[0])?.column)
                ?? fail("the table has no key the children can point at.");

            const columnOf = (key: string): ColumnDescriptor =>
                rollupChildColumn(child, key) ?? fail(`"${child.name}" has no column "${key}".`);
            const value = rollup.field !== undefined ? columnOf(rollup.field) : undefined;
            const softDelete = child.softDelete ? columnOf(child.softDelete.field) : undefined;
            const childTenant = child.tenant ? columnOf(child.tenant.field) : undefined;
            const parentTenant = parent.tenant ? parent.columns.find(c => c.key === parent.tenant?.field) : undefined;
            const tenants = childTenant && parentTenant ? { child: childTenant, parent: parentTenant } : undefined;
            const foreignKey = child.columns.find(c => c.column === relation.foreignKey)
                ?? fail(`"${child.name}" has no column "${relation.foreignKey}".`);

            const expression = rollupConditionExpression(rollup, parent.name);
            const policyTable = resolvePolicyTable(child.slug);
            const filter = expression ? compilePolicyExpression(expression, policyTable) : undefined;
            const { fields, raw } = rollupConditionFields(expression);
            const relevantColumns = [
                foreignKey, value, softDelete, tenants?.child, ...fields.map(columnOf)
            ].filter((c): c is ColumnDescriptor => c !== undefined);
            const relevant = raw || !relevantColumns.every(hasEquality)
                ? undefined
                : [...new Set(relevantColumns.map(c => c.column))];

            const name = rollupFunctionName(parentPlan.schema, parentPlan.table, column.column);
            const plan: RollupPlan = {
                name,
                fn: `${CORABASE_SCHEMA}.${name}`,
                parent: { schema: parentPlan.schema, table: parentPlan.table, column: column.column, key: parentKey },
                child: { schema: childPlan.schema, table: childPlan.table, foreignKey: foreignKey.column },
                rollup,
                triggers: [
                    { name: `${name}_ins`, event: "INSERT" },
                    { name: `${name}_upd`, event: "UPDATE" },
                    { name: `${name}_del`, event: "DELETE" }
                ],
                comment: ""
            };
            if (tenants) {
                plan.parent.tenant = tenants.parent.column;
                plan.child.tenant = tenants.child.column;
            }
            if (softDelete) plan.child.softDelete = softDelete.column;
            if (value) plan.value = value.column;
            if (filter !== undefined) plan.filter = filter;
            if (relevant) plan.relevant = relevant;
            const comment: RollupComment = {
                table: `${parentPlan.schema}.${parentPlan.table}`,
                column: column.column,
                child: `${childPlan.schema}.${childPlan.table}`,
                foreignKey: foreignKey.column,
                ...(relation.sourceKey !== undefined ? { sourceKey: parentKey } : {}),
                ...(value ? { value: value.column } : {}),
                ...recordedWhereColumns(expression, child),
                rollup,
                hash: hashOf(installSql(plan))
            };
            plan.comment = `${ROLLUP_COMMENT_PREFIX}${JSON.stringify(comment)}`;
            // The name joins table and column with `_`, so `order_item.count`
            // and `order.item_count` are one function. `CREATE OR REPLACE`
            // would keep the second, and the first one's child table would
            // run it on every write.
            const sameName = out.find(other => other.name === name);
            if (sameName) {
                fail(`its function would be "${name}", which is also the function of the rollup ` +
                    `"${sameName.parent.table}.${sameName.parent.column}". Rename one of the two columns ` +
                    "(`col.integer(\"<another name>\")` keeps the key).");
            }
            out.push(plan);
        }
    }
    return out;
}

/** The aggregate of the child rows of the parent row aliased `p`. */
function aggregateSql(plan: RollupPlan): string {
    const child = qualified(plan.child.schema, plan.child.table);
    const conditions = [`${child}.${q(plan.child.foreignKey)} = p.${q(plan.parent.key)}`];
    if (plan.child.softDelete) conditions.push(`${child}.${q(plan.child.softDelete)} IS NULL`);
    if (plan.child.tenant && plan.parent.tenant) conditions.push(`${child}.${q(plan.child.tenant)} = p.${q(plan.parent.tenant)}`);
    if (plan.filter !== undefined) conditions.push(`(${plan.filter})`);
    const where = conditions.join(" AND ");
    const value = plan.value !== undefined ? `${child}.${q(plan.value)}` : "";
    switch (plan.rollup.aggregate) {
        case "count":
            return `(SELECT count(*) FROM ${child} WHERE ${where})`;
        case "sum":
            return `COALESCE((SELECT sum(${value}) FROM ${child} WHERE ${where}), 0)`;
        case "min":
            return `(SELECT min(${value}) FROM ${child} WHERE ${where})`;
        case "max":
            return `(SELECT max(${value}) FROM ${child} WHERE ${where})`;
    }
}

/** The parent keys a statement touched, from its transition tables. */
function touchedKeysSql(plan: RollupPlan, event: RollupTriggerPlan["event"]): string {
    const fk = q(plan.child.foreignKey);
    if (event === "INSERT") return `SELECT ${fk} FROM cora_new`;
    if (event === "DELETE") return `SELECT ${fk} FROM cora_old`;
    if (!plan.relevant) return `SELECT ${fk} FROM cora_old UNION ALL SELECT ${fk} FROM cora_new`;
    // A row whose relevant columns did not change appears on both sides and
    // cancels out: an update of a child's notes recomputes nothing.
    const columns = plan.relevant.map(q).join(", ");
    return `SELECT ${fk} FROM ((SELECT ${columns} FROM cora_old EXCEPT ALL SELECT ${columns} FROM cora_new) ` +
        `UNION ALL (SELECT ${columns} FROM cora_new EXCEPT ALL SELECT ${columns} FROM cora_old)) AS cora_changed`;
}

/** The statements a rollup's hash is taken over. */
function installSql(plan: RollupPlan): string {
    return [rollupFunctionSql(plan), ...plan.triggers.map(t => createRollupTriggerSql(plan, t))].join("\n");
}

function hashOf(sql: string): string {
    return createHash("sha256").update(sql).digest("hex").slice(0, 16);
}

/** How the recompute locks the parents. */
const PARENT_LOCK = "FOR NO KEY UPDATE;\n";
/** How it did up to 0.43, which computed the same totals. */
const PARENT_LOCK_UNTIL_0_43 = "FOR UPDATE;\n";

/** Lock, then recompute, the parents `keys` selects. */
function recomputeSql(plan: RollupPlan, keys: string, indent: string): string {
    const parent = qualified(plan.parent.schema, plan.parent.table);
    const key = `p.${q(plan.parent.key)}`;
    const aggregate = aggregateSql(plan);
    return `${indent}PERFORM 1 FROM ${parent} AS p WHERE ${key} IN (${keys}) ORDER BY ${key} ${PARENT_LOCK}` +
        `${indent}UPDATE ${parent} AS p SET ${q(plan.parent.column)} = ${aggregate}\n` +
        `${indent}    WHERE ${key} IN (${keys}) AND p.${q(plan.parent.column)} IS DISTINCT FROM ${aggregate};\n`;
}

/** `CREATE OR REPLACE FUNCTION cora.rollup_…()`. */
export function rollupFunctionSql(plan: RollupPlan): string {
    return `CREATE OR REPLACE FUNCTION ${plan.fn}() RETURNS trigger\n` +
        "LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS " + BODY_TAG + "\n" +
        "BEGIN\n" +
        "    IF TG_OP = 'INSERT' THEN\n" +
        recomputeSql(plan, touchedKeysSql(plan, "INSERT"), "        ") +
        "    ELSIF TG_OP = 'DELETE' THEN\n" +
        recomputeSql(plan, touchedKeysSql(plan, "DELETE"), "        ") +
        "    ELSE\n" +
        recomputeSql(plan, touchedKeysSql(plan, "UPDATE"), "        ") +
        "    END IF;\n" +
        "    RETURN NULL;\n" +
        "END;\n" +
        BODY_TAG + ";";
}

/** `CREATE TRIGGER` of one binding, with the transition tables its event has. */
export function createRollupTriggerSql(plan: RollupPlan, trigger: RollupTriggerPlan): string {
    const referencing = trigger.event === "INSERT" ? "NEW TABLE AS cora_new"
        : trigger.event === "DELETE" ? "OLD TABLE AS cora_old"
            : "OLD TABLE AS cora_old NEW TABLE AS cora_new";
    return `CREATE TRIGGER ${q(trigger.name)} AFTER ${trigger.event} ON ${qualified(plan.child.schema, plan.child.table)} ` +
        `REFERENCING ${referencing} FOR EACH STATEMENT EXECUTE FUNCTION ${plan.fn}();`;
}

/** The function, its privileges and comment: what a changed rollup re-runs. */
export function rollupFunctionStatements(plan: RollupPlan): string[] {
    return [
        rollupFunctionSql(plan),
        `REVOKE ALL ON FUNCTION ${plan.fn}() FROM PUBLIC;`,
        `COMMENT ON FUNCTION ${plan.fn}() IS ${literal(plan.comment)};`
    ];
}

/** One binding, dropped first so a replay re-creates it (`CREATE OR REPLACE TRIGGER` is Postgres 14+). */
export function rollupTriggerStatements(plan: RollupPlan, trigger: RollupTriggerPlan): string[] {
    return [
        `DROP TRIGGER IF EXISTS ${q(trigger.name)} ON ${qualified(plan.child.schema, plan.child.table)};`,
        createRollupTriggerSql(plan, trigger)
    ];
}

/**
 * Recompute every parent row once: what a rollup newly declared on a table
 * with rows needs, and what a changed one needs. The child table is locked
 * against writes for the statement (`SHARE`), so no child change can commit
 * between the snapshot the recompute reads and the rows it writes; only rows
 * whose value differs are written.
 */
export function rollupBackfillSql(plan: RollupPlan): string {
    const aggregate = aggregateSql(plan);
    return `DO ${BODY_TAG}\nBEGIN\n` +
        `    LOCK TABLE ${qualified(plan.child.schema, plan.child.table)} IN SHARE MODE;\n` +
        `    UPDATE ${qualified(plan.parent.schema, plan.parent.table)} AS p SET ${q(plan.parent.column)} = ${aggregate}\n` +
        `        WHERE p.${q(plan.parent.column)} IS DISTINCT FROM ${aggregate};\n` +
        `END;\n${BODY_TAG};`;
}

/** Everything that installs a rollup from nothing, in the order it must run. */
export function rollupStatements(plan: RollupPlan): string[] {
    return [
        ...rollupFunctionStatements(plan),
        ...plan.triggers.flatMap(trigger => rollupTriggerStatements(plan, trigger)),
        rollupBackfillSql(plan)
    ];
}

/**
 * Drop every rollup trigger and function the plan no longer declares: a
 * rollup removed from a table, or whose column was renamed. Only objects a
 * rollup created are touched — triggers bound to a `cora.rollup_*` function,
 * and those functions — so a database with no rollups is never changed by it.
 * A stale trigger is not harmless: once its column is dropped, every write
 * to the child table fails.
 */
export function rollupSweepSql(plans: readonly RollupPlan[]): string {
    const keepFunctions = plans.map(plan => literal(plan.name));
    const keepTriggers = plans.flatMap(plan => plan.triggers.map(t => literal(`${plan.child.schema}.${plan.child.table}.${t.name}`)));
    const notIn = (list: string[]): string => list.length > 0 ? `NOT IN (${list.join(", ")})` : "IS NOT NULL";
    return `DO ${BODY_TAG}\nDECLARE r record;\nBEGIN\n` +
        "    FOR r IN SELECT n.nspname AS schema, c.relname AS tab, t.tgname AS name\n" +
        "        FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace\n" +
        "        JOIN pg_proc f ON f.oid = t.tgfoid JOIN pg_namespace fn ON fn.oid = f.pronamespace\n" +
        `        WHERE NOT t.tgisinternal AND fn.nspname = ${literal(CORABASE_SCHEMA)} AND starts_with(f.proname, ${literal(ROLLUP_FUNCTION_PREFIX)})\n` +
        `          AND n.nspname || '.' || c.relname || '.' || t.tgname ${notIn(keepTriggers)}\n` +
        "    LOOP\n" +
        "        EXECUTE format('DROP TRIGGER IF EXISTS %I ON %I.%I', r.name, r.schema, r.tab);\n" +
        "    END LOOP;\n" +
        "    FOR r IN SELECT f.proname AS name FROM pg_proc f JOIN pg_namespace fn ON fn.oid = f.pronamespace\n" +
        `        WHERE fn.nspname = ${literal(CORABASE_SCHEMA)} AND starts_with(f.proname, ${literal(ROLLUP_FUNCTION_PREFIX)})\n` +
        `          AND f.prorettype = 'trigger'::regtype AND f.proname ${notIn(keepFunctions)}\n` +
        "    LOOP\n" +
        `        EXECUTE format('DROP FUNCTION IF EXISTS %I.%I()', ${literal(CORABASE_SCHEMA)}, r.name);\n` +
        "    END LOOP;\n" +
        `END;\n${BODY_TAG};`;
}

/** What the catalogue holds of rollups: read by `readRollupCatalogue`. */
export interface ExistingRollups {
    /** Function name in `cora` → its comment (empty when it has none). */
    functions: Map<string, string>;
    /** `schema.table.trigger` of every trigger bound to a rollup function. */
    triggers: Set<string>;
}

/** Reads {@link ExistingRollups} with one query per kind. */
export async function readRollupCatalogue(
    client: { query: <T>(sql: string) => Promise<{ rows: T[] }> }
): Promise<ExistingRollups> {
    const functions = new Map<string, string>();
    const triggers = new Set<string>();
    const { rows: functionRows } = await client.query<{ name: string; comment: string | null }>(
        "SELECT f.proname AS name, obj_description(f.oid, 'pg_proc') AS comment FROM pg_proc f " +
        `JOIN pg_namespace n ON n.oid = f.pronamespace WHERE n.nspname = ${literal(CORABASE_SCHEMA)} ` +
        `AND starts_with(f.proname, ${literal(ROLLUP_FUNCTION_PREFIX)}) AND f.prorettype = 'trigger'::regtype`
    );
    for (const row of functionRows) functions.set(row.name, row.comment ?? "");
    const { rows: triggerRows } = await client.query<{ schema: string; tab: string; name: string }>(
        "SELECT n.nspname AS schema, c.relname AS tab, t.tgname AS name FROM pg_trigger t " +
        "JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace " +
        "JOIN pg_proc f ON f.oid = t.tgfoid JOIN pg_namespace fn ON fn.oid = f.pronamespace " +
        `WHERE NOT t.tgisinternal AND fn.nspname = ${literal(CORABASE_SCHEMA)} AND starts_with(f.proname, ${literal(ROLLUP_FUNCTION_PREFIX)})`
    );
    for (const row of triggerRows) triggers.add(`${row.schema}.${row.tab}.${row.name}`);
    return { functions, triggers };
}

/** One statement a boot runs for rollups, and what it is for. */
export interface RollupAction {
    kind: "create-function" | "create-trigger" | "backfill-rollup" | "drop-rollup";
    target: string;
    sql: string;
}

/**
 * What the boot runs so the catalogue holds exactly the planned rollups: a
 * missing or changed function re-created, a missing binding created, a
 * backfill after either, and the sweep when something no longer declared is
 * still there. Nothing when the catalogue already matches.
 */
export function diffRollupsAgainstCatalogue(plans: readonly RollupPlan[], existing: ExistingRollups): RollupAction[] {
    const actions: RollupAction[] = [];
    const planned = new Set(plans.map(plan => plan.name));
    const plannedTriggers = new Set(plans.flatMap(plan => plan.triggers.map(t => `${plan.child.schema}.${plan.child.table}.${t.name}`)));
    const stale = [...existing.functions.keys()].some(name => !planned.has(name))
        || [...existing.triggers].some(key => !plannedTriggers.has(key));
    if (stale) actions.push({ kind: "drop-rollup", target: CORABASE_SCHEMA, sql: rollupSweepSql(plans) });
    for (const plan of plans) {
        let changed = false;
        const current = existing.functions.get(plan.name);
        if (current !== plan.comment) {
            // The same statements under another spelling of a key (a child
            // column renamed in the definition only): the function is what it
            // should be, and only what print-back reads is out of date.
            const installed = current === undefined ? undefined : parseRollupComment(current)?.hash;
            const sameSql = installed !== undefined && installed === hashOf(installSql(plan));
            const statements = rollupFunctionStatements(plan);
            if (sameSql) {
                actions.push({ kind: "create-function", target: plan.fn, sql: statements[statements.length - 1] });
            } else {
                // Only the lock differs: the totals it kept are right, and
                // recomputing them would hold up every write to the child
                // table on the first boot after an upgrade.
                changed = installed !== hashOf(installSql(plan).replaceAll(PARENT_LOCK, PARENT_LOCK_UNTIL_0_43));
                for (const sql of statements) actions.push({ kind: "create-function", target: plan.fn, sql });
            }
        }
        for (const trigger of plan.triggers) {
            const key = `${plan.child.schema}.${plan.child.table}.${trigger.name}`;
            if (existing.triggers.has(key)) continue;
            changed = true;
            for (const sql of rollupTriggerStatements(plan, trigger)) actions.push({ kind: "create-trigger", target: key, sql });
        }
        if (changed) actions.push({ kind: "backfill-rollup", target: `${plan.parent.schema}.${plan.parent.table}.${plan.parent.column}`, sql: rollupBackfillSql(plan) });
    }
    return actions;
}

/** The part of the comment that names the columns of a `where`; nothing when introspection finds each by itself. */
function recordedWhereColumns(where: PolicyExpression | undefined, child: TableDescriptor): Pick<RollupComment, "where"> {
    const names: Record<string, string> = {};
    if (where) {
        renameRollupFields(where, key => {
            const column = columnByKey(child, key)?.column;
            if (column !== undefined && toWireKey(column) !== key) names[key] = column;
            return key;
        });
    }
    return Object.keys(names).length > 0 ? { where: names } : {};
}

/** A rollup's `where` with each column it names, in raw SQL too (`{key}`), under the name `rename` gives it. */
export function renameRollupFields(expression: PolicyExpression, rename: (key: string) => string): PolicyExpression {
    const operand = (value: PolicyOperand): PolicyOperand => value.kind === "field" ? { ...value, name: rename(value.name) } : value;
    switch (expression.kind) {
        case "and":
        case "or":
            return { ...expression, operands: expression.operands.map(each => renameRollupFields(each, rename)) };
        case "not":
            return { ...expression, operand: renameRollupFields(expression.operand, rename) };
        case "compare":
            return { ...expression, left: operand(expression.left), right: operand(expression.right) };
        case "raw":
            return { ...expression, sql: expression.sql.replace(/\{(\w+)\}/g, (_whole, key: string) => `{${rename(key)}}`) };
        default:
            return expression;
    }
}

/** A rollup function's comment, read back: what introspection prints. `undefined` for anything else. */
export function parseRollupComment(comment: string | null | undefined): RollupComment | undefined {
    if (!comment || !comment.startsWith(ROLLUP_COMMENT_PREFIX)) return undefined;
    try {
        const parsed: unknown = JSON.parse(comment.slice(ROLLUP_COMMENT_PREFIX.length));
        if (typeof parsed !== "object" || parsed === null) return undefined;
        const table: unknown = Reflect.get(parsed, "table");
        const column: unknown = Reflect.get(parsed, "column");
        const child: unknown = Reflect.get(parsed, "child");
        const foreignKey: unknown = Reflect.get(parsed, "foreignKey");
        const sourceKey: unknown = Reflect.get(parsed, "sourceKey");
        const value: unknown = Reflect.get(parsed, "value");
        const named: unknown = Reflect.get(parsed, "where");
        const hash: unknown = Reflect.get(parsed, "hash");
        const rollup: unknown = Reflect.get(parsed, "rollup");
        if (typeof table !== "string" || typeof column !== "string" || typeof hash !== "string"
            || typeof child !== "string" || typeof foreignKey !== "string") return undefined;
        if (typeof rollup !== "object" || rollup === null) return undefined;
        const relation: unknown = Reflect.get(rollup, "relation");
        const aggregate: unknown = Reflect.get(rollup, "aggregate");
        if (aggregate !== "count" && aggregate !== "sum" && aggregate !== "min" && aggregate !== "max") return undefined;
        const field: unknown = Reflect.get(rollup, "field");
        const where: unknown = Reflect.get(rollup, "where");
        const descriptor = normalizeRollup(relation, {
            [aggregate]: aggregate === "count" ? true : field,
            ...(where !== undefined ? { where } : {})
        });
        const columns = typeof named === "object" && named !== null
            ? Object.fromEntries(Object.entries(named).filter((entry): entry is [string, string] => typeof entry[1] === "string"))
            : undefined;
        return {
            table, column, child, foreignKey,
            ...(typeof sourceKey === "string" ? { sourceKey } : {}),
            ...(typeof value === "string" ? { value } : {}),
            ...(columns ? { where: columns } : {}),
            rollup: descriptor, hash
        };
    } catch {
        return undefined;
    }
}
