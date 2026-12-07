/**
 * The code a project needs running, listed.
 *
 * Everything a table says as data is served from its descriptor. What is left
 * is code: the tables' hooks, their columns' transforms, the auth table's
 * lifecycle hooks, the global hooks, the custom functions, the crons, the
 * project's own MCP tools and its storage authorizer. {@link listProjectCode}
 * names each, with an address a person can find it by. An empty list means
 * the project is declarative: it can be served from its descriptors without
 * its source.
 *
 * @module
 */
import { TABLE_HOOK_TIERS, type CompiledTable, type JsonPathStep, type TableHookFlags, type TableHooks } from "@corabase/types";

import { listTransforms } from "./compile-schema";

/**
 * When a hook runs relative to the write's transaction.
 *
 * - `"in-transaction"`: inside it. A throw rolls the write back, and the hook
 *   holds the transaction open while it runs.
 * - `"after-commit"`: once the write has committed. It cannot undo the write.
 *
 * @group Schema
 */
export type HookTiming = "in-transaction" | "after-commit";

/**
 * One piece of code a project needs running.
 *
 * `address` is how a person finds it: `orders.hooks.afterSave`,
 * `authors.bio.transform`, `users.auth.onCreateUser`, `hooks.beforeSave`,
 * `functions/send-invoice.ts`, `crons/nightly-report.ts`,
 * `mcp.tools.deploy`, `storage.storageAuthorize`.
 *
 * @group Schema
 */
export type ProjectCodeEntry =
    | {
        /** A table's own hook (`defineTable({ hooks })`). */
        kind: "tableHook";
        address: string;
        /** The table's slug. */
        table: string;
        /** The hook's name. */
        hook: string;
        timing: HookTiming;
    }
    | {
        /** A column's `.transform()`, on the column or inside its value. */
        kind: "columnTransform";
        address: string;
        table: string;
        /** The column's key. */
        column: string;
        /** From the column's value to the position the transform is declared on; `[]` for the column itself. */
        path: JsonPathStep[];
        /** Which of its hooks it declares. */
        hooks: ("beforeSave" | "afterRead")[];
    }
    | {
        /** A `defineAuthTable` lifecycle hook (`auth.onCreateUser`, `auth.onResetPassword`). */
        kind: "authHook";
        address: string;
        table: string;
        hook: "onCreateUser" | "onResetPassword";
    }
    | {
        /** A global table hook (`backend/hooks.ts`), run for every table. */
        kind: "globalHook";
        address: string;
        hook: string;
        timing: HookTiming;
    }
    | {
        /** A custom function file. */
        kind: "function";
        address: string;
    }
    | {
        /** A cron job file. */
        kind: "cron";
        address: string;
    }
    | {
        /** A tool the backend serves on `/mcp` in place of, or beside, the data tools. */
        kind: "mcpTool";
        address: string;
        name: string;
    }
    | {
        /** The project's `storageAuthorize`. */
        kind: "storageAuthorize";
        address: string;
    };

/**
 * What a backend was configured with, beside its tables: the inputs of
 * {@link listProjectCode}. Each list is what the caller found; leave out what
 * it did not look at.
 *
 * @group Schema
 */
export interface ProjectCodeSources {
    /** The compiled tables: their hooks, transforms and auth hooks, or the descriptors' flags for them. */
    tables: readonly CompiledTable[];
    /** The global table hooks (`hooks` in the backend options, `backend/hooks.ts`), or the names of the ones declared. */
    globalHooks?: TableHooks | readonly string[];
    /** The custom function files, relative to the functions directory. */
    functions?: readonly string[];
    /** The cron job files, relative to the crons directory. */
    crons?: readonly string[];
    /** The tools the backend serves on `/mcp` (`mcp.tools`). */
    mcpTools?: readonly { name: string }[];
    /** Whether the project declares a `storageAuthorize`. */
    storageAuthorize?: boolean;
}

/** Whether `hook` names a hook a table can declare, so its tier is known. */
function isTableHookName(hook: string): hook is keyof typeof TABLE_HOOK_TIERS {
    return Object.prototype.hasOwnProperty.call(TABLE_HOOK_TIERS, hook);
}

/**
 * When a hook runs, by its name: after the commit for a hook of the
 * `"after-commit"` tier (`TABLE_HOOK_TIERS`), tied to the write's transaction
 * for every other, and for a name this version does not know.
 *
 * @group Schema
 */
export function hookTiming(hook: string, _flags?: TableHookFlags): HookTiming {
    return isTableHookName(hook) && TABLE_HOOK_TIERS[hook] === "after-commit" ? "after-commit" : "in-transaction";
}

/** The order hooks are listed in: the order they run in a request, then any other by name. */
const HOOK_ORDER = ["beforeQuery", "afterRead", "beforeSave", "afterSave", "afterSaveError", "beforeDelete", "afterDelete", "afterCommit"];

function byHookOrder(a: string, b: string): number {
    const rank = (hook: string): number => {
        const index = HOOK_ORDER.indexOf(hook);
        return index === -1 ? HOOK_ORDER.length : index;
    };
    return rank(a) - rank(b) || a.localeCompare(b);
}

/** `bio`, `bio.links[]`, `blocks[](image).url`: a JSON path after the column key. */
function pathAddress(path: readonly JsonPathStep[]): string {
    return path.map(step => ("field" in step ? `.${step.field}` : "items" in step ? "[]" : `(${step.variant})`)).join("");
}

/** The names of the hooks an object declares as functions, or the names given. */
function declaredHookNames(hooks: TableHooks | readonly string[] | undefined): string[] {
    if (hooks === undefined) return [];
    if (Array.isArray(hooks)) return hooks.filter((name): name is string => typeof name === "string");
    return Object.entries(hooks).filter(([, hook]) => typeof hook === "function").map(([name]) => name);
}

/** One table's code: its hooks, its transforms and its auth hooks. */
function tableCode(table: CompiledTable): ProjectCodeEntry[] {
    const { descriptor } = table;
    const slug = descriptor.slug;
    const out: ProjectCodeEntry[] = [];

    const hooks = new Set<string>([
        ...declaredHookNames(table.hooks),
        ...Object.entries(descriptor.hooks ?? {}).filter(([, declared]) => declared === true).map(([name]) => name)
    ]);
    for (const hook of [...hooks].sort(byHookOrder)) {
        out.push({ kind: "tableHook", address: `${slug}.hooks.${hook}`, table: slug, hook, timing: hookTiming(hook, descriptor.hooks) });
    }

    const transforms = listTransforms(table);
    const listed = new Set<string>();
    for (const transform of transforms) {
        const declared: ("beforeSave" | "afterRead")[] = [];
        if (typeof transform.transform.beforeSave === "function") declared.push("beforeSave");
        if (typeof transform.transform.afterRead === "function") declared.push("afterRead");
        const address = `${slug}.${transform.column}${pathAddress(transform.path)}.transform`;
        listed.add(address);
        out.push({ kind: "columnTransform", address, table: slug, column: transform.column, path: transform.path, hooks: declared });
    }
    // A table served from its descriptor has no code in hand: its columns' own
    // transforms are still named by the descriptor.
    for (const column of descriptor.columns) {
        if (column.transforms === undefined) continue;
        const address = `${slug}.${column.key}.transform`;
        if (listed.has(address)) continue;
        const declared: ("beforeSave" | "afterRead")[] = [];
        if (column.transforms.beforeSave) declared.push("beforeSave");
        if (column.transforms.afterRead) declared.push("afterRead");
        out.push({ kind: "columnTransform", address, table: slug, column: column.key, path: [], hooks: declared });
    }

    const authHooks = new Set<"onCreateUser" | "onResetPassword">();
    if (table.auth?.onCreateUser || descriptor.auth?.hooks?.onCreateUser) authHooks.add("onCreateUser");
    if (table.auth?.onResetPassword || descriptor.auth?.hooks?.onResetPassword) authHooks.add("onResetPassword");
    for (const hook of authHooks) out.push({ kind: "authHook", address: `${slug}.auth.${hook}`, table: slug, hook });
    return out;
}

/**
 * Every piece of code a project needs running, each with its address: the
 * tables' hooks (with when each runs), their columns' transforms (with the
 * JSON path inside the column), the auth table's lifecycle hooks, the global
 * hooks, each function and cron file, each MCP tool and the storage
 * authorizer. Tables in the order given, then the rest in that order.
 *
 * A table's hooks are read from its compiled code when it has some and from
 * its descriptor's flags otherwise, so a table served from its descriptor
 * still reports the code it was declared with.
 *
 * Empty means the project is declarative: everything it does is data, and it
 * can be served from its descriptors alone.
 *
 * Pure.
 *
 * @example
 * ```ts
 * listProjectCode({ tables: compileSchema([orders]) });
 * // [{ kind: "tableHook", address: "orders.hooks.afterSave", table: "orders", hook: "afterSave", timing: "in-transaction" }]
 * ```
 *
 * @group Schema
 */
export function listProjectCode(sources: ProjectCodeSources): ProjectCodeEntry[] {
    const out: ProjectCodeEntry[] = sources.tables.flatMap(tableCode);
    for (const hook of declaredHookNames(sources.globalHooks).sort(byHookOrder)) {
        out.push({ kind: "globalHook", address: `hooks.${hook}`, hook, timing: hookTiming(hook) });
    }
    for (const file of sources.functions ?? []) out.push({ kind: "function", address: `functions/${file}` });
    for (const file of sources.crons ?? []) out.push({ kind: "cron", address: `crons/${file}` });
    for (const tool of sources.mcpTools ?? []) out.push({ kind: "mcpTool", address: `mcp.tools.${tool.name}`, name: tool.name });
    if (sources.storageAuthorize === true) out.push({ kind: "storageAuthorize", address: "storage.storageAuthorize" });
    return out;
}

/** When a hook runs, in words: on a read, or where it sits relative to the write's transaction. */
function hookWhen(hook: string, timing: HookTiming): string {
    if (hook === "beforeQuery" || hook === "afterRead") return "on every read";
    return timing === "after-commit" ? "after the write commits" : "inside the write's transaction";
}

/**
 * {@link listProjectCode}'s answer in plain words: one line saying whether the
 * project can be served without its source, then one line per entry.
 *
 * @group Schema
 */
export function describeProjectCode(entries: readonly ProjectCodeEntry[]): string[] {
    if (entries.length === 0) return ["This project is declarative: it can be served without its source."];
    const lines = [`Needs its own runtime because of ${entries.length === 1 ? "1 piece" : `${entries.length} pieces`} of code:`];
    for (const entry of entries) {
        switch (entry.kind) {
            case "tableHook":
            case "globalHook":
                lines.push(`  ${entry.address} (${hookWhen(entry.hook, entry.timing)})`);
                break;
            case "columnTransform":
                lines.push(`  ${entry.address} (${entry.hooks.join(", ")})`);
                break;
            default:
                lines.push(`  ${entry.address}`);
        }
    }
    return lines;
}
