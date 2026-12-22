import { and, or, sql, SQL } from "drizzle-orm";
import { getTableConfig, PgTable } from "drizzle-orm/pg-core";
import { ApiError } from "@corabase/server";
import { DrizzleClient } from "../interfaces";
import { rowsOfResult } from "../utils/result-rows";

/**
 * Explain a write that matched no rows.
 *
 * Row-level security filters UPDATE and DELETE through the policy's USING
 * clause instead of raising: a denied write is reported by Postgres exactly
 * like a successful one that happened to match nothing. Left unchecked, a
 * caller cannot tell "denied" from "done" — the write returns 200/204 and the
 * row is untouched. An agent handed a key with `orders:delete` and no delete
 * policy is the case that makes it concrete: it deletes nothing, forever, and
 * is told it worked every time.
 *
 * Re-reading the target over the *same* RLS-scoped handle separates the two
 * cases. A visible row means the policy rejected the write (403); an invisible
 * one means there is nothing there to write for this caller (404, matching what
 * a GET would say). The re-read is bound by the caller's own policies, so it
 * discloses nothing a plain read wouldn't.
 *
 * Only reached when zero rows matched, so the happy path pays nothing.
 *
 * It lives here, rather than beside its first caller, because every zero-row
 * write has to answer the same question and answer it identically: the rule
 * that a readable-but-unwritable target is a 403 is the contract, and a second
 * copy of it is a second chance to get it wrong.
 *
 * @param handle     The RLS-scoped connection the write ran on — not a fresh
 *                   one, or the re-read would answer for a different caller.
 * @param table      The table the write targeted (the junction, for a link).
 * @param conditions The write's own WHERE terms, reused verbatim.
 * @param denied     Message for the 403: the target is there and was refused.
 * @param missing    Message for the 404: there is nothing there for this caller.
 */
export async function explainZeroRowWrite(
    handle: DrizzleClient,
    table: PgTable,
    conditions: SQL[],
    denied: string,
    missing: string
): Promise<ApiError> {
    const visible = await handle
        .select({ present: sql<number>`1` })
        .from(table)
        .where(and(...conditions))
        .limit(1);

    if (visible.length > 0) {
        return ApiError.forbidden(denied, "WRITE_DENIED");
    }

    return ApiError.notFound(missing);
}

/**
 * What the caller's row-level security policies ask of a row before a DELETE
 * reaches it, as a condition for a SELECT from `table`. `undefined` when none
 * bind this role.
 *
 * Postgres has no statement that says which rows a DELETE would reach without
 * running it (a row lock answers for UPDATE alone), so the policies are read
 * back from the catalogue and combined as Postgres combines them: any
 * permissive one, and every restrictive one. They run as the caller either
 * way. The SELECT policies a DELETE is held to as well apply to the SELECT.
 */
export async function deletePolicyCondition(handle: DrizzleClient, table: PgTable): Promise<SQL | undefined> {
    const { schema, name } = getTableConfig(table);
    const quoted = [...(schema ? [schema] : []), name].map(part => `"${part.replace(/"/g, "\"\"")}"`).join(".");
    const policies = rowsOfResult(await handle.execute(sql`
        SELECT p.polpermissive AS permissive, pg_get_expr(p.polqual, p.polrelid) AS condition
        FROM pg_catalog.pg_class c
        LEFT JOIN pg_catalog.pg_policy p ON p.polrelid = c.oid AND p.polcmd IN ('d', '*') AND p.polqual IS NOT NULL
            AND EXISTS (SELECT 1 FROM unnest(p.polroles) AS r(oid) WHERE r.oid = 0 OR pg_has_role(r.oid, 'USAGE'))
        WHERE c.oid = to_regclass(${quoted}) AND row_security_active(c.oid)`));
    if (policies.length === 0) return undefined;
    const conditions = (permissive: boolean) => policies
        .filter(policy => policy.permissive === permissive && typeof policy.condition === "string")
        .map(policy => sql.raw(`(${String(policy.condition)})`));
    const permitted = or(...conditions(true));
    // No permissive policy for DELETE: nothing may be deleted.
    return permitted ? and(permitted, ...conditions(false)) : sql`false`;
}
