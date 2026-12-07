/**
 * The two ways a backend is given its tables, for suites that must behave the
 * same under both.
 *
 * - `"definitions"`: the `defineTable` values, compiled (`compileSchema`), as
 *   a project's own process boots.
 * - `"descriptors"`: only their descriptors, through `JSON.stringify` and
 *   `JSON.parse` and `compileTableDescriptors` — what a process that never
 *   imported the source serves. The definitions are compiled once to produce
 *   the descriptors, then dropped: nothing of them crosses the JSON.
 *
 * A suite parametrized with `describe.each(BOOT_MODES)` runs its assertions
 * once per mode; a table that declares hooks or transforms keeps them only in
 * `"definitions"` (code never crosses the JSON), so an assertion about what a
 * hook did belongs to that mode alone.
 */
import { compileSchema, compileTableDescriptors, type CompileSchemaOptions } from "@corabase/common";
import type { AnyTableDef, AnyViewDef, CompiledTable, TableDescriptor } from "@corabase/types";

export const BOOT_MODES = ["definitions", "descriptors"] as const;

export type BootMode = typeof BOOT_MODES[number];

/** The descriptors as they come back from a file: through JSON and nothing else. */
export function throughJson(descriptors: readonly TableDescriptor[]): TableDescriptor[] {
    const parsed: TableDescriptor[] = JSON.parse(JSON.stringify(descriptors));
    return parsed;
}

/** The plain-JSON descriptors of `defs`: what a build writes for a process without the source. */
export function descriptorsOf(defs: readonly (AnyTableDef | AnyViewDef)[], options: CompileSchemaOptions = {}): TableDescriptor[] {
    return throughJson(compileSchema(defs, options).map(table => table.descriptor));
}

/**
 * A compiled table whose stand-in definition refuses to be read: any reader
 * on the path under test that reaches for `def` — rather than the descriptor —
 * fails the suite, by name. The planner and the data path read the descriptor
 * and nothing else.
 */
function withUnreadableDefinition(table: CompiledTable): CompiledTable {
    const refuse = (): never => {
        throw new Error(
            `"${table.descriptor.slug}" is served from its descriptor, and something read its definition (\`CompiledTable.def\`). ` +
            "Read the fact from the descriptor; if it is not there, add it to the descriptor."
        );
    };
    const def = new Proxy(table.def, { get: refuse, has: refuse, ownKeys: refuse, getOwnPropertyDescriptor: refuse });
    return { ...table, def };
}

/**
 * The tables served from `descriptors` alone (`compileTableDescriptors`), each
 * stand-in `def` throwing when read.
 */
export function servedFromDescriptors(descriptors: readonly TableDescriptor[]): CompiledTable[] {
    return compileTableDescriptors(descriptors).map(withUnreadableDefinition);
}

/**
 * The tables a backend runs on, given `defs` the way `mode` gives them. Under
 * `"descriptors"`, each table's stand-in `def` throws when read.
 */
export function compileIn(mode: BootMode, defs: readonly (AnyTableDef | AnyViewDef)[], options: CompileSchemaOptions = {}): CompiledTable[] {
    return mode === "definitions"
        ? compileSchema(defs, options)
        : servedFromDescriptors(descriptorsOf(defs, options));
}
