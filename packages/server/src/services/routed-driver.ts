import type { BatchWriteProps, DataDriver } from "@corabase/types";
import { ApiError } from "../api/errors";
import { scopeDataDriver, supportsRlsScoping, type ScopeIdentity } from "../auth/rls-scope";

/** A driver over several databases; see {@link routeByTable}. */
interface RoutedDriver extends DataDriver {
    /** The driver of the database `path`'s table is in, scoped as this one is. */
    driverServing(path: string): DataDriver;
}

function isRoutedDriver(driver: DataDriver): driver is RoutedDriver {
    return "driverServing" in driver && typeof driver.driverServing === "function";
}

/** The driver to read or write `path` with: `driver` itself, unless it routes. */
export function driverServing(driver: DataDriver, path: string): DataDriver {
    return isRoutedDriver(driver) ? driver.driverServing(path) : driver;
}

/**
 * The driver to write `paths` with in one transaction.
 *
 * @throws ApiError 400 BATCH_UNSUPPORTED when they are in several databases.
 */
export function driverServingAll(driver: DataDriver, paths: readonly string[]): DataDriver {
    const [only = driver, ...others] = new Set(paths.map(path => driverServing(driver, path)));
    if (others.length > 0) {
        throw ApiError.badRequest(
            "A batch is one transaction in one database, and these operations reach several. Send one batch per database.",
            "BATCH_UNSUPPORTED"
        );
    }
    return only;
}

/** The driver operations whose first argument says which table they are on. */
const BY_TABLE: ReadonlySet<PropertyKey> = new Set<keyof DataDriver>([
    "fetchCollection", "listenCollection", "fetchOne", "listenOne", "save", "saveMany", "updateMany", "updateWhere",
    "deleteWhere", "refreshView", "delete", "deleteAll", "updateRelationPivot", "deleteMany", "checkUniqueField", "count",
    "scanStoredRows", "serveStoredRows", "isFilterCombinationValid"
]);

/** What an operation's first argument names its table with: the path, `{ path }`, or `delete`'s `{ row: { path } }`. */
type Addressed = string | { path?: string; row?: { path: string } };

const pathOf = (target: Addressed): string =>
    typeof target === "string" ? target : target.path ?? target.row?.path ?? "";

/** `name` of `owner`, called on it; a refusal when that database's driver has no such operation. */
function call(owner: object | undefined, name: PropertyKey, args: unknown[]): unknown {
    const operation: unknown = owner && Reflect.get(owner, name);
    if (typeof operation !== "function") {
        throw new ApiError(501, "NOT_SUPPORTED", `The driver of the database this table is in does not support ${String(name)}.`);
    }
    return Reflect.apply(operation, owner, args);
}

/**
 * One driver over a project's several databases, for a caller that names its
 * table only when it reads or writes (`getDriver(c)` in a function): each
 * operation goes to the driver of the database its table is in. What names no
 * table (`sql`, `admin`) is the default database's.
 */
export function routeByTable(databases: {
    defaultDriver: DataDriver;
    /** Every driver, the default among them. */
    all: readonly DataDriver[];
    /** The driver of the database `path`'s table is in. Throws for a database with none. */
    serving: (path: string) => DataDriver;
}): DataDriver {
    const { defaultDriver, all, serving } = databases;
    const own: Record<PropertyKey, unknown> = {
        driverServing: serving,
        batchWrite: (props: BatchWriteProps) =>
            call(driverServingAll(routed, props.operations.map(operation => operation.path)), "batchWrite", [props]),
        // One snapshot is one database's: the default's reads share it, and a
        // read of another's table is one of its own there, as it is with a
        // driver that has no `readTogether`.
        ...(defaultDriver.readTogether && {
            readTogether: <T>(work: (driver: DataDriver) => Promise<T>) => defaultDriver.readTogether!(together => {
                const on = (driver: DataDriver): DataDriver => driver === defaultDriver ? together : driver;
                return work(routeByTable({ defaultDriver: together, all: all.map(on), serving: path => on(serving(path)) }));
            })
        }),
        // Whichever of them can: one that cannot is served as it is alone.
        ...(all.some(supportsRlsScoping) && {
            withAuth: async (user: ScopeIdentity) => {
                const scoped = new Map<DataDriver, DataDriver>();
                for (const driver of all) scoped.set(driver, await scopeDataDriver(driver, user));
                const as = (driver: DataDriver): DataDriver => {
                    const found = scoped.get(driver);
                    if (!found) throw ApiError.internal("A database driver was not scoped to the caller.");
                    return found;
                };
                return routeByTable({
                    defaultDriver: as(defaultDriver),
                    all: [...scoped.values()],
                    serving: path => as(serving(path))
                });
            }
        }),
        ...(defaultDriver.restFetchService && {
            restFetchService: new Proxy(defaultDriver.restFetchService, {
                get: (_, name) => (path: string, ...rest: unknown[]) => call(serving(path).restFetchService, name, [path, ...rest])
            })
        })
    };
    const routed: DataDriver = new Proxy(defaultDriver, {
        has: (target, name) => name in own || name in target,
        get(target, name) {
            if (name in own) return own[name];
            const value: unknown = Reflect.get(target, name);
            if (typeof value !== "function") return value;
            if (!BY_TABLE.has(name)) return value.bind(target);
            return (first: Addressed, ...rest: unknown[]) => call(serving(pathOf(first)), name, [first, ...rest]);
        }
    });
    return routed;
}
