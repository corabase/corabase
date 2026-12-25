import type { ColumnDescriptor, JoinStep, RelationDescriptor, TableDescriptor } from "@corabase/types";

type ViaDescriptor = Extract<RelationDescriptor, { kind: "via" }>;

/** The one column a step names on `side`, which is a column of `table`; `undefined` when it names several, or another table's. */
function stepColumn(step: JoinStep, side: "from" | "to", table: string): string | undefined {
    const conditions = Array.isArray(step.on) ? step.on : [step.on];
    if (conditions.length !== 1) return undefined;
    const named = conditions[0][side];
    const columns = Array.isArray(named) ? named : [named];
    if (columns.length !== 1) return undefined;
    const dot = columns[0].lastIndexOf(".");
    if (dot >= 0 && columns[0].slice(0, dot) !== table) return undefined;
    return columns[0].slice(dot + 1);
}

/**
 * Whether a default's SQL calls a function or reads the clock. Text and casts
 * are left out first, which may hold a parenthesis of their own.
 */
function isComputed(expression: string): boolean {
    const bare = expression
        .replace(/'(?:[^']|'')*'/g, "")
        .replace(/::\s*"?\w+"?(?:\."?\w+"?)?(?:\s+varying)?\s*(?:\([\d,\s]*\))?/gi, "");
    return /[\w"]\s*\(|\b(?:current_(?:date|time|timestamp|user)|localtime(?:stamp)?)\b/i.test(bare);
}

/**
 * Whether the column holds only what the database put there, so a link deleted
 * and made again loses nothing by it: a number, a random id, the time. A
 * constant default is no such value. `quantity` with a default of 1 is what
 * somebody ordered. Nor is one the schema does not state, except for the row's
 * own id.
 */
function filledByDatabase(column: ColumnDescriptor): boolean {
    const given = column.default;
    return given?.kind === "random-uuid" || given?.kind === "identity"
        || (given?.kind === "sql" && isComputed(given.expression))
        || (given?.kind === "database" && column.primaryKey === true)
        || column.generated !== undefined
        || column.rollup !== undefined
        || column.stamp?.value === "now"
        || column.type.kind === "serial" || column.type.kind === "smallserial" || column.type.kind === "bigserial";
}

const columnNamed = (table: TableDescriptor, name: string): ColumnDescriptor | undefined =>
    table.columns.find(column => column.column === name) ?? table.columns.find(column => column.key === name);

/** Whether `column` of `table` is the foreign key of a relation to `to`: then `table` holds the key, not `to`. */
const pointsAt = (table: TableDescriptor, column: string, to: string): boolean =>
    table.relations.some(relation => relation.kind === "belongsTo" && relation.target === to
        && (relation.localKey === column || relation.localField === column));

/**
 * Whether links can be written through a `via`, given every table it joins.
 *
 * Writing a to-many `via` deletes the middle table's rows for the links left
 * out and inserts rows of two values for the new ones. That is right for a
 * table that holds the links and nothing else. Through any other it deleted
 * content: `products.orders` over `order_items` took the order lines with
 * their quantities, `authors.reviews` over `posts` took the posts.
 *
 * So the middle table must be one the schema knows, hold the key to both ends,
 * and beside them only columns the database computes. A to-one `via` writes the
 * column its step joins to on the target, which must not be the target's own
 * primary key.
 */
function writesOnlyLinks(source: TableDescriptor, relation: ViaDescriptor, tables: readonly TableDescriptor[]): boolean {
    // A table's name is unique within its schema only; the chain's own comes first.
    const tableNamed = (name: string) =>
        tables.find(table => table.table === name && table.schema === source.schema) ?? tables.find(table => table.table === name);
    const target = tables.find(table => table.slug === relation.target);
    const last = relation.steps[relation.steps.length - 1];
    if (!target || last.table !== target.table) return false;

    if (relation.cardinality === "one") {
        const written = stepColumn(last, "to", target.table);
        if (written === undefined || stepColumn(last, "from", source.table) === undefined) return false;
        return columnNamed(target, written)?.primaryKey !== true;
    }

    const [first] = relation.steps;
    if (first.table === source.table || first.table === target.table) return false;
    const sourceEnd = stepColumn(first, "from", source.table);
    const sourceKey = stepColumn(first, "to", first.table);
    const targetKey = stepColumn(last, "from", first.table);
    const targetEnd = stepColumn(last, "to", target.table);
    if (sourceEnd === undefined || sourceKey === undefined || targetKey === undefined || targetEnd === undefined) return false;

    const middle = tableNamed(first.table);
    if (!middle) {
        // The junction a `manyToMany` creates: its two keys, and its payload.
        const junction = tables.flatMap(table => table.relations)
            .find(candidate => candidate.kind === "manyToMany" && candidate.through.table === first.table);
        if (junction?.kind !== "manyToMany") return false;
        const { through } = junction;
        return sourceKey !== targetKey
            && [sourceKey, targetKey].every(key => key === through.sourceKey || key === through.targetKey)
            && through.pivot.every(filledByDatabase);
    }

    if (middle.kind !== "table") return false;
    const keys = [columnNamed(middle, sourceKey), columnNamed(middle, targetKey)];
    const [toSource, toTarget] = keys;
    if (!toSource || !toTarget || toSource === toTarget) return false;
    if (pointsAt(source, sourceEnd, middle.slug) || pointsAt(target, targetEnd, middle.slug)) return false;
    // Its own identity is what others point at, not a key to one of them.
    if (keys.some(key => key?.primaryKey && middle.primaryKey.length === 1 && key.foreignKeyOf === undefined)) return false;
    return middle.columns.every(column => keys.includes(column) || filledByDatabase(column));
}

/** Settle each `via`'s `writable`, which only the tables together can tell. */
export function settleViaWritable(tables: readonly TableDescriptor[]): void {
    for (const table of tables) {
        for (const relation of table.relations) {
            if (relation.kind === "via" && relation.writable) relation.writable = writesOnlyLinks(table, relation, tables);
        }
    }
}
