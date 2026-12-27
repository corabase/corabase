/**
 * What one `db push | generate | migrate` works out about the schema, worked
 * out once.
 *
 * Every step of those commands asks for the project's tables and for their
 * plan by itself, about twenty and fifty times in a push. The answers cannot
 * differ within one command: the schema modules are imported once per process,
 * and the plan is a function of the tables. Making them again each time was a
 * fifth of what the driver's process did in a push of sixty tables.
 *
 * Only inside {@link sharingSchemaWork}, and forgotten when its command ends: a
 * server, the doctor and `schema generate` read and plan as they are asked.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { DEFAULT_DATA_SOURCE_KEY, declaredRlsPolicyShape, type CompiledTable } from "@corabase/types";
import type { LoadedTables } from "./load-tables";
import type { PlanOptions, SchemaPlan } from "./plan/types";

interface SchemaWork {
    /** The project's tables, by directory and by which of them were asked for. */
    loads: Map<string, Promise<LoadedTables>>;
    plans: { tables: readonly CompiledTable[]; settings: string; plan: SchemaPlan }[];
}

const currentWork = new AsyncLocalStorage<SchemaWork>();

/** Run `command` with its schema loaded once and each plan of it made once. */
export function sharingSchemaWork<T>(command: () => Promise<T>): Promise<T> {
    return currentWork.run({ loads: new Map(), plans: [] }, command);
}

/**
 * The tables `load` reads, or the ones it read earlier in this command under
 * the same `key`. In arrays of the caller's own. A load that failed is not kept.
 */
export async function loadedOnce(key: string, load: () => Promise<LoadedTables>): Promise<LoadedTables> {
    const work = currentWork.getStore();
    if (!work) return load();
    let loading = work.loads.get(key);
    if (!loading) {
        loading = load();
        work.loads.set(key, loading);
        loading.catch(() => work.loads.delete(key));
    }
    const { descriptors, tables } = await loading;
    return { descriptors: [...descriptors], tables: [...tables] };
}

/**
 * The plan `make` returns, or the one made earlier in this command of the very
 * same tables, in the same order, under the same settings.
 */
export function plannedOnce(tables: readonly CompiledTable[], options: PlanOptions, make: () => SchemaPlan): SchemaPlan {
    const work = currentWork.getStore();
    // `comparedAsText` is what a boot found in its database: never shared.
    if (!work || options.comparedAsText) return make();
    const settings = settingsOf(tables, options);
    const made = work.plans.find(entry => entry.settings === settings
        && entry.tables.length === tables.length
        && entry.tables.every((table, i) => table === tables[i]));
    if (made) return made.plan;
    const plan = make();
    work.plans.push({ tables: [...tables], settings, plan });
    return plan;
}

/** What a plan depends on besides the tables: the extensions, and the policy settings of the databases they are in. */
function settingsOf(tables: readonly CompiledTable[], options: PlanOptions): string {
    const databases = new Set(tables.map(({ descriptor }) => descriptor.database ?? DEFAULT_DATA_SOURCE_KEY));
    return JSON.stringify([
        options.databaseExtensions ?? null,
        [...databases].sort().map(key => [key, declaredRlsPolicyShape(key)])
    ]);
}
