import { and, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
import { parseIdValues, policyTableFromDescriptor, tableEffectiveRules } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";

import type { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import { DrizzleConditionBuilder } from "../utils/drizzle-conditions";
import { idCanAddressTable, pgTableOf, primaryKeyColumns, requirePrimaryKeys, rowIdentityCondition } from "./collection-helpers";
import { assertRelationReadable } from "./FetchService";
import { currentFieldViewer } from "./field-viewer";
import type { NestedPathHop } from "./nested-path";
import { beforeQueryCondition, hasBeforeQuery, type ReadCallContextProvider } from "./read-scope";
import { softDeleteCondition, type WithDeleted } from "./soft-delete";

/** The uid of the service key and of `corabase.dataAsAdmin` (`SERVICE_IDENTITY` in `@corabase/server`). */
const SERVICE_UID = "service";

/** The rows of one relation of one parent row, as a condition on the relation's target table. */
export function relationScope(
    registry: PostgresTableRegistry,
    hop: Pick<NestedPathHop, "parent" | "parentId" | "relation" | "target">
): SQL {
    const parentPks = requirePrimaryKeys(hop.parent, registry);
    // An id the key cannot hold names no parent, which has no rows.
    const parentTable = registry.getPgTable(hop.parent.descriptor.table);
    if (parentTable && !idCanAddressTable(hop.parentId, parentTable, parentPks)) return sql`FALSE`;
    const parsedParent = parseIdValues(hop.parentId, parentPks);
    // What a single-column link compares against. A link from a composite
    // key has no such value, and `findRelationDefects` refuses one at boot.
    const parsedParentId = parsedParent[parentPks[0].fieldName];

    // The parent row by every key column, for the shapes that read it.
    const parent = () => {
        const table = pgTableOf(hop.parent, registry);
        const columns = primaryKeyColumns(table, parentPks, hop.parent.slug);
        return {
            table,
            key: columns.map((column, i) => ({ column, value: parsedParent[parentPks[i].fieldName] }))
        };
    };

    const targetTable = pgTableOf(hop.target, registry);
    const targetPks = requirePrimaryKeys(hop.target, registry);
    const targetIdColumn = targetTable[targetPks[0].fieldName as keyof typeof targetTable] as AnyPgColumn;
    if (!targetIdColumn) {
        throw new Error(`ID field '${targetPks[0].fieldName}' not found in table '${hop.target.slug}'`);
    }

    return DrizzleConditionBuilder.buildRelationScopeCondition(
        hop.relation,
        parent,
        parsedParentId as string | number,
        targetTable,
        targetIdColumn,
        registry
    );
}

/**
 * Whether the table's rules leave every row readable to every caller. No for
 * a grant that anything narrows (a condition, a role, a Postgres role), and
 * for a table with any restrictive rule on its reads.
 */
function readableByAll(table: TableDescriptor): boolean {
    const reads = tableEffectiveRules(policyTableFromDescriptor(table)).filter(rule =>
        (rule.operations?.length ? rule.operations : [rule.operation ?? "all"]).some(operation => operation === "select" || operation === "all"));
    return reads.every(rule => rule.mode !== "restrictive") && reads.some(rule =>
        "access" in rule && rule.access === "public" && !("condition" in rule && rule.condition !== undefined)
        && rule.roles === undefined && rule.pgRoles === undefined);
}

/**
 * The rows a nested path goes through, as this caller sees them: one condition
 * that holds when every one of them is a row the one before it has, and one
 * they could read at its own address. `undefined` when neither can fail.
 *
 * `orders/1/items/7/notes` names item 7 *of order 1*. An item of another order
 * is not at that address, whoever asks: its notes are listed, and a write goes
 * under it, only through its own order.
 *
 * `tickets/2/labels` names ticket 2, and a caller whose `beforeQuery` hides
 * ticket 2 (or for whom it is in the trash) gets a 404 at `tickets/2`. The
 * child's own scope says nothing about that, so without this the path served
 * the hidden row's children, and linked, unlinked and created under it.
 *
 * Compared as `EXISTS`, so a read or a membership test carries it in the
 * statement it already sends, and a hidden parent answers exactly what one
 * that does not exist answers. The policies on the parent hide it there too,
 * so a parent whose rows are not all public to read is always asked for.
 *
 * Server code with no caller, or acting as the service identity, sees the rows
 * a `beforeQuery` or the trash hides, so it reaches children under them.
 *
 * @param withDeleted the caller asked for the trash (`?deleted=`, a purge), so
 *   a parent in it is one they can see.
 */
export async function visibleParents(
    registry: PostgresTableRegistry,
    callContext: ReadCallContextProvider | undefined,
    hop: NestedPathHop,
    withDeleted?: WithDeleted
): Promise<SQL | undefined> {
    const conditions = parentage(registry, hop);
    if (currentFieldViewer() === undefined) return and(...conditions);
    let service: boolean | undefined;
    for (const { table: runtime, id } of hop.ancestors) {
        const table = pgTableOf(runtime, registry);
        const live = softDeleteCondition(runtime, table, withDeleted ? true : undefined);
        const ruled = !readableByAll(runtime.descriptor);
        if (!live && !ruled && !hasBeforeQuery(registry, runtime)) continue;
        service ??= callContext?.().user?.uid === SERVICE_UID;
        if (service) return and(...conditions);

        const keys = requirePrimaryKeys(runtime, registry);
        const [sourceIdColumn] = primaryKeyColumns(table, keys, runtime.slug);
        const scope = await beforeQueryCondition(
            { registry, callContext }, runtime, runtime.slug, table as PgTable<never>,
            { operation: "get", query: {} },
            { owner: runtime, registry, sourceIdColumn }
        );
        if (!live && !ruled && !scope) continue;
        // An id the key cannot hold names no row, and compared it would be a
        // cast error that aborts the transaction.
        conditions.push(idCanAddressTable(id, table, keys)
            ? sql`EXISTS (SELECT 1 FROM ${table} WHERE ${and(rowIdentityCondition(table, keys, id, runtime.slug), scope, live)})`
            : sql`FALSE`);
    }
    return and(...conditions);
}

/** That every row the path goes through belongs, by the relation named, to the row before it. */
function parentage(registry: PostgresTableRegistry, hop: NestedPathHop): SQL[] {
    return hop.ancestors.flatMap(({ table: runtime, id, through }, i) => {
        if (!through) return [];
        const parent = hop.ancestors[i - 1];
        // Whose row this is, is that relation's value.
        assertRelationReadable(parent.table, through.relationKey, through.relation, "a nested path", registry.relatedTables());
        const parentTable = pgTableOf(parent.table, registry);
        const table = pgTableOf(runtime, registry);
        const keys = requirePrimaryKeys(runtime, registry);
        if (!idCanAddressTable(id, table, keys) || !idCanAddressTable(parent.id, parentTable, requirePrimaryKeys(parent.table, registry))) return [sql`FALSE`];
        const scope = relationScope(registry, { parent: parent.table, parentId: parent.id, relation: through.relation, target: runtime });
        return [sql`EXISTS (SELECT 1 FROM ${table} WHERE ${and(rowIdentityCondition(table, keys, id, runtime.slug), scope)})`];
    });
}
