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
 * introspection gave them. A rollup names a `hasMany`, and introspection only
 * finds one behind a foreign key to the table's key: where the database has no
 * such constraint, the relation the rollup was declared over is written too.
 */
import { rollupConditionExpression } from "@corabase/common";
import type { ColumnDescriptor, RelationDescriptor, RollupDescriptor } from "@corabase/types";
import { firstFreeKey } from "@corabase/utils";
import { parseRollupComment, renameRollupFields, type RollupComment } from "./plan/rollup-trigger";

/** What {@link applyIntrospectedRollups} needs to know of the rest of the schema. */
export interface RollupSurroundings {
    /**
     * The key introspection gave a column of another table, by its SQL name;
     * `undefined` when that table was not described.
     */
    childKey: (childTable: string, column: string) => string | undefined;
    /** The column of this table a foreign key of `childTable` points at, when it is not the key. */
    referencedColumn: (childTable: string, foreignKey: string) => string | undefined;
    /** Every key and relation name of the table; a relation added here is added to it. */
    taken: Set<string>;
    /** Says what the file does not carry. */
    note: (text: string) => void;
}

/** The comments that record a rollup of `schema.table`, parsed. */
export function rollupsOf(schema: string, table: string, comments: readonly string[]): RollupComment[] {
    return comments
        .map(comment => parseRollupComment(comment))
        .filter((comment): comment is RollupComment => comment !== undefined && comment.table === `${schema}.${table}`);
}

/**
 * `columns` with the rollups the comments record for `schema.table` put back
 * on their columns (read-only, as a declared rollup compiles).
 *
 * With `complete` (the source generator), a rollup whose `hasMany` is not
 * among `relations` gets one, pushed onto it; and one whose rows are in a
 * table with no file is left a read-only column, and said.
 */
export function applyIntrospectedRollups(
    schema: string,
    table: string,
    columns: readonly ColumnDescriptor[],
    relations: RelationDescriptor[],
    comments: readonly string[],
    around: RollupSurroundings,
    complete: boolean
): ColumnDescriptor[] {
    const recorded = rollupsOf(schema, table, comments);
    if (recorded.length === 0) return [...columns];
    const named = new Set<RelationDescriptor>();
    const relationOf = (found: RollupComment, childTable: string): string | undefined => {
        const sourceKey = found.sourceKey ?? around.referencedColumn(childTable, found.foreignKey);
        const match = relations.find(r => r.kind === "hasMany" && r.target === childTable && r.foreignKey === found.foreignKey && r.sourceKey === sourceKey);
        if (match && complete && !named.has(match) && !around.taken.has(found.rollup.relation)) {
            // The name the project gave the relation, which the comment kept.
            match.name = found.rollup.relation;
            around.taken.add(match.name);
        }
        if (match) {
            named.add(match);
            return match.name;
        }
        if (!complete) return found.rollup.relation;
        if (!found.child.startsWith(`${schema}.`) || around.childKey(childTable, found.foreignKey) === undefined) return undefined;
        const name = firstFreeKey([found.rollup.relation, `${childTable}_by_${found.foreignKey}`], around.taken);
        around.taken.add(name);
        const added: RelationDescriptor = {
            name,
            kind: "hasMany",
            target: childTable,
            cardinality: "many",
            foreignKey: found.foreignKey,
            ...(sourceKey !== undefined ? { sourceKey } : {})
        };
        relations.push(added);
        named.add(added);
        return name;
    };
    return columns.map(column => {
        const found = recorded.find(comment => comment.column === column.column);
        if (!found) return column;
        const childTable = found.child.slice(found.child.indexOf(".") + 1);
        const relation = relationOf(found, childTable);
        if (relation === undefined) {
            around.note(`"${column.column}" is kept by triggers on ${found.child}, which has no file here, so it is written as a read-only column. ` +
                "A push of these files removes those triggers, and nothing keeps the column up to date after that.");
            return { ...column, readOnly: true };
        }
        const rollup: RollupDescriptor = { ...found.rollup, relation };
        if (found.value !== undefined) rollup.field = around.childKey(childTable, found.value) ?? found.rollup.field;
        const names = found.where;
        const where = names && rollupConditionExpression(rollup, table);
        if (where) {
            rollup.where = renameRollupFields(where, key => (names[key] === undefined ? undefined : around.childKey(childTable, names[key])) ?? key);
        }
        return { ...column, rollup, readOnly: true };
    });
}
