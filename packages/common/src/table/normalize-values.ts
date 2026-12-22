import { JUNCTION_PIVOT_KEY, type ColumnDescriptor, type ColumnValidation, type JsonShape, type TableDescriptor } from "@corabase/types";
import { fieldOperationKind, isColumnFieldOperation } from "./field-operations";
import { pivotTable } from "./junction";
import { relationsOfKind } from "./relations";

/**
 * The rules of `validate()` that change a value instead of judging it:
 * `trim`, `lowercase` and `uppercase`.
 *
 * One definition for every place that applies them: the driver, to what it
 * stores; the API's write validation, to what the other rules judge; and the
 * panel's form.
 *
 * @module
 */

type TextRules = Pick<ColumnValidation, "trim" | "lowercase" | "uppercase">;

/**
 * A text with its declared `trim`, `lowercase` and `uppercase` applied, in
 * that order.
 *
 * @group Table
 *
 * @internal Shared by the driver, the write validation and the CMS form; not part of the public API.
 */
export function normalizeText(value: string, rules: TextRules | undefined): string {
    if (!rules) return value;
    let result = value;
    if (rules.trim) result = result.trim();
    if (rules.lowercase) result = result.toLowerCase();
    if (rules.uppercase) result = result.toUpperCase();
    return result;
}

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === "object" && value !== null && !Array.isArray(value) && !(value instanceof Date);

/** `items` through `normalize`; the same array when nothing changes. */
function normalizeItems(items: unknown[], normalize: (item: unknown) => unknown): unknown[] {
    const out = items.map(normalize);
    return out.some((item, index) => item !== items[index]) ? out : items;
}

/** `record` with `key` set to `value`; the same object when it already is. */
function withKey(record: Record<string, unknown>, key: string, value: unknown): Record<string, unknown> {
    return record[key] === value ? record : { ...record, [key]: value };
}

function normalizeJson(value: unknown, node: JsonShape): unknown {
    switch (node.kind) {
        case "string":
            return typeof value === "string" ? normalizeText(value, node.validate) : value;
        case "object": {
            if (!isPlainRecord(value)) return value;
            let out = value;
            for (const [field, child] of Object.entries(node.fields)) {
                if (Object.hasOwn(value, field)) out = withKey(out, field, normalizeJson(value[field], child));
            }
            return out;
        }
        case "array":
            return Array.isArray(value) ? normalizeItems(value, item => normalizeJson(item, node.of)) : value;
        case "oneOf": {
            if (!isPlainRecord(value) || !Object.hasOwn(value, node.valueField)) return value;
            const type = value[node.typeField];
            if (typeof type !== "string" || !Object.hasOwn(node.variants, type)) return value;
            return withKey(value, node.valueField, normalizeJson(value[node.valueField], node.variants[type]));
        }
        default:
            return value;
    }
}

/** The items of a list column: a native array's, or a `json.array()`'s. */
function normalizeList(items: unknown[], column: ColumnDescriptor): unknown[] {
    const shape = column.json;
    if (shape?.kind === "array") return normalizeItems(items, item => normalizeJson(item, shape.of));
    const rules = column.element?.validate;
    if (!rules) return items;
    return normalizeItems(items, item => typeof item === "string" ? normalizeText(item, rules) : item);
}

/** What `$push` appends and `$merge` sets, normalized as the same value written whole is. */
function normalizeFieldOperation(operation: Record<string, unknown>, column: ColumnDescriptor): Record<string, unknown> {
    const kind = fieldOperationKind(column);
    if (kind === "array" && operation.$push !== undefined) {
        const pushed = operation.$push;
        return withKey(operation, "$push", Array.isArray(pushed)
            ? normalizeList(pushed, column)
            : normalizeList([pushed], column)[0]);
    }
    if (kind === "document" && column.json && isPlainRecord(operation.$merge)) {
        return withKey(operation, "$merge", normalizeJson(operation.$merge, column.json));
    }
    return operation;
}

function normalizeColumnValue(value: unknown, column: ColumnDescriptor): unknown {
    if (typeof value === "string") {
        return column.json ? normalizeJson(value, column.json) : normalizeText(value, column.validate);
    }
    if (typeof value !== "object" || value === null) return value;
    if (isPlainRecord(value) && isColumnFieldOperation(value, column)) return normalizeFieldOperation(value, column);
    if (column.json) return normalizeJson(value, column.json);
    return Array.isArray(value) ? normalizeList(value, column) : value;
}

/**
 * The values of a write as they are stored: every `trim`, `lowercase` and
 * `uppercase` the table declares applied to its value — a column's, an array
 * item's, a JSON field's at any depth, a `_pivot` column's, and what a `$push`
 * or `$merge` adds.
 *
 * With `keepKeys`, the primary key is left as sent: an update names a stored
 * row by it, and one stored before the rule existed must stay addressable.
 *
 * Returns `values` itself when nothing changes.
 *
 * @group Table
 *
 * @internal Shared by the driver and the write validation; not part of the public API.
 */
export function normalizeWriteValues<V extends Record<string, unknown>>(
    table: TableDescriptor,
    values: V,
    options?: { keepKeys?: boolean }
): V {
    const changed: Record<string, unknown> = {};
    for (const column of table.columns) {
        if (!Object.hasOwn(values, column.key)) continue;
        if (options?.keepKeys && (column.primaryKey || table.primaryKey.includes(column.key))) continue;
        const value = values[column.key];
        const normalized = normalizeColumnValue(value, column);
        if (normalized !== value) changed[column.key] = normalized;
    }
    for (const relation of relationsOfKind(table, "manyToMany")) {
        if (relation.through.pivot.length === 0 || !Object.hasOwn(values, relation.name)) continue;
        const links = values[relation.name];
        if (!Array.isArray(links)) continue;
        const junction = pivotTable(table, relation);
        const normalized = normalizeItems(links, link => {
            if (!isPlainRecord(link)) return link;
            const pivot = link[JUNCTION_PIVOT_KEY];
            return isPlainRecord(pivot) ? withKey(link, JUNCTION_PIVOT_KEY, normalizeWriteValues(junction, pivot)) : link;
        });
        if (normalized !== links) changed[relation.name] = normalized;
    }
    return Object.keys(changed).length > 0 ? { ...values, ...changed } : values;
}
