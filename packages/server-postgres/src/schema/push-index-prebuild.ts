/**
 * The indexes `cora db push` builds before it applies its plan.
 *
 * Corabase derives a btree for every `belongsTo` key and every junction's target
 * column (15b00afcd). On a table that already exists — every table of a
 * project upgraded across that release — the index is missing, and a push left
 * it to Atlas, which builds it inside the push's one transaction: a plain
 * `CREATE INDEX`, holding writes to the table for the whole build, about 0.4 s
 * at a million rows and 6 s at ten million. Atlas's own concurrent mode would
 * run the entire apply outside a transaction, which the push relies on. An
 * index declared on a table that already has its rows is the same build.
 *
 * So the push builds those first, `CONCURRENTLY`, with the builder the boot
 * uses for the same indexes (`deferred-index-build.ts`: one at a time, a lock
 * budget for getting the table, an INVALID leftover dropped and rebuilt, a
 * claim shared with booting instances), after the plan was read and nothing
 * refused it: a push that stops has built nothing. The statements of those that
 * are there are then taken out of the plan. One it could not build stays in it.
 *
 * Only an index whose columns are already there: a column this push adds is
 * created by Atlas, and its index with it, on a column that holds no values.
 */
import { declaredDatabaseExtensions, type CompiledTable } from "@corabase/types";
import { planSchema, quoteSqlLiteral } from "./plan/plan-schema";
import { diffPlanAgainstCatalogue, type DeferredIndexBuild } from "./plan/diff-plan";
import type { ResolvedPredicate } from "./table-index";
import { readExistingSchema, type Queryable } from "./ensure-tables";

/** Every index the tables plan, against what the database holds. */
async function planLiveIndexes(client: Queryable, tables: readonly CompiledTable[]) {
    const schema = planSchema(tables, { databaseExtensions: declaredDatabaseExtensions() });
    const schemas = Array.from(new Set(schema.tables.map(table => table.schema)));
    // No row probes: whether a table holds rows decides only constraints on a
    // column being added, which this does not plan.
    const existing = await readExistingSchema(client, schemas, { probeTables: () => [] });
    const plan = diffPlanAgainstCatalogue(schema, existing, { deferLiveIndexes: true });
    return { schema, existing, plan };
}

const predicateColumns = (predicate: ResolvedPredicate | null): string[] =>
    !predicate ? [] : "and" in predicate ? predicate.and.flatMap(predicateColumns) : [predicate.column];

/** The derived and declared indexes a live table lacks (or holds INVALID) whose columns it already has. */
export async function missingIndexesOfLiveTables(
    client: Queryable,
    tables: readonly CompiledTable[]
): Promise<DeferredIndexBuild[]> {
    const { schema, existing, plan } = await planLiveIndexes(client, tables);

    const specs = new Map(schema.tables.flatMap(table => table.indexes)
        .map(spec => [`${spec.schema}.${spec.indexName}`, spec]));
    return plan.deferredIndexes.filter(build => {
        const spec = specs.get(`${build.schema}.${build.indexName}`);
        // A UNIQUE one is a rule the rows may break: Atlas's transaction undoes
        // the whole push then, where a build ahead of it would leave a husk.
        if (!spec || spec.unique) return false;
        const columns = existing.tables.get(`${build.schema}.${build.table}`);
        if (!columns) return false;
        return [...spec.keys.map(key => key.column), ...spec.include, ...predicateColumns(spec.predicate)].every(column => columns.has(column));
    });
}

/**
 * The planned indexes the database holds INVALID: UNIQUE, search and vector
 * ones too. A build that failed left them, by a boot over repeated values or by
 * a connection that went away. Atlas and `IF NOT EXISTS` go by the name, so a
 * push took each for built and said all was in place.
 */
export async function unfinishedIndexesOfLiveTables(
    client: Queryable,
    tables: readonly CompiledTable[]
): Promise<DeferredIndexBuild[]> {
    const { plan } = await planLiveIndexes(client, tables);
    return plan.deferredIndexes.filter(build => build.invalid);
}

/** Which of `indexes` the database has, finished and in use (`schema.index`). */
export async function existingIndexes(client: Queryable, indexes: readonly DeferredIndexBuild[]): Promise<string[]> {
    if (indexes.length === 0) return [];
    const { rows } = await client.query<{ name: string }>(
        `SELECT n.nspname || '.' || c.relname AS name
         FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE i.indisvalid AND n.nspname || '.' || c.relname IN (${indexes.map(index => quoteSqlLiteral(`${index.schema}.${index.indexName}`)).join(", ")})`
    );
    return rows.map(({ name }) => name);
}

/** Drops an index a failed build left INVALID, and nothing else: not one another session is building. */
export async function dropInvalidIndex(client: Queryable, index: DeferredIndexBuild): Promise<boolean> {
    const name = `"${index.schema}"."${index.indexName}"`;
    const { rows } = await client.query<{ unfinished: boolean }>(
        `SELECT NOT i.indisvalid AND NOT EXISTS (SELECT 1 FROM pg_stat_progress_create_index p WHERE p.relid = i.indrelid) AS unfinished
         FROM pg_index i WHERE i.indexrelid = to_regclass(${quoteSqlLiteral(name)})`
    );
    if (rows[0]?.unfinished !== true) return false;
    await client.query(`DROP INDEX CONCURRENTLY IF EXISTS ${name}`);
    return true;
}
