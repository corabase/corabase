import { columnByKey, hasColumnMasks, maskedColumns, maskValue, type FieldViewer } from "@corabase/common";
import type { TableDescriptor } from "@corabase/types";

/**
 * Declared read masks at the row strip (`stripUnreadable`).
 *
 * A masked column is a column the caller may not read: the strip deletes it
 * with every other one, so everything that asks "may this caller read it" —
 * filters, sorts, search, aggregates, `_matches`, caller SQL — keeps refusing
 * it. Then, and only on a row being served, the masked value goes back under
 * the name the real one arrived under (the key, or the SQL name a raw row
 * carries).
 *
 * The real value is read in this process and replaced before the row leaves
 * it; it is never sent. The one door that does not pass here is SQL run as
 * the caller (`DataDriver.sql`), which drops the column instead
 * (`withoutUnreadableColumns`).
 *
 * @module
 */

/** One masked value, under the name to put it back under. */
export interface MaskedEntry {
    name: string;
    value: unknown;
}

/** The masked values of the columns in `row` that `viewer` is served masked. */
export function masksOf(row: Record<string, unknown>, table: TableDescriptor, viewer: FieldViewer | undefined): MaskedEntry[] {
    if (!hasColumnMasks(table)) return [];
    const out: MaskedEntry[] = [];
    for (const column of maskedColumns(table, viewer)) {
        const mask = column.access?.mask;
        if (mask === undefined) continue;
        // By its SQL name too, unless that is the key of another column.
        for (const name of columnByKey(table, column.column) ? [column.key] : [column.key, column.column]) {
            if (name in row) out.push({ name, value: maskValue(mask, row[name]) });
        }
    }
    return out;
}

/** Put the masked values back on a row the strip has run over. */
export function putBackMasked(row: Record<string, unknown>, masked: readonly MaskedEntry[]): void {
    for (const { name, value } of masked) row[name] = value;
}
