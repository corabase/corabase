import type { ColumnDescriptor, ColumnMask, TableDescriptor } from "@corabase/types";

import { canReadColumn } from "./access";
import type { FieldViewer } from "../collections/field-access";

/**
 * Declared read masks (`access: { read, mask }`): what a caller outside
 * `read` is served in place of the value. A pure function of the mask and the
 * value, so every server that serves a descriptor masks the same way.
 *
 * @module
 */

/** The text that stands for the hidden part of a value when the mask states none. */
export const DEFAULT_MASK_FILL = "****";

/**
 * The value `mask` serves in place of `value`. `null` and `undefined` are
 * served as they are; a value that is not text, under a mask that keeps part
 * of the text, is served as the mask's fill alone.
 *
 * @group Table
 */
export function maskValue(mask: ColumnMask, value: unknown): unknown {
    if (value === null || value === undefined) return value;
    switch (mask.kind) {
        case "redact":
            return mask.value;
        case "last":
        case "first": {
            const fill = mask.fill ?? DEFAULT_MASK_FILL;
            if (typeof value !== "string") return fill;
            // By code point, so a kept character is never half a surrogate pair.
            const characters = Array.from(value);
            if (characters.length <= mask.keep) return fill;
            return mask.kind === "last"
                ? fill + characters.slice(-mask.keep).join("")
                : characters.slice(0, mask.keep).join("") + fill;
        }
        case "email-domain": {
            if (typeof value !== "string") return "***";
            const at = value.lastIndexOf("@");
            return at < 0 ? "***" : `***@${value.slice(at + 1)}`;
        }
    }
}

/**
 * The columns `viewer` is served masked: those with a mask whose `read` list
 * the viewer does not satisfy. Empty on the trusted server plane (no viewer),
 * which reads every value.
 *
 * Every other rule still treats these columns as ones the viewer may not
 * read (`restrictedKeys`): they cannot be filtered, sorted, searched or
 * aggregated on, so the value cannot be recovered by probing.
 *
 * @group Table
 */
export function maskedColumns(table: TableDescriptor, viewer: FieldViewer | undefined): ColumnDescriptor[] {
    if (viewer === undefined) return [];
    return table.columns.filter(column =>
        column.access?.mask !== undefined && column.private !== true && !canReadColumn(column, viewer));
}

/**
 * Whether any column of the table declares a mask: the check a per-row walk
 * makes before doing any work.
 *
 * @group Table
 */
export function hasColumnMasks(table: TableDescriptor): boolean {
    return table.columns.some(column => column.access?.mask !== undefined);
}
