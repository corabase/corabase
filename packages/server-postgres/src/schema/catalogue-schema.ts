/**
 * The runtime's Drizzle schema, read back from the database it is about to
 * serve.
 *
 * This is the whole point of the module: **the live catalogue is the schema**.
 * Boot-ensure has already created and altered whatever the tables describe
 * by the time this runs, so `information_schema` is both current and complete,
 * and the committed `schema.generated.ts` — which is a build artefact for Atlas,
 * `db push`, `eject` and user code — never decides what the server serves.
 *
 * It used to. The default data source was handed the bundle's generated module
 * and nothing reconciled it, so a file one commit behind the database changed
 * behaviour in ways that looked nothing like "your schema file is old":
 *
 *  - a foreign-key column renamed by boot-ensure (`categorie_id` → `category_id`)
 *    left every request 500ing, because the module still declared the old name;
 *  - a property added to a collection answered `400 VALIDATION_UNKNOWN_FIELDS`
 *    on first save, because the write check reads the table and the table came
 *    from the file, while the column itself existed;
 *  - relations missing from the module were silently missing from list reads.
 *
 * A declared table takes from it the columns it declares, and those only: one
 * the table file does not name (`undeclared-columns.ts`) carries no `.private()`
 * and no `.access()`, so serving it would hand every reader of the table a
 * column nobody said who may read. The catalogue is the whole schema where no
 * table is declared at all ({@link buildBaasSchema}).
 *
 * The catalogue cannot drift from itself. What the generated module is still
 * good for is telling the developer their file is stale — see
 * `generated-schema-diff.ts`, which is now its only reader at boot.
 */
import type { PgTable } from "drizzle-orm/pg-core";
import type { Relations } from "drizzle-orm";
import type { TableDescriptor } from "@corabase/types";
import { declaredSchemaOf, keyForColumn, resolveTableJunctions } from "@corabase/common";
import { toWireKey } from "@corabase/utils";

import { buildDrizzleRelationsFromSchema, buildDrizzleTablesFromSchema, type ColumnKeyResolver } from "./dynamic-tables";
import { AUTH_USERS_COLUMNS } from "./auth-users-columns";
import { bareTableName, buildDrizzleRelationsFromTables } from "./config-relations";
import { introspectSchema, type Queryable } from "./introspect-runtime";
import type { TableMeta } from "./introspect-db-logic";
import { patchPgNumericToNumber } from "../utils/pg-numeric-number-patch";
import { tableSearchColumnNames } from "./search-column";
import { noteUndeclaredColumns } from "./undeclared-columns";

/** The columns auth makes on every users table, declared or not. */
const AUTH_COLUMNS: ReadonlySet<string> = new Set(AUTH_USERS_COLUMNS.map(spec => spec.column));

/** The Postgres schema a table lives in: the one it declares, else `fallback`. */
export function schemaOfTable(table: Pick<TableDescriptor, "schema">, fallback: string): string {
    return declaredSchemaOf(table) ?? fallback;
}

/**
 * How a column of each table is keyed in the Drizzle object.
 *
 * The wire name, which is the column's key — `authorId`, never `author_id` —
 * because that is what every read and write path in this driver indexes tables
 * and rows by, and what the generated module has always emitted. Getting this
 * wrong does not throw: drizzle leaves an unknown key out of the statement and
 * the write reports success having stored nothing. A column the table does not
 * describe is keyed by the camelCase of its name, which is the key a foreign
 * key derived from it would get.
 *
 * Two exceptions, both columns no table declares:
 *
 *  - the generated search columns keep their raw names, because `search_vector`
 *    is how `searchColumnNamesOf` excludes them from responses and how the
 *    condition builder finds the one to match against;
 *  - a table no descriptor claims (a junction) is keyed by its **key** columns'
 *    names, which is also what the generated file does for them — but a
 *    junction that declares `pivot` columns keys those payload columns by
 *    their column key, for the same reason a table does. `joinedAt` with
 *    column `joined_at` has to be one name on both sides or a `_pivot` write
 *    is silently dropped by drizzle and the read serves a key the caller never
 *    declared.
 */
export function columnKeysFromTables(
    descriptors: readonly TableDescriptor[]
): ColumnKeyResolver {
    const byTable = new Map<string, TableDescriptor>();
    const rawColumns = new Map<string, Set<string>>();
    for (const descriptor of descriptors) {
        const table = bareTableName(descriptor.table);
        byTable.set(table, descriptor);
        rawColumns.set(table, new Set(tableSearchColumnNames(descriptor)));
    }
    // The junctions' payload columns, as the pivot the planner emitted them
    // from, so the runtime table and the generated one cannot key them
    // differently.
    const junctionByTable = new Map<string, { keyColumns: Set<string>; pivot: Map<string, string> }>();
    for (const junction of resolveTableJunctions(descriptors).values()) {
        if (junction.pivot.length === 0) continue;
        junctionByTable.set(junction.table, {
            keyColumns: new Set(junction.endpoints.map(endpoint => endpoint.junctionColumn)),
            pivot: new Map(junction.pivot.map(column => [column.column, column.key]))
        });
    }
    return (tableName, columnName) => {
        const descriptor = byTable.get(tableName);
        if (!descriptor) {
            const junction = junctionByTable.get(tableName);
            if (!junction || junction.keyColumns.has(columnName)) return columnName;
            return junction.pivot.get(columnName) ?? toWireKey(columnName);
        }
        if (rawColumns.get(tableName)?.has(columnName)) return columnName;
        return keyForColumn(descriptor, columnName) ?? toWireKey(columnName);
    };
}

/**
 * The columns each table is joined on, or a declared order sorts by, as the
 * relations name them (by SQL name or by key), per `schema.table`, or per bare
 * name for what a relation names so: a junction, a step of a `via`. A relation
 * may name a column its table does not declare (`rel.hasMany(reviews, {
 * foreignKey: "product_ref" })`), and still has to find it.
 */
function columnsRelationsName(descriptors: readonly TableDescriptor[], defaultSchema: string): Map<string, Set<string>> {
    const named = new Map<string, Set<string>>();
    const add = (table: string, names: string | readonly string[] | undefined): void => {
        if (names === undefined) return;
        const known = named.get(table) ?? new Set<string>();
        named.set(table, known);
        // A `via` step may spell a column `table.column`.
        for (const name of typeof names === "string" ? [names] : names) known.add(name.slice(name.lastIndexOf(".") + 1));
    };
    const qualified = (descriptor: TableDescriptor): string => `${schemaOfTable(descriptor, defaultSchema)}.${bareTableName(descriptor.table)}`;
    const tableOf = new Map(descriptors.map(descriptor => [descriptor.slug, qualified(descriptor)]));
    for (const descriptor of descriptors) {
        const own = qualified(descriptor);
        for (const relation of descriptor.relations) {
            const target = tableOf.get(relation.target);
            switch (relation.kind) {
                case "belongsTo":
                    add(own, relation.localKey);
                    break;
                case "hasOne":
                case "hasMany":
                    add(own, relation.sourceKey);
                    if (target) add(target, relation.foreignKey);
                    if (target && relation.kind === "hasMany") add(target, relation.orderBy?.map(([field]) => field));
                    break;
                case "manyToMany":
                    add(relation.through.table, [
                        relation.through.sourceKey, relation.through.targetKey,
                        ...relation.through.pivot.map(column => column.column)
                    ]);
                    break;
                case "via": {
                    let previous = own;
                    for (const step of relation.steps) {
                        for (const on of Array.isArray(step.on) ? step.on : [step.on]) {
                            add(previous, on.from);
                            add(step.table, on.to);
                        }
                        previous = step.table;
                    }
                    break;
                }
            }
        }
    }
    return named;
}

/** The part of a table's catalogue entry made of the columns `keep` accepts. */
function columnsOnly(meta: TableMeta, keep: (columnName: string) => boolean): TableMeta {
    return {
        ...meta,
        columns: meta.columns.filter(column => keep(column.column_name)),
        // A key is a key whole; the table's own key is the one it declares.
        pks: meta.pks.every(keep) ? meta.pks : []
    };
}

/** The columns of one declared table that its definition does not declare. */
export interface UndeclaredColumns {
    slug: string;
    /** `schema.table`. */
    table: string;
    /** SQL names, in the table's order. */
    columns: string[];
    /** Declared with `defineView`: its columns are its query's. */
    view: boolean;
}

export interface CatalogueSchema {
    /** Drizzle tables, keyed by bare table name. */
    tables: Record<string, PgTable>;
    /** Drizzle relations, keyed `<table>Relations`. */
    relations: Record<string, Relations>;
    /** Introspected metadata per table — what the boot diff compares against. */
    meta: Map<string, TableMeta>;
    /** Tables declared for this source that the database does not have. */
    missing: string[];
    /**
     * What the declared tables hold and do not declare, which is not in
     * `tables`. The auth columns every users table has are left out: auth made
     * them, and nobody has to do anything about them.
     */
    undeclared: UndeclaredColumns[];
}

/**
 * Read the tables this data source serves out of `information_schema`.
 *
 * Restricted to the tables handed in, because the driver is given every table
 * the project declares while each database holds only its own: an unfiltered
 * read had a second source (`database("analytics")`) reporting the default's
 * tables as its own. Junction tables come too — they back no declared table
 * and a many-to-many is unreadable without them.
 *
 * Every schema the tables name is read, not just `public`. The users table
 * lives in `cora`, and a run restricted to `public` would leave the registry
 * with no table for it at all. A table that declares no schema is read from
 * `defaultSchema`.
 */
export async function readCatalogueSchema(options: {
    client: Queryable;
    /** This data source's tables, and the targets of their relations. */
    tables: readonly TableDescriptor[];
    defaultSchema: string;
    /**
     * Serve every column the database has. For the users table auth declares in
     * a project whose tables are read from the database: there is no table file
     * to add a column to.
     */
    everyColumn?: boolean;
}): Promise<CatalogueSchema> {
    const { client, tables: descriptors, defaultSchema, everyColumn } = options;

    /** schema → the tables wanted from it. */
    const wanted = new Map<string, Set<string>>();
    const want = (schema: string, table: string) => {
        const set = wanted.get(schema) ?? new Set<string>();
        wanted.set(schema, set);
        set.add(table);
    };

    for (const descriptor of descriptors) {
        want(schemaOfTable(descriptor, defaultSchema), bareTableName(descriptor.table));
    }
    // Junctions are created in `public`, full stop — `resolveTableJunctions`
    // hardcodes it and the three generators agree with it.
    for (const junction of resolveTableJunctions(descriptors).values()) {
        want(junction.schema, junction.table);
    }

    // No prototype: a table named `constructor` read as one already there, was
    // never read back, and every request to it answered 500.
    const tables: Record<string, PgTable> = Object.create(null);
    const meta = new Map<string, TableMeta>();
    const missing: string[] = [];
    const undeclared: UndeclaredColumns[] = [];
    const relationNames = columnsRelationsName(descriptors, defaultSchema);

    for (const [schema, names] of wanted) {
        // Each table by its own declaration: another schema's of the same name
        // declares other columns, under other keys and rules.
        const here = descriptors.filter(descriptor => schemaOfTable(descriptor, defaultSchema) === schema);
        const declaredBy = new Map(here.map(descriptor => [bareTableName(descriptor.table), descriptor]));
        const columnKey = columnKeysFromTables([...descriptors.filter(descriptor => !here.includes(descriptor)), ...here]);
        // Views too: a `defineView` reads one.
        const live = await introspectSchema(client, schema, { views: true });
        const present = new Map<string, TableMeta>();
        for (const name of names) {
            const found = live.tablesMap.get(name);
            if (!found) {
                missing.push(schema === defaultSchema ? name : `${schema}.${name}`);
                continue;
            }
            // First schema to carry a name wins. Two schemas holding a table of
            // the same name is the `search_path` hazard the drift report
            // explains; the registry is keyed by bare name either way, so this
            // only picks which one is served — the one whose table asked.
            if (tables[name]) continue;
            present.set(name, found);
            meta.set(name, found);
        }

        // What a table holds and does not declare stays out of the table that is
        // served; the whole one is kept beside it for `storedTableOf`.
        const served = new Map(present);
        const whole = new Map<string, TableMeta>();
        const extras = new Map<string, string[]>();
        for (const [name, found] of present) {
            const descriptor = everyColumn ? undefined : declaredBy.get(name);
            if (!descriptor) continue;
            const declared = new Set([...descriptor.columns.map(column => column.column), ...tableSearchColumnNames(descriptor)]);
            const extra = found.columns.map(column => column.column_name).filter(column => !declared.has(column));
            if (extra.length === 0) continue;
            const joined = [relationNames.get(`${schema}.${name}`), relationNames.get(name)];
            served.set(name, columnsOnly(found, column =>
                declared.has(column) || joined.some(known => known?.has(column) === true || known?.has(columnKey(name, column)) === true)));
            whole.set(name, found);
            extras.set(name, extra);
            const unexpected = descriptor.auth ? extra.filter(column => !AUTH_COLUMNS.has(column)) : extra;
            if (unexpected.length > 0) undeclared.push({ slug: descriptor.slug, table: `${schema}.${name}`, columns: unexpected, view: descriptor.kind === "view" });
        }
        Object.assign(tables, buildDrizzleTablesFromSchema(served, schema, columnKey));

        const stored = buildDrizzleTablesFromSchema(whole, schema, columnKey);
        const forAuth = buildDrizzleTablesFromSchema(new Map([...whole]
            .filter(([name]) => declaredBy.get(name)?.auth)
            .map(([name, found]) => [name, columnsOnly(found, column =>
                AUTH_COLUMNS.has(column) || extras.get(name)?.includes(column) !== true)])), schema, columnKey);
        patchPgNumericToNumber(stored);
        patchPgNumericToNumber(forAuth);
        for (const [name, extra] of extras) {
            noteUndeclaredColumns(tables[name], {
                stored: stored[name],
                auth: forAuth[name],
                columns: new Map(extra.map(column => [columnKey(name, column), column]))
            });
        }
    }

    return {
        tables,
        relations: buildDrizzleRelationsFromTables(descriptors, tables),
        meta,
        missing,
        undeclared
    };
}

/**
 * The BaaS variant: no tables are declared, so every table in one schema is
 * served, described from the catalogue (`descriptors`), and the relations are
 * derived from the foreign keys.
 *
 * Kept apart from {@link readCatalogueSchema} because the two answer different
 * questions. Here the database is the entire specification; there it supplies
 * the columns for a specification the project already wrote down.
 */
export function buildBaasSchema(
    tablesMap: Map<string, TableMeta>,
    pgSchemaName: string,
    descriptors: readonly TableDescriptor[]
): { tables: Record<string, PgTable>; relations: Record<string, Relations> } {
    const columnKey = columnKeysFromTables(descriptors);
    const tables = buildDrizzleTablesFromSchema(tablesMap, pgSchemaName, columnKey);
    return {
        tables,
        relations: buildDrizzleRelationsFromSchema(tablesMap, tables, columnKey)
    };
}
