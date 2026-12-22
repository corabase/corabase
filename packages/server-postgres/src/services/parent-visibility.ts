import { and, sql, type SQL } from "drizzle-orm";
import type { PgTable } from "drizzle-orm/pg-core";

import type { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import { idCanAddressTable, pgTableOf, primaryKeyColumns, requirePrimaryKeys, rowIdentityCondition } from "./collection-helpers";
import { currentFieldViewer } from "./field-viewer";
import type { NestedPathHop } from "./nested-path";
import { beforeQueryCondition, hasBeforeQuery, type ReadCallContextProvider } from "./read-scope";
import { softDeleteCondition, type WithDeleted } from "./soft-delete";

/** The uid of the service key and of `corabase.dataAsAdmin` (`SERVICE_IDENTITY` in `@corabase/server`). */
const SERVICE_UID = "service";

/**
 * The rows a nested path goes through, as this caller sees them: one condition
 * that holds when every one of them is a row they could read at its own
 * address, or `undefined` when nothing can hide one.
 *
 * `tickets/2/labels` names ticket 2, and a caller whose `beforeQuery` hides
 * ticket 2 (or for whom it is in the trash) gets a 404 at `tickets/2`. The
 * child's own scope says nothing about that, so without this the path served
 * the hidden row's children, and linked, unlinked and created under it.
 *
 * Compared as `EXISTS`, so a read or a membership test carries it in the
 * statement it already sends, and a hidden parent answers exactly what one
 * that does not exist answers. A parent with neither a `beforeQuery` nor soft
 * delete adds nothing: what its policies hide is the database's to judge.
 *
 * Server code with no caller, or acting as the service identity, reaches
 * children under any parent, as it always has.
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
    if (currentFieldViewer() === undefined) return undefined;
    const conditions: SQL[] = [];
    let service: boolean | undefined;
    for (const { table: runtime, id } of hop.ancestors) {
        const table = pgTableOf(runtime, registry);
        const live = softDeleteCondition(runtime, table, withDeleted ? true : undefined);
        if (!live && !hasBeforeQuery(registry, runtime)) continue;
        service ??= callContext?.().user?.uid === SERVICE_UID;
        if (service) return undefined;

        const keys = requirePrimaryKeys(runtime, registry);
        const [sourceIdColumn] = primaryKeyColumns(table, keys, runtime.slug);
        const scope = await beforeQueryCondition(
            { registry, callContext }, runtime, runtime.slug, table as PgTable<never>,
            { operation: "get", query: {} },
            { owner: runtime, registry, sourceIdColumn }
        );
        if (!live && !scope) continue;
        // An id the key cannot hold names no row, and compared it would be a
        // cast error that aborts the transaction.
        conditions.push(idCanAddressTable(id, table, keys)
            ? sql`EXISTS (SELECT 1 FROM ${table} WHERE ${and(rowIdentityCondition(table, keys, id, runtime.slug), scope, live)})`
            : sql`FALSE`);
    }
    return and(...conditions);
}
