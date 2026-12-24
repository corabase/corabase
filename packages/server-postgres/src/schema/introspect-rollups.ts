/**
 * A `.rollup()` column, read back from the database.
 *
 * The rollup's function in `cora` carries a comment recording what it keeps
 * (`cora:rollup:{…}`, see `rollup-trigger.ts`). Introspection reads those
 * comments and puts the rollup back on its column, so `cora schema introspect`
 * prints `.rollup("orders", { count: true })` rather than a plain column — and
 * the triggers are left out of the "not carried over" report, because the
 * column now says everything they do.
 *
 * The relation, the aggregated column and the columns of the `where` are
 * matched by their SQL names, which the comment records, onto the names
 * introspection gave them.
 */
import { rollupConditionExpression } from "@corabase/common";
import type { ColumnDescriptor, RelationDescriptor, RollupDescriptor } from "@corabase/types";
import { parseRollupComment, renameRollupFields } from "./plan/rollup-trigger";

/**
 * `columns` with the rollups the comments record for `schema.table` put back
 * on their columns (read-only, as a declared rollup compiles).
 *
 * @param childKey The key introspection gave a column of another table, by
 *   its SQL name, when that table was described.
 */
export function applyIntrospectedRollups(
    schema: string,
    table: string,
    columns: readonly ColumnDescriptor[],
    relations: readonly RelationDescriptor[],
    comments: readonly string[],
    childKey: (childTable: string, column: string) => string | undefined
): ColumnDescriptor[] {
    const recorded = comments
        .map(comment => parseRollupComment(comment))
        .filter(comment => comment !== undefined && comment.table === `${schema}.${table}`);
    if (recorded.length === 0) return [...columns];
    return columns.map(column => {
        const found = recorded.find(comment => comment?.column === column.column);
        if (!found) return column;
        const childTable = found.child.slice(found.child.indexOf(".") + 1);
        const relation = relations.find(r => r.kind === "hasMany" && r.target === childTable && r.foreignKey === found.foreignKey);
        const rollup: RollupDescriptor = { ...found.rollup, relation: relation?.name ?? found.rollup.relation };
        if (found.value !== undefined) rollup.field = childKey(childTable, found.value) ?? found.rollup.field;
        const names = found.where;
        const where = names && rollupConditionExpression(rollup, table);
        if (where) {
            rollup.where = renameRollupFields(where, key => (names[key] === undefined ? undefined : childKey(childTable, names[key])) ?? key);
        }
        return { ...column, rollup, readOnly: true };
    });
}
