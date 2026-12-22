import { getTableColumns } from "drizzle-orm";
import { PgArray, PgBigInt53, PgTable } from "drizzle-orm/pg-core";
import { int8AsNumber } from "./result-rows";

/**
 * Read a `bigint` column as every answer spells one: a number while a double
 * holds it exactly, its digits past that ({@link int8AsNumber}).
 *
 * Drizzle's `mode: "number"` calls `Number()` on the text, which turns
 * `9007199254740993` into its neighbour. An id read that way addresses another
 * row, and a delete by it deletes that row.
 *
 * Applied where the runtime builds its tables (`buildDrizzleTablesFromSchema`).
 */
export function patchPgBigintExact(tables: Record<string, unknown>): void {
    for (const table of Object.values(tables)) {
        if (!(table instanceof PgTable)) continue;
        for (const column of Object.values(getTableColumns(table))) {
            const holder: unknown = column instanceof PgArray ? column.baseColumn : column;
            // Defined rather than assigned: drizzle types the column `number`,
            // and past 2^53 it is text.
            if (holder instanceof PgBigInt53) Object.defineProperty(holder, "mapFromDriverValue", { value: int8AsNumber, configurable: true, writable: true });
        }
    }
}
