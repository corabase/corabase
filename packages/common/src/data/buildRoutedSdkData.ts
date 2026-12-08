import { CorabaseClientError, CorabaseSdkData, SDKTableClient, type BatchOperation, type BatchResult } from "@corabase/types";
import { toSnakeCase } from "@corabase/utils";

/**
 * What can be routed: anything with the SDK's `.table(slug)` accessor — a
 * whole {@link CorabaseSdkData}, or just its `table` method — and, where the
 * source has one, its cross-table `batch`.
 */
export type RoutableSdkData = {
    table(slug: string): SDKTableClient;
    batch?(operations: BatchOperation[]): Promise<BatchResult>;
};

/**
 * Parameters for {@link buildRoutedSdkData}.
 */
export interface RoutedSdkDataParams<T extends RoutableSdkData = CorabaseSdkData> {
    /**
     * The default data source: every table that does not resolve to an entry
     * in `sources`.
     */
    defaultData: T;

    /** Per-data-source data, keyed by data-source key (e.g. `"analytics"`). */
    sources: Record<string, T>;

    /**
     * The data-source key of a table slug or path (`resolveDataSource(…).key`).
     * `undefined`, or a key absent from `sources`, routes to the default.
     */
    resolveKey: (slugOrPath: string) => string | undefined;

    /**
     * The slug a property names (`data.myNotes`). Absent, a property is its
     * snake_case (`my_notes`). See `createAccessorSlugResolver`.
     */
    resolveAccessor?: (property: string) => string;
}

/**
 * SDK data that sends each table to the data source it is declared on.
 *
 * `.table(path)` (and `data.products`-style access) resolves the table's
 * data-source key through `resolveKey` and reads the matching entry of
 * `sources`, the default otherwise. With no `sources` it returns
 * `defaultData` itself, so a single-source setup keeps its identity.
 *
 * @example
 * const data = buildRoutedSdkData({
 *     defaultData: buildSdkData(postgresDriver),
 *     sources: { analytics: buildSdkData(analyticsDriver) },
 *     resolveKey: (slug) => resolveDataSource(registry.getTable(slug), defs).key
 * });
 */
export function buildRoutedSdkData<T extends RoutableSdkData = CorabaseSdkData>({
    defaultData,
    sources,
    resolveKey,
    resolveAccessor
}: RoutedSdkDataParams<T>): T {
    // Nothing to route: the default untouched (its identity is an effect dependency).
    if (!sources || Object.keys(sources).length === 0) {
        return defaultData;
    }

    function resolve(slugOrPath: string): T {
        const key = resolveKey(slugOrPath);
        if (key && sources[key]) return sources[key];
        return defaultData;
    }

    function getAccessor(slugOrPath: string): SDKTableClient {
        return resolve(slugOrPath).table(slugOrPath);
    }

    const slugOf = (accessor: string): string => resolveAccessor?.(accessor) ?? toSnakeCase(accessor);

    // A batch is one transaction, and a transaction lives in one database: it
    // goes whole to the source its tables are on. Without this the proxy read
    // `batch` as a table of that name, and `data.batch(…)` was "not a
    // function" in every project that declares a second database.
    const batch = async (operations: BatchOperation[]): Promise<BatchResult> => {
        const keys = new Set<string | undefined>();
        if (Array.isArray(operations)) {
            for (const operation of operations) {
                const key = resolveKey(slugOf(operation.table));
                keys.add(key && sources[key] ? key : undefined);
            }
        }
        if (keys.size > 1) {
            const names = [...keys].map(key => key ?? "the default database").join(" and ");
            throw new CorabaseClientError(
                `A batch is one transaction in one database, and these operations reach ${names}. Send one batch per database.`,
                { code: "BATCH_UNSUPPORTED" }
            );
        }
        const [key] = [...keys];
        const source = key ? sources[key] : defaultData;
        if (!source.batch) {
            throw new CorabaseClientError("This data source cannot write a batch atomically.", { code: "BATCH_UNSUPPORTED" });
        }
        return source.batch(operations);
    };

    const target = { table: getAccessor, batch } as T;

    return new Proxy(target, {
        get(_target, prop: string | symbol) {
            if (prop === "table") return getAccessor;
            if (prop === "batch") return batch;
            if (typeof prop === "symbol") return undefined;
            if (prop === "then" || prop === "toJSON" || prop === "$$typeof") return undefined;
            // A table's own accessor name, else camelCase → snake_case, as `buildSdkData` names it.
            return getAccessor(slugOf(prop));
        }
    });
}
