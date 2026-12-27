import { eq, and, is, isNotNull, isNull, or, sql, SQL, TransactionRollbackError } from "drizzle-orm";
import { AnyPgColumn, PgTable } from "drizzle-orm/pg-core";
// import { NodePgDatabase } from "drizzle-orm/node-postgres";
import { FilterValues, JUNCTION_PIVOT_KEY, CorabaseApiError, type LogicalCondition, columnTypeLabel, joinConditions } from "@corabase/types";
import { createStampKeys } from "@corabase/common";
import { DrizzleConditionBuilder } from "../utils/drizzle-conditions";
import { deriveRowAddress,
    assertAccountId,
    assertWritableColumns,
    requireTableAt,
    pgTableOf,
    getPrimaryKeys,
    idCanAddressTable,
    isPresentKey,
    requirePrimaryKeys,
    rowIdentityCondition,
    rowsIdentityCondition,
    parseIdValues,
    buildCompositeId
} from "./collection-helpers";
import { sanitizeAndConvertDates, serializeDataToServer } from "../data-transformer";
import { rowsOfResult } from "../utils/result-rows";
import { RelationService } from "./RelationService";
import { beforeQueryCondition, hasBeforeQuery, type ReadCallContextProvider } from "./read-scope";
import { RelationWriteService } from "./RelationWriteService";
import { columnKeyOf, joinsOnNaturalKey, pointsBack } from "./relation-tables";
import { assertRelationReadable, FetchService, type WrittenRowShape } from "./FetchService";
import { DrizzleClient } from "../interfaces";
import { PostgresTableRegistry } from "../model/PostgresTableRegistry";
import type { RuntimeTable } from "../model/runtime-table";
import {
    assertNoReadOnlyRelationValues,
    assertWritableThrough,
    isJunctionBackedRelation,
    isNestedPath,
    resolveNestedPath,
    type NestedPathHop
} from "./nested-path";
import { ApiError, logger, splitFieldOps } from "@corabase/server";
import { brokenFieldOpBounds, compileFieldOpBounds, compileFieldOps, fieldOpBoundsError } from "./field-op-sql";
import { extractPgError, extractCauseMessage, pgErrorToFriendlyMessage, isRowLevelSecurityDenial } from "../utils/pg-error-utils";
import { dataRefusal } from "../utils/data-refusal";
import { tableToWrite } from "../schema/undeclared-columns";
import { deletePolicyCondition, explainZeroRowWrite } from "./write-denial";
import { planUnreadableInsert } from "./unreadable-insert";
import { writeIsUndoneWhole } from "./write-transaction-scope";
import { canonicalValue } from "./realtime-prefilter";
import { andSoftDelete, filterNamesTrash, resolveSoftDelete, rowInTrashError, softDeleteColumn, withSoftDelete } from "./soft-delete";
import { visibleParents } from "./parent-visibility";
import { canReadRelation } from "./row-pipeline";
import { commitWithNextStatement, inTransaction } from "../pipelined-transaction";

/** How {@link PersistService.save} writes a row that may already be stored. */
export interface PersistSaveOptions {
    /** INSERT ... ON CONFLICT DO UPDATE. See `SaveProps.upsert`. */
    upsert?: boolean;
    /** The conflict target, instead of the primary key. See `SaveProps.onConflict`. */
    onConflict?: readonly string[];
    /**
     * Keys of `values` that belong to the INSERT alone: what the create
     * pipeline filled in rather than what the caller wrote — a declared
     * literal `.default()`, a tenant stamp. When an upsert's INSERT meets a stored
     * row, those columns keep the value they have. The create-time stamps
     * (`.onCreateNow()`, `.onCreateUser()`) are left out of the conflict-update
     * without being named here.
     */
    insertOnlyKeys?: readonly string[];
    /**
     * The caller did not read the row this update addresses, so the write is
     * what establishes it is there: an UPDATE that matched nothing is the 404
     * (`explainZeroRowWrite`), and an update that sets no column reads the row
     * instead of assuming it.
     */
    unreadRow?: boolean;
    /**
     * An update of a row that must not be in the trash, which its statement
     * says itself: a row another write trashed since it was read is not
     * there to update, and is the same 404 as one deleted for good.
     */
    live?: boolean;
    /**
     * Nothing follows this write in its transaction, so its last statement
     * may carry the `COMMIT` — see `commitWithNextStatement`. Honoured only
     * where the row is the last thing written (no relation or junction
     * write after it).
     */
    commitsTransaction?: boolean;
    /**
     * `false`: the caller does not want the row back, so a plain insert the
     * caller's policies let them make and not read is made without reading it
     * (see `unreadable-insert.ts`). The answer is then the row as written, for
     * the server alone, and `onUnreadable` is called to say so.
     * `true`: the door always answers the row, so a refusal names no way around it.
     */
    returning?: boolean;
    /** Called when the row answered is one the caller may not be shown. */
    onUnreadable?: () => void;
    /**
     * Asks for the stored row an update replaces, whole, in one statement
     * more. It is locked as it is read, right before the UPDATE, so it is the
     * version that UPDATE replaces: a read without the lock may be of one
     * another write has replaced since. Not called when the caller's policies
     * hide the row from an update, which then changes nothing.
     *
     * An upsert that would update looks for its row the same way first;
     * finding none, it tries the INSERT alone. `null` says that the row was
     * added. Not called when another write put it there in between.
     */
    onReplaced?: (row: Record<string, unknown> | null) => void;
    /**
     * An upsert's caller that must know whether it inserted. The INSERT then
     * runs alone first, and this is called when a stored row holds the key,
     * before the statement that updates it. The statement's own answer does not
     * say which it did: `xmax` would, and no partitioned table can return it.
     *
     * `storedId` asks the database which row that is, for a caller that does
     * not find it by the values sent: a trigger may have rewritten them. It
     * costs a statement, and answers `undefined` when no row is there anymore.
     */
    onStoredRow?: (storedId: () => Promise<string | undefined>) => Promise<void>;
    /**
     * Through a many-to-many path, what puts the row in the parent's set once
     * it is written, in place of the junction row this service writes: the
     * driver's save of the parent, or nothing for a row already in it.
     */
    link?: (targetId: string | number) => Promise<void>;
}

/**
 * How an upsert treats a row already on its conflict target, beyond replacing
 * it: leave it as it is (`ignoreDuplicates`), or replace it only when it
 * matches `conflictWhere`. A row left alone is answered as `undefined`.
 */
export interface ConflictRule {
    /** `ON CONFLICT DO NOTHING`. */
    ignoreDuplicates?: boolean;
    /** `ON CONFLICT DO UPDATE … WHERE`, over the stored row's columns. */
    conflictWhere?: FilterValues<string>;
}

/** One row of a {@link PersistService.saveRows} batch: its values and what its INSERT alone may write. */
export interface PersistBatchRow {
    values: Record<string, unknown>;
    insertOnlyKeys?: readonly string[];
}

/**
 * The most rows one INSERT of a batch carries, and the most values: Postgres
 * takes at most 65,535 parameters in a statement.
 */
const BATCH_MAX_ROWS = 1000;
const BATCH_MAX_PARAMS = 30_000;

/**
 * Run `write` in a transaction of its own — a SAVEPOINT inside a write — or,
 * when the driver already gave the whole write one, straight on `db`.
 *
 * The driver opens a savepoint around a write a hook started (`context.data`),
 * its hooks included: a hook may catch its failure, and the write it runs
 * inside must stay usable. A write a caller started has the transaction to
 * itself: the REST route, the socket handler and the bulk and batch loops all
 * rethrow, and it rolls back whole. A second savepoint here only cost two
 * statements per row: 2,000 of a 1,000-row bulk's. Used without the driver
 * (`db` is the pool) a real transaction is still opened, so the row and its
 * relation writes land together.
 */
function inOwnTransactionUnlessUndoneWhole<T>(db: DrizzleClient, write: (tx: DrizzleClient) => Promise<T>): Promise<T> {
    // `rollback` is what a transaction handle has and the pool does not.
    if ("rollback" in db && writeIsUndoneWhole()) return write(db);
    return inTransaction(db, write);
}

/**
 * Asks a write of many rows for the rows it replaces: of each its key and the
 * columns `fields` names, as they were when the write locked them.
 */
export interface ReplacedRows {
    fields: string[];
    onReplaced: (row: Record<string, unknown>) => void;
}

/** The fields under a unique index. */
function uniqueFields({ descriptor: { primaryKey, columns, indexes = [] } }: RuntimeTable): Set<string> {
    return new Set([
        ...primaryKey,
        ...columns.filter(column => column.unique).map(column => column.key),
        ...indexes.filter(index => index.unique).flatMap(index => index.columns.map(key => (typeof key === "string" ? key : key.column)))
    ]);
}

/** One row of a batch, and the columns it sets. */
interface RowUpdate {
    id: string;
    key: Record<string, unknown>;
    data: Record<string, unknown>;
}

/**
 * A SELECT that finds a row when an UPDATE of the rows `where` names, setting
 * `values`, gives one of them a new value under a unique index; `undefined`
 * when it names no such column.
 */
function newUniqueValue(runtime: RuntimeTable, table: PgTable, where: SQL | undefined, values: Record<string, unknown>): SQL | undefined {
    const unique = uniqueFields(runtime);
    const changes = Object.entries(values).filter(([field, value]) => value !== undefined && unique.has(field)).map(([field, value]) =>
        differs(table[field as keyof typeof table] as AnyPgColumn, is(value, SQL) ? value : asStored(runtime, table, field, value)));
    return changes.length > 0 ? sql`SELECT 1 FROM ${table} WHERE ${and(where, or(...changes))}` : undefined;
}

/** {@link newUniqueValue}, for a batch that gives each row its own values. */
function newUniqueValues(runtime: RuntimeTable, table: PgTable, updates: readonly RowUpdate[]): SQL | undefined {
    const unique = uniqueFields(runtime);
    const fields = [...new Set(updates.flatMap(({ data }) => Object.keys(data)))].filter(field => unique.has(field));
    const selects = fields.map(field => {
        const rows = updates.filter(({ data }) => field in data);
        const keys = Object.keys(rows[0].key);
        const sent = rows.map(({ key, data }) => sql`(${sql.join([...keys.map(name => asStored(runtime, table, name, key[name])), asStored(runtime, table, field, data[field])], sql`, `)})`);
        const named = keys.map((name, i) => sql`${table[name as keyof typeof table]} = "cora:sent".${sql.identifier(`k${i}`)}`);
        return sql`SELECT 1 FROM ${table}, (VALUES ${sql.join(sent, sql`, `)}) AS "cora:sent"(${sql.join([...keys.map((_, i) => sql.identifier(`k${i}`)), sql.identifier("value")], sql`, `)}) WHERE ${
            and(...named, differs(table[field as keyof typeof table] as AnyPgColumn, sql`"cora:sent"."value"`))}`;
    });
    return selects.length > 0 ? sql.join(selects, sql` UNION ALL `) : undefined;
}

/** By the text, since Postgres goes by the bytes: `A` for a citext `a` is a new value. */
function differs(column: AnyPgColumn, value: SQL): SQL {
    return sql`${column}::text COLLATE "C" IS DISTINCT FROM (${value})::text`;
}

/**
 * A value sent, as the column holds it, in its own length and scale; the table
 * as read from the catalogue leaves a numeric's out. One too long for it is
 * refused by the UPDATE, whichever lock that holds.
 */
function asStored(runtime: RuntimeTable, table: PgTable, field: string, value: unknown): SQL {
    const column = table[field as keyof typeof table] as AnyPgColumn;
    const declared = runtime.columnsByKey.get(field)?.type;
    return sql`${sql.param(value ?? null, column)}::${sql.raw(declared?.kind === "numeric" ? columnTypeLabel(declared) : castName(column.getSQLType()))}`;
}

/**
 * What a statement that locks the rows `where` names FOR NO KEY UPDATE, ahead
 * of their UPDATE, takes along when `changed` finds a row ({@link newUniqueValue}).
 * That UPDATE then needs the stronger lock, which waits for every transaction
 * that has added a row pointing here; asked for only at the UPDATE, one of
 * those that goes on to write this row waited for this in turn. For an
 * unchanged value sent back, as a form sends the whole row, the UPDATE takes
 * the weaker one and waits for none of them. All the rows or none, so they are
 * still locked in one `order`.
 */
function strongerWhen(changed: SQL | undefined, db: DrizzleClient, table: PgTable, where: SQL, order: AnyPgColumn[] = []) {
    if (!changed) return { ctes: [], where };
    const found = db.$with("cora:changed", {}).as(sql`${changed} LIMIT 1`);
    const strong = db.$with("cora:strong").as(db.select({ one: sql`1`.as("one") }).from(table)
        .where(and(where, sql`EXISTS (SELECT 1 FROM ${found})`)).orderBy(...order).for("update"));
    return { ctes: [found, strong], where: and(where, sql`(SELECT count(*) FROM ${strong}) >= 0`) ?? where };
}

/** What a filtered write matches rows on. */
export interface RowFilter {
    filter?: FilterValues<string>;
    logical?: LogicalCondition;
}

/** See {@link PersistService.delete}. */
export interface DeleteRowOptions {
    commitsTransaction?: boolean;
    matching?: RowFilter;
    hard?: boolean;
    onDeleted?: (key: Record<string, unknown>) => void;
    /** Called with the row the statement removed, whole, from its own `RETURNING`. */
    onReplaced?: (row: Record<string, unknown>) => void;
}

/** A row a filtered write read is not there under its filter any more. */
export class RowLeftFilterError extends Error {}

/**
 * A filtered write whose filter compiled to no condition: it would address
 * every row, and is refused rather than run.
 */
export function filterRequired(collectionPath: string): ApiError {
    return ApiError.badRequest(
        `A filtered write to "${collectionPath}" needs at least one condition: without one it would address every row.`,
        "FILTER_REQUIRED"
    );
}

/** Names a cast reads otherwise than a column does: the serial pseudo-types are their integers, and a bare `char` is `char(1)`. */
const CAST_NAMES: Record<string, string> = { smallserial: "smallint", serial: "integer", bigserial: "bigint", char: "bpchar" };

/**
 * A column's SQL type as a cast can name it, without its length: a cast to
 * `varchar(5)` cuts a longer text, where storing it is refused. The column
 * holds the value to its own length when it is assigned.
 */
function castableType(sqlType: string): string {
    return castName(sqlType.replace(/\s*\([^()]*\)/g, ""));
}

function castName(sqlType: string): string {
    return sqlType.replace(/^\w+/, name => CAST_NAMES[name.toLowerCase()] ?? name);
}

/**
 * The columns a new row has to have and was sent without, by the names the API
 * uses. One closed to the API (`.private()`, `.readOnly()`) is not named.
 */
function emptyRequiredColumns(runtime: RuntimeTable | undefined, values: Record<string, unknown> | undefined): string[] {
    if (!runtime || !values) return [];
    return runtime.descriptor.columns
        .filter(column => !column.nullable && !column.primaryKey && !column.private && !column.readOnly
            && column.default === undefined && column.stamp === undefined && column.generated === undefined
            && (values[column.key] === undefined || values[column.key] === null))
        .map(column => column.key);
}

/**
 * Service for handling all row write operations.
 * Handles saving, deleting, and updating rows.
 */
export class PersistService {
    /** Reads: whether a row is under a parent, the key a link joins on. */
    private relationService: RelationService;
    /** Writes: junction membership, foreign-key stamping, links. */
    private relationWrites: RelationWriteService;
    private fetchService: FetchService;

    constructor(
        private db: DrizzleClient,
        private registry: PostgresTableRegistry,
        /**
         * How this service's reads reach the identity their `beforeQuery` hooks
         * run as. Passed by the driver that constructed it; absent only in a
         * test, where a collection declaring the hook is refused rather than
         * read unnarrowed. See `read-scope.ts`.
         */
        private callContext?: ReadCallContextProvider
    ) {
        this.relationService = new RelationService(db, registry, callContext);
        this.relationWrites = new RelationWriteService(db, registry, callContext);
        this.fetchService = new FetchService(db, registry, callContext);
    }


    /**
     * Set the columns of one many-to-many link, without touching the membership.
     *
     * `collectionPath` is the nested address — `posts/1/tags` — and `targetId`
     * the row on the far side, so this is `PATCH posts/1/tags/5` with a
     * `_pivot` body. Separate from {@link save} because the two mean different
     * things at the same URL: a body of the target's own columns edits the tag,
     * a body of `_pivot` edits the *link* to it, and conflating them would let
     * a caller who meant one silently perform the other.
     */
    async updateRelationPivot(
        collectionPath: string,
        targetId: string | number,
        pivot: Record<string, unknown>
    ): Promise<void> {
        const hop = await this.assertLinkEditable(collectionPath, targetId);
        // In a transaction of its own — a savepoint inside a write — like every
        // write here; see `delete`.
        await inTransaction(this.db, tx => this.relationWrites.updateRelationPivot(tx, hop, targetId, pivot));
    }

    /** Refuse an edit of a link's own columns where there is no link, or none this caller may be told of. */
    async assertLinkEditable(collectionPath: string, targetId: string | number): Promise<NestedPathHop> {
        const hop = isNestedPath(collectionPath) ? resolveNestedPath(collectionPath, this.registry) : undefined;
        if (!hop) {
            throw ApiError.badRequest(
                `"${collectionPath}" is not a relation on a row, so there is no link to update. ` +
                `A \`${JUNCTION_PIVOT_KEY}\` write addresses \`<collection>/<id>/<relation>/<targetId>\`.`,
                "VALIDATION_UNKNOWN_FIELDS",
                { path: collectionPath }
            );
        }
        assertWritableThrough(hop, collectionPath);

        // Before anything is looked up: "linked" and "not linked" are the
        // relation's value, which a caller may be able to write and not read.
        assertRelationReadable(hop.parent, hop.relationKey, hop.relation, "a nested path", this.registry.relatedTables());

        // Membership first, for the same reason `delete` establishes it: the
        // update below matches on both keys, so "no such link" and "a policy
        // refused the write" would otherwise be the same zero rows.
        if (!await this.relationService.isRelated(hop, targetId)) {
            throw ApiError.notFound(`No row "${targetId}" in "${collectionPath}" to update the link of.`);
        }
        return hop;
    }

    /**
     * Whether a row is in the set a many-to-many path names already, the trash
     * included. `false` through a relation this caller may write and not read:
     * what the write then does must not tell them.
     */
    async isLinked(hop: NestedPathHop, targetId: string | number): Promise<boolean> {
        const addressable = (runtime: RuntimeTable, id: string | number) =>
            idCanAddressTable(id, pgTableOf(runtime, this.registry), requirePrimaryKeys(runtime, this.registry));
        return canReadRelation(hop.parent.descriptor, hop.relation, this.registry.relatedTables())
            && addressable(hop.parent, hop.parentId) && addressable(hop.target, targetId)
            && this.relationService.isRelated(hop, targetId, true);
    }

    /** Refuse a link under a parent this caller cannot see, as one to a parent that is not there is refused. */
    async assertLinkable(hop: NestedPathHop): Promise<void> {
        if (hop.relation.kind === "manyToMany" && !await this.parentIsVisible(hop)) {
            throw this.missingParentError(hop, hop.relation.through.sourceKey);
        }
    }

    /**
     * Put a row that exists in the set a many-to-many path names: one junction
     * row, idempotently. Unlike an owning foreign key, this takes the row from
     * nobody: its other parents keep it. That is why linking is safe where
     * reparenting is not.
     */
    async linkRow(hop: NestedPathHop, targetId: string | number): Promise<void> {
        try {
            await inOwnTransactionUnlessUndoneWhole(this.db, tx => this.writeLink(tx, hop, targetId));
        } catch (error) {
            throw this.toUserFriendlyError(error, hop.target.slug, hop.target);
        }
    }

    private async writeLink(tx: DrizzleClient, hop: NestedPathHop, targetId: string | number): Promise<void> {
        if (hop.relation.kind !== "manyToMany") return;
        const parentPks = getPrimaryKeys(hop.parent, this.registry);
        await this.relationWrites.handleJunctionTableCreation(tx, targetId, {
            parent: hop.parent,
            parentId: parseIdValues(hop.parentId, parentPks)[parentPks[0].fieldName],
            relation: hop.relation,
            relationKey: hop.relationKey
        });
    }


    /**
     * Explain a row write that matched nothing — see {@link explainZeroRowWrite}
     * for why a zero-row write cannot be reported as success.
     */
    private explainZeroRowWrite(
        handle: DrizzleClient,
        table: PgTable,
        conditions: SQL[],
        collectionPath: string,
        id: string | number,
        operation: "update" | "delete"
    ): Promise<ApiError> {
        return explainZeroRowWrite(
            handle,
            table,
            conditions,
            `Not allowed to ${operation} "${id}" in "${collectionPath}": a row-level security policy rejected the write.`,
            `No row "${id}" in "${collectionPath}" to ${operation}.`
        );
    }

    /**
     * Lock one row against every other write to it until this transaction
     * ends: `FOR NO KEY UPDATE`, the lock an UPDATE of it takes anyway.
     *
     * For a conditional write (`If-Match`): taken before the row is read and
     * compared, so a write that lands meanwhile is either already committed and
     * read, or waits for this one. Without it two writes carrying the same tag
     * both read the old row, both passed, and the second overwrote the first.
     *
     * Under row-level security the lock reads through the caller's UPDATE
     * policies as well as their SELECT ones, so a row they may read but not
     * update is simply not locked — and their write is refused by the database
     * all the same. A nested address locks the row it ends in.
     */
    async lockRow(collectionPath: string, id: string | number): Promise<void> {
        const hop = isNestedPath(collectionPath) ? resolveNestedPath(collectionPath, this.registry) : undefined;
        const runtime = hop ? hop.target : requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const idInfoArray = requirePrimaryKeys(runtime, this.registry);
        // An id the key cannot hold names no row, and the read after this
        // answers that as a 404 — sent to Postgres it is a 22P02 that aborts
        // the write's transaction instead.
        if (!idCanAddressTable(id, table, idInfoArray)) return;
        const condition = rowIdentityCondition(table, idInfoArray, id, collectionPath);
        await this.db.select({ locked: sql`1` }).from(table).where(condition).for("no key update");
    }

    /**
     * {@link lockRow} for the rows `ids` address in one table, in key order,
     * so two callers locking the same rows wait for each other instead of
     * deadlocking. Answers the ids it locked, which are the rows the caller's
     * policies let them update: Postgres locks no other. `undefined` when it
     * refuses the lock to a role with no UPDATE privilege, which may be
     * allowed to delete all the same. An id the key cannot hold names no row,
     * and is left for the write to refuse. `replaced` is told each row locked.
     * `updates`: what the update after this sets ({@link strongerWhen}).
     */
    async lockRows(collectionPath: string, ids: readonly string[], replaced?: ReplacedRows, updates: readonly RowUpdate[] = []): Promise<Set<string> | undefined> {
        const hop = isNestedPath(collectionPath) ? resolveNestedPath(collectionPath, this.registry) : undefined;
        const runtime = hop ? hop.target : requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const idInfoArray = requirePrimaryKeys(runtime, this.registry);
        const keyColumns = idInfoArray.map(info => table[info.fieldName as keyof typeof table] as AnyPgColumn);
        const keys: Record<string, AnyPgColumn> = Object.fromEntries(idInfoArray.map((info, i) => [info.fieldName, keyColumns[i]]));
        const asked = replaced && this.fetchService.writtenRowShape(runtime.slug, replaced.fields);
        const ordered = ids.filter(id => idCanAddressTable(id, table, idInfoArray)).sort();
        const locked = new Set<string>();
        try {
            // A savepoint inside a transaction, so a refused lock does not abort it.
            await this.db.transaction(async tx => {
                for (let start = 0; start < ordered.length; start += BATCH_MAX_ROWS) {
                    const chunk = ordered.slice(start, start + BATCH_MAX_ROWS);
                    const named = new Set(chunk);
                    const { ctes, where } = strongerWhen(
                        newUniqueValues(runtime, table, updates.filter(({ id }) => named.has(id))), tx, table,
                        rowsIdentityCondition(table, idInfoArray, chunk, collectionPath), keyColumns);
                    const rows = await tx.with(...ctes).select({ ...asked?.columns, ...keys }).from(table).where(where).orderBy(...keyColumns)
                        .for("no key update");
                    for (const row of rows) {
                        locked.add(deriveRowAddress(row, runtime, this.registry, idInfoArray));
                        if (asked) replaced?.onReplaced(asked.render(row));
                    }
                }
            });
        } catch (error) {
            if (extractPgError(error)?.code !== "42501") throw error;
            return undefined;
        }
        return locked;
    }

    /**
     * Which of the rows `ids` address the caller's policies let them delete,
     * asked before anything runs for a row a `DELETE … WHERE` would leave out.
     */
    async deletableRows(collectionPath: string, ids: readonly string[]): Promise<Set<string>> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const allowed = await deletePolicyCondition(this.db, table);
        if (!allowed) return new Set(ids);
        const idInfoArray = requirePrimaryKeys(runtime, this.registry);
        const keys: Record<string, AnyPgColumn> = Object.fromEntries(
            idInfoArray.map(info => [info.fieldName, table[info.fieldName as keyof typeof table] as AnyPgColumn])
        );
        const deletable = new Set<string>();
        for (let start = 0; start < ids.length; start += BATCH_MAX_ROWS) {
            const named = rowsIdentityCondition(table, idInfoArray, ids.slice(start, start + BATCH_MAX_ROWS), collectionPath);
            const rows = await this.db.select(keys).from(table).where(and(named, allowed));
            for (const row of rows) deletable.add(deriveRowAddress(row, runtime, this.registry, idInfoArray));
        }
        return deletable;
    }

    /**
     * Delete a row by ID. `options.commitsTransaction`: see
     * {@link PersistSaveOptions.commitsTransaction}. `options.matching`: a
     * filter the statement restates, so a row another write moved out of it is
     * kept — {@link RowLeftFilterError}. `options.hard`: a purge, which
     * empties the trash and so reaches a row under a parent that is in it.
     * `options.onDeleted`: told the key of the row that went, as it was stored.
     */
    async delete(
        collectionPath: string,
        id: string | number,
        _databaseId?: string,
        options?: DeleteRowOptions
    ): Promise<void> {
        // A nested address deletes *through* a relation, and what that removes
        // depends on who owns the target row.
        const hop = isNestedPath(collectionPath) ? resolveNestedPath(collectionPath, this.registry) : undefined;
        if (hop) {
            assertWritableThrough(hop, collectionPath);

            if (!await this.relationService.isRelated(hop, id, options?.hard)) {
                throw ApiError.notFound(`No row "${id}" in "${collectionPath}" to delete.`);
            }

            if (isJunctionBackedRelation(hop.relation)) {
                // Shared target: drop the link, not the row.
                if (hop.relation.kind !== "manyToMany") {
                    throw ApiError.badRequest(
                        `"${collectionPath}" reaches '${hop.target.slug}' through a \`via\` relation, ` +
                        `so there is no single link to remove. Delete the row at "${hop.target.slug}" ` +
                        "directly if that is what you meant.",
                        "RELATION_NOT_UNLINKABLE"
                    );
                }
                await inOwnTransactionUnlessUndoneWhole(this.db, tx => this.relationWrites.unlinkRelatedEntity(tx, hop, id));
                return;
            }
            // Owned child (inverse FK): deleting the row is the right meaning,
            // and membership above has established it is this parent's child.
        }

        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        // `requirePrimaryKeys`: with no key there is no condition, and a DELETE
        // without one empties the table.
        const primaryKeys = requirePrimaryKeys(runtime, this.registry);
        // A key the columns cannot hold names no row, as a read answers it.
        if (!idCanAddressTable(id, table, primaryKeys)) throw ApiError.notFound(`No row "${id}" in "${collectionPath}" to delete.`);
        const named = rowIdentityCondition(table, primaryKeys, id, collectionPath);
        const matching = options?.matching
            ? await this.fetchService.buildWriteConditions(options.matching.filter, options.matching.logical, table, collectionPath)
            : [];
        const condition = and(named, ...matching) ?? named;

        // In a transaction of its own, as `save` is: inside a write's
        // transaction that is a SAVEPOINT, so a delete the database refuses (a
        // foreign key, a trigger) is undone on its own and leaves the write
        // usable. Without one, a hook that caught a failed
        // `context.data.<c>.delete()` — which the platform says is safe to
        // catch — had aborted the whole transaction, and the write answered
        // TRANSACTION_ABORTED (or a 25P02 from the history entry after it).
        const keys = Object.fromEntries(primaryKeys.map(({ fieldName }) => [fieldName, table[fieldName as keyof typeof table] as AnyPgColumn]));
        const whole = options?.onReplaced && this.fetchService.writtenRowShape(runtime.slug);
        let deleted: Record<string, unknown>[];
        try {
            deleted = await inOwnTransactionUnlessUndoneWhole(this.db, tx => {
                const statement = tx.delete(table).where(condition).returning(whole ? { ...whole.columns, ...keys } : keys);
                if (options?.commitsTransaction) commitWithNextStatement();
                return statement;
            });
        } catch (error: unknown) {
            throw this.toUserFriendlyError(error, runtime.slug, runtime, "delete");
        }

        if (deleted.length === 0) {
            const refusal = await this.explainZeroRowWrite(this.db, table, [condition], collectionPath, id, "delete");
            // Not there under the filter: moved out of it, or gone.
            throw options?.matching && refusal.statusCode === 404 ? new RowLeftFilterError() : refusal;
        }
        options?.onDeleted?.(deleted[0]);
        if (whole) options?.onReplaced?.(whole.render(deleted[0]));
    }

    /**
     * Delete all rows from a collection
     */
    async deleteAll(collectionPath: string, _databaseId?: string): Promise<void> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        await this.db.delete(table);
    }

    /**
     * The field on the *target* row that records the parent, for a create under
     * a nested one-to-many path.
     *
     * A **field**, not the column: the value is stamped into the caller's
     * payload, which is keyed by wire names — `authorId`, never the `author_id`
     * the relation names its link by. Stamping the column instead put a key on
     * the payload that no property answers to, and `strictWrites` rejected the
     * request the framework had just written to.
     *
     * Returns `undefined` when the link is not a column at all (a multi-hop
     * `via`), so the caller writes the row without stamping anything.
     *
     * `relation.localKey` is deliberately not consulted: it names a column on
     * the *source* table. Falling back to it here — which is what this used to
     * do, and first — stamped the parent's own foreign key onto the child row.
     */
    private resolveParentForeignKeyColumn(hop: NestedPathHop): string | undefined {
        const { relation } = hop;

        switch (relation.kind) {
            case "hasOne":
            case "hasMany":
                return columnKeyOf(hop.target, relation.foreignKey);

            case "via":
                // The link lives in an intermediate table, not in a column on
                // the target — nothing to stamp.
                // A step with alternatives names no one column either; a list
                // of one names its one.
                return relation.steps.length === 1 && joinConditions(relation.steps[0]).length === 1
                    ? columnKeyOf(
                        hop.target,
                        DrizzleConditionBuilder.getColumnNamesFromColumns(joinConditions(relation.steps[0])[0].to)[0]
                    )
                    : undefined;

            default:
                // `belongsTo` names a column on the *parent*, and `manyToMany`
                // is written as a junction row. Neither is a column here, and
                // `assertWritableThrough` has already rejected the first.
                return undefined;
        }
    }

    /**
     * Whether a create or a link may go under the row a nested path names: a
     * statement of its own, sent only where a parent can be hidden. See
     * `parent-visibility.ts`.
     */
    private async parentIsVisible(hop: NestedPathHop): Promise<boolean> {
        // An id the key cannot hold names no parent.
        if (!idCanAddressTable(hop.parentId, pgTableOf(hop.parent, this.registry), requirePrimaryKeys(hop.parent, this.registry))) return false;
        const visible = await visibleParents(this.registry, this.callContext, hop);
        if (!visible) return true;
        const [row] = await this.db.select({ one: sql`1` }).from(pgTableOf(hop.parent, this.registry)).where(visible).limit(1);
        return row !== undefined;
    }

    /**
     * What the database answers a link to a parent that is not there, for one
     * this caller cannot see: the two must read the same, or the answer says
     * which rows exist.
     */
    private missingParentError(hop: NestedPathHop, column: string): Error {
        const parent = hop.parent.descriptor.table;
        return this.toUserFriendlyError(
            Object.assign(new Error(`insert violates foreign key constraint on "${parent}"`), {
                code: "23503",
                column,
                detail: `Key (${column})=(${hop.parentId}) is not present in table "${parent}".`
            }),
            hop.target.slug,
            hop.target
        );
    }

    /**
     * Save an row (create or update)
     *
     * With `options.upsert`, the row is written with INSERT ... ON CONFLICT DO
     * UPDATE rather than a plain UPDATE. That is one statement, so it cannot
     * lose a race the way a read-then-write can, and it does not care whether
     * the row already exists — which is what a re-runnable import needs. The
     * conflict is matched on the primary key unless `options.onConflict` names
     * other columns; see {@link SaveProps.onConflict} for why that matters.
     * When the INSERT meets a stored row, the conflict-update sets what the
     * caller wrote and nothing the create alone decides — see
     * {@link PersistSaveOptions.insertOnlyKeys} — and only on a row the caller's
     * `beforeQuery` scope reaches.
     *
     * `values` may carry field operations (`{ views: { $inc: 1 } }`). They are
     * split out here rather than at the REST boundary because every request
     * boundary — HTTP, the WebSocket, in-process `context.data` — reaches this
     * one method, and a rule applied at one door is a rule the other doors do
     * not have. What they compile to is `field-op-sql.ts`.
     */
    async save<M extends Record<string, unknown>>(
        collectionPath: string,
        values: Partial<M>,
        id?: string | number,
        databaseId?: string,
        options?: PersistSaveOptions
    ): Promise<Record<string, unknown>> {
        const saved = await this.saveUnlessKept<M>(collectionPath, values, id, databaseId, options);
        // Only a conflict rule keeps a stored row, and none was passed.
        if (!saved) throw new Error(`Saving a row in "${collectionPath}" answered no row.`);
        return saved;
    }

    /**
     * {@link save}, for an upsert with a {@link ConflictRule}: `undefined`
     * when the rule left the stored row on the conflict target as it was.
     */
    async saveUnlessKept<M extends Record<string, unknown>>(
        collectionPath: string,
        values: Partial<M>,
        id?: string | number,
        databaseId?: string,
        options?: PersistSaveOptions & ConflictRule
    ): Promise<Record<string, unknown> | undefined> {
        // If saving under a nested relation path, resolve the relation it ends in.
        let effectiveCollectionPath = collectionPath;
        const effectiveValues: Partial<M> = { ...values };
        /** Set through a many-to-many path: the parent whose set the row written joins. */
        let joins: NestedPathHop | undefined;

        const hop = isNestedPath(collectionPath) ? resolveNestedPath(collectionPath, this.registry) : undefined;

        if (hop) {
            assertWritableThrough(hop, collectionPath);
            effectiveCollectionPath = hop.target.slug;

            const parentIdForWrite = () => {
                const parentPks = getPrimaryKeys(hop.parent, this.registry);
                return parseIdValues(hop.parentId, parentPks)[parentPks[0].fieldName];
            };

            if (hop.relation.kind === "manyToMany") {
                await this.assertLinkable(hop);
                // A junction path addresses set membership, so a write through it
                // asserts "this row is in this parent's set" — on create *and* on
                // update. The junction row is written after the main write below,
                // which is what makes `PUT parent/id/child/childId` able to
                // attach a row that already exists.
                joins = hop;
            } else if (isPresentKey(id)) {
                // Updating an existing row *through* an owning parent. The parent
                // segment is an assertion about where the row already lives, not
                // an instruction to move it there: injecting the FK here silently
                // reparented whatever id was named, so `PUT authors/1/posts/43`
                // stole post 43 from its real author. Check membership instead,
                // and leave the FK to an explicit value in the body.
                if (!await this.relationService.isRelated(hop, id)) {
                    throw ApiError.notFound(`No row "${id}" in "${collectionPath}" to update.`);
                }
            } else {
                // One-to-many create: stamp the parent's key onto the child's FK.
                const targetColumnName = this.resolveParentForeignKeyColumn(hop);

                if (targetColumnName) {
                    // Hidden, the parent answers as one that is not there: no
                    // value to point at for a link on a natural key, else the
                    // foreign key's own refusal.
                    const visible = await this.parentIsVisible(hop);
                    if (!visible && pointsBack(hop.relation) && !joinsOnNaturalKey(this.registry, hop.parent, hop.relation)) {
                        throw this.missingParentError(hop, hop.relation.foreignKey);
                    }
                    // Not necessarily the id in the path: a link with a
                    // `sourceKey` is pointed at a column on the parent row, and
                    // stamping the id would create a child that belongs to
                    // nobody — a row the read path would never return again.
                    const parentKeyValue = !visible ? undefined : pointsBack(hop.relation)
                        ? await this.relationService.parentKeyValue(hop.parent, hop.relation, hop.parentId)
                        : parentIdForWrite();

                    if (parentKeyValue === undefined) {
                        throw ApiError.badRequest(
                            `Cannot create under "${collectionPath}": the parent row has no value in ` +
                            `\`sourceKey\`, so the new row has nothing to point at.`
                        );
                    }

                    const existingValue = (effectiveValues as Record<string, unknown>)[targetColumnName];
                    if (existingValue !== undefined && existingValue !== null && existingValue !== parentKeyValue) {
                        logger.warn(`Overriding provided value '${existingValue}' for FK '${targetColumnName}' with path parent key '${parentKeyValue}'.`);
                    }
                    (effectiveValues as Record<string, unknown>)[targetColumnName] = parentKeyValue;
                }
            }
        }

        const runtime = requireTableAt(effectiveCollectionPath, this.registry);
        // Before anything is written or even planned: see the function.
        assertNoReadOnlyRelationValues(effectiveValues as Record<string, unknown>, runtime, this.registry);
        const table = tableToWrite(pgTableOf(runtime, this.registry), [effectiveValues]);
        const idInfoArray = getPrimaryKeys(runtime, this.registry);
        const primaryKeyFields = idInfoArray.map(info => info.fieldName);

        // Build an object mapping required for dynamic returning
        const returningKeys: Record<string, AnyPgColumn> = {};
        idInfoArray.forEach(info => {
            const field = table[info.fieldName as keyof typeof table] as AnyPgColumn;
            if (!field) throw new Error(`Primary key field '${info.fieldName}' not found in table '${effectiveCollectionPath}'`);
            returningKeys[info.fieldName] = field;
        });

        // Operations on the stored value, held back from every step below:
        // `serializeDataToServer` would read `{ $inc: 1 }` on a number column
        // as a value to coerce, and `sanitizeAndConvertDates` would hand the
        // marker object to the column as data.
        const { values: plainValues, fieldOps } = splitFieldOps(
            effectiveValues as Record<string, unknown>,
            runtime.descriptor
        );
        const fieldOpKeys = Object.keys(fieldOps);
        // A key the columns cannot hold names no row, as a read answers it.
        if (isPresentKey(id) && !options?.upsert && !idCanAddressTable(id, table, idInfoArray)) {
            throw ApiError.notFound(`No row "${id}" in "${effectiveCollectionPath}" to update.`);
        }
        if (fieldOpKeys.length > 0) {
            // An operation describes a change to a value that is already
            // stored, so there is nothing for it to act on here. Saying so is
            // the whole point: `views + 1` over a row being inserted is just
            // `1`, and accepting it would make `$inc` mean two different things
            // depending on a race the caller cannot observe.
            if (!isPresentKey(id)) {
                throw ApiError.badRequest(
                    `Field operations (${fieldOpKeys.map(k => `'${k}'`).join(", ")}) need an existing row to act on, ` +
                    `and this write to "${effectiveCollectionPath}" is an insert. Send the value itself instead.`,
                    "INVALID_FIELD_OPERATION"
                );
            }
            if (options?.upsert) {
                throw ApiError.badRequest(
                    `Field operations (${fieldOpKeys.map(k => `'${k}'`).join(", ")}) cannot be combined with an upsert: ` +
                    "an upsert may insert, and there would be no stored value to operate on. " +
                    "Use an update, or send the value itself.",
                    "INVALID_FIELD_OPERATION"
                );
            }
        }

        // Separate relations that require special handling
        const relationValues: Record<string, unknown> = {};
        const otherValues: Partial<M> = { ...(plainValues as Partial<M>) };
        for (const [key, relation] of runtime.relations) {
            if (relation.cardinality === "many") {
                if (Object.prototype.hasOwnProperty.call(otherValues, key)) {
                    relationValues[key] = otherValues[key as keyof M];
                    delete otherValues[key as keyof M];
                }
            }
        }

        let savedId: string | number;
        /** The row a plain INSERT handed back, already rendered as the read-back would render it. */
        let returnedRow: Record<string, unknown> | undefined;
        /** Set when the caller may not read the row written: what was stored, for the server. */
        let unreadableRow: Record<string, unknown> | undefined;
        /** What the INSERT was sent, for what to say when it is refused. */
        let insertedValues: Record<string, unknown> | undefined;
        const creating = !isPresentKey(id) || options?.upsert === true;
        const returnsRow = options?.returning !== false || options.upsert === true;
        try {
            // Transform relations to IDs, then sanitize
            const serializedResult = serializeDataToServer(otherValues as M, runtime);

            // Extract relation updates from the typed result
            const inverseRelationUpdates = serializedResult.inverseRelationUpdates;
            const joinPathRelationUpdates = serializedResult.joinPathRelationUpdates;
            // Whether the INSERT is the last thing this save writes. Anything
            // written after it — a relation, a junction row — may change the
            // row (a self-reference, a trigger), so then it is read back.
            const rowIsWrittenLast = inverseRelationUpdates.length === 0 && joinPathRelationUpdates.length === 0
                && Object.keys(relationValues).length === 0 && !joins;

            const entityData = sanitizeAndConvertDates(serializedResult.scalarData);

            // Everything below builds SQL from the table's own column list, so
            // a key that is not a column is silently left out rather than
            // refused. Say so here, while the key is still in hand.
            assertWritableColumns(
                entityData as Record<string, unknown>, table, effectiveCollectionPath, runtime.descriptor,
                isPresentKey(id) && !options?.upsert ? id : undefined
            );
            // The same check for the operated columns. They never reach
            // `entityData` — they are SQL, not values — so without this a
            // `$inc` on a property with no column would be dropped from the
            // statement and answered 200, which is the silent-write defect
            // `assertWritableColumns` exists to prevent.
            if (fieldOpKeys.length > 0) {
                assertWritableColumns(
                    Object.fromEntries(fieldOpKeys.map(key => [key, null])),
                    table,
                    effectiveCollectionPath,
                    runtime.descriptor
                );
            }

            // The last statement this save sends, when nothing is written
            // after the row: it carries the transaction's COMMIT.
            const lastStatement = () => {
                if (options?.commitsTransaction && rowIsWrittenLast) commitWithNextStatement();
            };
            const conditional = Boolean(options?.ignoreDuplicates || options?.conflictWhere);
            const kept = await inOwnTransactionUnlessUndoneWhole(this.db, async (tx): Promise<string | number | undefined> => {
                let currentId: string | number;

                if (isPresentKey(id) && !options?.upsert) {
                    // Update existing row
                    currentId = id; // `id` is already the formatted composite or singular string

                    // Apply joinPath one-to-one relation updates BEFORE the main UPDATE.
                    // This ensures parentSourceCol reads the pre-update FK value, preventing
                    // stale joinPath values from corrupting related rows when an
                    // intermediate FK (e.g., author_id) changes in the same save.
                    // Example: changing author A→B with stale profile P1 (A's):
                    //   reads old author_id=A → clears P1.author_id → re-sets P1.author_id=A (no-op).
                    if (joinPathRelationUpdates.length > 0) {
                        await this.relationWrites.updateJoinPathOneToOneRelations(tx, runtime, currentId, joinPathRelationUpdates);
                    }

                    // Only issue an UPDATE if there are scalar columns to set.
                    // When the payload contains only relation data, entityData is
                    // empty after relation stripping and Drizzle throws "No values to set".
                    const scalarKeys = Object.keys(entityData as Record<string, unknown>);
                    // Compiled here, inside the transaction that will run them:
                    // an operation is an expression over the row's current
                    // value, so it is only correct while the row is locked by
                    // the very statement that reads it.
                    const compiledOps = fieldOpKeys.length > 0
                        ? compileFieldOps(table, fieldOps, { collectionPath: effectiveCollectionPath })
                        : undefined;
                    // What each operation produces, held to the property's
                    // declared bounds by the same statement — see
                    // `compileFieldOpBounds` for why it cannot be a read first.
                    const bounds = fieldOpKeys.length > 0
                        ? compileFieldOpBounds(table, fieldOps, runtime, { collectionPath: effectiveCollectionPath })
                        : [];
                    const named = rowIdentityCondition(table, idInfoArray, id, effectiveCollectionPath);
                    const condition = (options?.live ? andSoftDelete(named, runtime, table) : named) ?? named;
                    const whole = options?.onReplaced && this.fetchService.writtenRowShape(runtime.slug);
                    if (scalarKeys.length > 0 || compiledOps) {
                        if (whole) {
                            const { ctes, where } = strongerWhen(
                                newUniqueValue(runtime, table, condition, { ...(entityData as Record<string, unknown>), ...compiledOps }), tx, table, condition);
                            const [replaced] = await tx.with(...ctes).select(whole.columns).from(table).where(where).for("no key update");
                            if (replaced) options?.onReplaced?.(whole.render(replaced));
                        }
                        const updateQuery = tx.update(table).set({
                            ...(entityData as Record<string, unknown>),
                            ...(compiledOps ?? {})
                        });
                        // The whole row, when it can stand in for the read back
                        // below, as for an INSERT: the UPDATE's own RETURNING.
                        const returning = rowIsWrittenLast ? this.fetchService.insertReturning(runtime.slug) : undefined;
                        const statement = updateQuery
                            .where(and(condition, ...bounds.map(bound => bound.holds)))
                            .returning(returning?.columns ?? returningKeys);
                        lastStatement();
                        const updated = await statement;
                        if (returning && updated[0]) returnedRow = returning.render(updated[0]);

                        // Throwing rolls the transaction back, so relation writes
                        // already applied above do not survive a rejected update.
                        if (updated.length === 0) {
                            const broken = await brokenFieldOpBounds(tx, table, [condition], bounds);
                            if (broken.length > 0) throw fieldOpBoundsError(runtime.slug, broken);
                            throw await this.explainZeroRowWrite(
                                tx, table, [condition], effectiveCollectionPath, currentId, "update"
                            );
                        }
                    } else if (options?.unreadRow) {
                        // Nothing to set, so no UPDATE says whether the row is
                        // there; read it, as the caller would have.
                        const [present] = await tx.select(whole?.columns ?? returningKeys).from(table).where(condition).limit(1);
                        if (!present) throw ApiError.notFound(`No row "${id}" in "${effectiveCollectionPath}" to update.`);
                        if (whole) options?.onReplaced?.(whole.render(present));
                    }
                } else {
                    const dataForInsert = { ...(entityData as Record<string, unknown>) };
                    insertedValues = dataForInsert;

                    // An explicit id given alongside upsert is the conflict target,
                    // so fold it into the row before the empty-key strip below.
                    if (isPresentKey(id) && options?.upsert) {
                        Object.assign(dataForInsert, parseIdValues(id, idInfoArray));
                        assertAccountId(dataForInsert, runtime.descriptor);
                    }

                    // Strip empty primary keys so the database defaults (e.g. uuid_gen(), auto-increment) can trigger
                    for (const info of idInfoArray) {
                        if (dataForInsert[info.fieldName] === "" || dataForInsert[info.fieldName] === null || dataForInsert[info.fieldName] === undefined) {
                            delete dataForInsert[info.fieldName];
                        }
                    }

                    const insertQuery = tx.insert(table).values(dataForInsert);

                    // ON CONFLICT needs a real conflict target. The primary key
                    // is the one guaranteed to exist and is the default; a
                    // caller may name another column set, which the REST layer
                    // has already checked carries a uniqueness guarantee (see
                    // `resolveConflictTarget`). Either way every target column
                    // must be present in the row, or there is nothing to match
                    // on — the row is a plain insert and a duplicate should
                    // still raise.
                    const targetFields = options?.onConflict && options.onConflict.length > 0
                        ? [...options.onConflict]
                        : idInfoArray.map((info) => info.fieldName);
                    const hasFullKey = targetFields.length > 0
                        && targetFields.every((field) => dataForInsert[field] !== undefined);

                    let result;
                    if (options?.upsert && hasFullKey) {
                        const target = targetFields.map((field) => {
                            const column = table[field as keyof typeof table] as AnyPgColumn | undefined;
                            if (!column) {
                                throw ApiError.badRequest(
                                    `'${field}' is not a column of "${effectiveCollectionPath}", so it cannot be an upsert target.`,
                                    "INVALID_CONFLICT_TARGET"
                                );
                            }
                            return column;
                        });
                        const set = { ...dataForInsert };
                        // Never reassign the target columns to themselves in the
                        // UPDATE branch; Postgres rejects that against the
                        // conflict target. The primary key is excluded as well
                        // when the target is a natural key: a conflict means the
                        // stored row already has a key, and overwriting it with
                        // one the caller invented would move the row.
                        for (const info of idInfoArray) delete set[info.fieldName];
                        for (const field of targetFields) delete set[field];

                        // A conflict means the row was already there, so its
                        // create-time stamps (`.onCreateNow()`, `.onCreateUser()`)
                        // are facts about the past and not this write's to
                        // redecide. Bulk rows are saved with `status: "new"` on
                        // purpose (an import's rows carry a natural key for
                        // rows that may not exist), which computes the stamps
                        // for every row — and the conflict-update then wrote
                        // them over the originals. A nightly re-import reset
                        // `createdAt` on everything it touched, and handed
                        // `createdBy` to whoever ran it. The INSERT branch keeps
                        // the values: they are right there.
                        for (const key of createStampKeys(runtime.descriptor)) {
                            delete set[key];
                        }
                        // The same for everything else the create alone filled
                        // in. A `.default()` describes a row the caller did
                        // not finish describing, not one that exists: written
                        // here it reset every omitted field of every stored row
                        // an import touched — `status` back to "draft".
                        for (const key of options.insertOnlyKeys ?? []) delete set[key];

                        // Only a row the caller's `beforeQuery` scope reaches is
                        // theirs to update. Their UPDATE is refused before it
                        // runs when the row is out of scope; here the stored row
                        // is only known once the INSERT meets it, so the scope
                        // rides along as the conflict-update's own WHERE.
                        const scope = await this.writeScope(runtime, effectiveCollectionPath, table);
                        // And never a row in the trash. The driver refuses an
                        // upsert onto a trashed key before it gets here (see
                        // `findUpsertTarget`); this is the same rule held by
                        // the statement, for the row that read could not see
                        // or that was trashed since.
                        const softDelete = resolveSoftDelete(runtime);
                        const trashColumn = softDelete ? softDeleteColumn(runtime, table) : undefined;
                        const writable = trashColumn
                            ? (scope ? and(scope, isNull(trashColumn)) : isNull(trashColumn))
                            : scope;
                        const updating = Object.keys(set).length > 0 && !options.ignoreDuplicates;
                        // The caller's condition on the stored row, beside the
                        // scope: `ON CONFLICT DO UPDATE … WHERE`.
                        const condition = options.conflictWhere
                            ? await this.fetchService.buildFilterConditions(options.conflictWhere, table, effectiveCollectionPath)
                            : [];
                        const setWhere = condition.length > 0 ? and(...(writable ? [writable] : []), ...condition) : writable;
                        // The whole row, when it can stand in for the read back
                        // below — whichever branch wrote it.
                        const returning = rowIsWrittenLast ? this.fetchService.insertReturning(runtime.slug) : undefined;
                        const columns = returning?.columns ?? returningKeys;
                        const insertOnly = () => tx.insert(table).values(dataForInsert).onConflictDoNothing({ target }).returning(columns);
                        const { onStoredRow } = options.ignoreDuplicates ? {} : options;
                        const whole = updating && options.onReplaced ? this.fetchService.writtenRowShape(runtime.slug) : undefined;
                        // As strong as the statement's own: ON CONFLICT goes by
                        // the columns it sets, whatever their values.
                        const unique = uniqueFields(runtime);
                        const lock = Object.keys(set).some(field => unique.has(field)) ? "update" : "no key update";
                        const [replaced] = whole
                            ? await tx.select(whole.columns).from(table)
                                .where(and(...target.map((column, i) => eq(column, dataForInsert[targetFields[i]])))).for(lock)
                            : [];
                        if (whole && replaced) options.onReplaced?.(whole.render(replaced));
                        const inserted = onStoredRow || (whole && !replaced) ? await insertOnly() : [];
                        if (inserted.length > 0) {
                            options.onReplaced?.(null);
                            result = inserted;
                        } else {
                            await onStoredRow?.(async () => updating
                                ? this.idOfConflictingRow(tx, table, dataForInsert, target, set, idInfoArray)
                                : undefined);
                            const statement = updating
                                ? insertQuery.onConflictDoUpdate({ target, set, setWhere }).returning(columns)
                                : insertOnly();
                            lastStatement();
                            result = await statement;
                            if (!updating && result.length > 0) options.onReplaced?.(null);
                        }
                        if (returning && result[0]) returnedRow = returning.render(result[0]);

                        // A stored row the rule left alone. Out of scope or in
                        // the trash it is still the refusal below; with
                        // neither to ask about, the rule is all that kept it.
                        if (result.length === 0 && conditional && (options.ignoreDuplicates
                            || !await this.storedRowRefusesWrite(tx, table, target.map((column, i) => eq(column, dataForInsert[targetFields[i]])), scope, trashColumn))) {
                            return undefined;
                        }

                        if (result.length === 0) {
                            // The key is taken and the statement changed nothing:
                            // the stored row is outside the caller's scope, in
                            // the trash, or there was nothing to change on it.
                            // Asked of the row itself, through the same scope,
                            // rather than falling back to an id the caller may
                            // not address — which then failed the read-back
                            // below as a 500.
                            const keyConditions: SQL[] = target.map((column, i) => eq(column, dataForInsert[targetFields[i]]));
                            if (scope) keyConditions.push(scope);
                            const keyLabel = targetFields.map((field) => String(dataForInsert[field])).join(", ");
                            if (softDelete && trashColumn) {
                                const [inTrash] = await tx.select(returningKeys).from(table)
                                    .where(and(...keyConditions, isNotNull(trashColumn))).limit(1);
                                if (inTrash) throw rowInTrashError(effectiveCollectionPath, keyLabel, softDelete);
                            }
                            const missing = `No row "${keyLabel}" in "${effectiveCollectionPath}" to update.`;
                            if (updating) {
                                throw await explainZeroRowWrite(
                                    tx, table, keyConditions,
                                    `Not allowed to update "${keyLabel}" in "${effectiveCollectionPath}": a row-level security policy rejected the write.`,
                                    missing
                                );
                            }
                            result = await tx.select(returningKeys).from(table).where(and(...keyConditions)).limit(1);
                            if (result.length === 0) throw ApiError.notFound(missing);
                        }
                    } else {
                        // The whole row, when it can stand in for the read
                        // back below — see `FetchService.insertReturning`.
                        const returning = rowIsWrittenLast ? this.fetchService.insertReturning(runtime.slug) : undefined;
                        const columns = returning?.columns ?? returningKeys;
                        if (returnsRow) {
                            const statement = insertQuery.returning(columns);
                            lastStatement();
                            result = await statement;
                        } else {
                            // In a savepoint, so a row the caller may add and
                            // not read can still be added below.
                            try {
                                result = await tx.transaction(async attempt => attempt.insert(table).values(dataForInsert).returning(columns));
                            } catch (error) {
                                if (!isRowLevelSecurityDenial(error)) throw error;
                                const [written] = await this.insertUnreadable(tx, runtime.slug, table, [dataForInsert], lastStatement);
                                unreadableRow = written.rendered;
                                result = [written.row];
                            }
                        }
                        if (returning && result[0] && !unreadableRow) returnedRow = returning.render(result[0]);
                        options?.onReplaced?.(null);
                    }

                    // DO NOTHING returns no row when it skipped, and an upsert whose
                    // UPDATE branch is filtered by RLS returns none either. Fall back
                    // to the id we were given rather than reading undefined.
                    const resultRow = result[0];
                    if (!resultRow) {
                        if (isPresentKey(id)) {
                            currentId = id;
                        } else {
                            throw ApiError.forbidden(
                                `Not allowed to write to "${effectiveCollectionPath}": the row was rejected by a row-level security policy.`,
                                "WRITE_DENIED"
                            );
                        }
                    } else {
                        currentId = buildCompositeId(resultRow, idInfoArray);
                    }

                    // For inserts, apply joinPath after since the parent row didn't exist before
                    if (joinPathRelationUpdates.length > 0) {
                        await this.relationWrites.updateJoinPathOneToOneRelations(tx, runtime, currentId, joinPathRelationUpdates);
                    }
                }

                // Handle inverse relation updates
                if (inverseRelationUpdates.length > 0) {
                    await this.relationWrites.updateInverseRelations(tx, runtime, currentId, inverseRelationUpdates);
                }

                // Update many-to-many relations
                if (Object.keys(relationValues).length > 0) {
                    await this.relationWrites.updateRelationsUsingJoins(tx, runtime, currentId, relationValues);
                }

                // Attach the row to the parent's set. Runs for updates as well as
                // creates — it used to be gated on `!id`, which is why a row that
                // already existed could never be added to a parent through its
                // path. The insert is idempotent, so re-asserting a link is a
                // no-op rather than a duplicate-key error.
                if (joins) await (options?.link ? options.link(currentId) : this.writeLink(tx, joins, currentId));

                return currentId;
            });
            if (kept === undefined) return undefined;
            savedId = kept;
        } catch (error: unknown) {
            throw this.toUserFriendlyError(
                error, runtime.slug, runtime, "save",
                creating && returnsRow ? (options?.upsert ? "upsert" : options?.returning === true ? "kept" : "insert") : undefined,
                insertedValues
            );
        }
        if (unreadableRow) {
            options?.onUnreadable?.();
            return unreadableRow;
        }

        // Fetch the saved row back through the same walk `GET /:id` serves, so a
        // write's answer is the read that follows it. This used to be the
        // admin view-model walk, whose `__type: "relation"` refs then leaked
        // into REST responses, afterSave callbacks, history records and
        // app-level realtime payloads. There is one read walk now.
        //
        // `withDeleted` on the read-back, which is not the same question the
        // caller's own read asks. A soft delete IS a save — it stamps
        // `deleted_at` — and the default read hides stamped rows, so this walk
        // could not see the row it had just written and threw "Could not fetch
        // row after save." inside the transaction, which rolled the stamp back.
        // Delete answered 500 on every soft-delete collection and the row
        // stayed live: the feature did not work at all.
        //
        // Showing it is also the correct answer on its own terms. Whoever just
        // wrote this row is the one party who must be able to see the result of
        // their own write, whatever its deleted state — and an ordinary save is
        // unaffected, because an undeleted row is visible either way.
        //
        // A plain INSERT that was the last thing written already handed this
        // row back: the same columns of the same row, rendered the same way.
        // A bulk create of 1,000 rows was 1,000 of these reads.
        if (returnedRow) return returnedRow;
        const finalEntity = await this.fetchService.fetchOneForRest(
            runtime.slug, savedId, undefined, databaseId, { withDeleted: true }
        );
        if (finalEntity) return finalEntity;
        // Apps keep their tenants apart with `beforeQuery` alone, so a row may
        // not be written out of its writer's scope, whatever took it there.
        // Thrown inside the transaction, which undoes it.
        if (hasBeforeQuery(this.registry, runtime)) {
            throw ApiError.forbidden(
                `Not permitted to write this row to "${runtime.slug}": it would be outside the rows its beforeQuery hook lets this caller reach. Nothing was written.`,
                "WRITE_DENIED"
            );
        }
        throw new Error("Could not fetch row after save.");
    }

    /**
     * Insert rows the caller may add and not read, with no `RETURNING`: each
     * as it was stored (see `unreadable-insert.ts`), and rendered as a read
     * renders it. A row the insert policies refuse is still refused.
     */
    private async insertUnreadable(
        tx: DrizzleClient,
        slug: string,
        table: PgTable,
        data: readonly Record<string, unknown>[],
        beforeInsert?: () => void
    ): Promise<{ row: Record<string, unknown>; rendered: Record<string, unknown> }[]> {
        const shape = this.fetchService.writtenRowShape(slug);
        if (!shape) throw new Error(`The columns of "${slug}" are not known, so a row its caller may not read cannot be written.`);
        const plan = await planUnreadableInsert(tx, table, shape.columns, data);
        const insert = tx.insert(table);
        const statement = (plan.overridesIdentity ? insert.overridingSystemValue() : insert).values(plan.values);
        beforeInsert?.();
        await statement;
        return plan.rows.map(row => ({ row, rendered: shape.render(row) }));
    }

    /**
     * Write a batch of new rows — inserted, or upserted with `options.upsert` —
     * as multi-row statements, and return each row as {@link save} returns it.
     *
     * The statements are the ones {@link save} sends for one row, carrying up
     * to {@link BATCH_MAX_ROWS} rows each: the same columns, defaults, conflict
     * target, conflict-update and scope. A batch of 1,000 rows is one or two
     * statements instead of a thousand.
     *
     * `undefined`, before anything is written, for a batch that needs what
     * only the row-by-row save does: a nested path, a relation or field
     * operation in a row, upsert rows of which only some have their whole
     * conflict key (when none has, they are plain inserts), or a collection
     * whose rows cannot be returned by the write itself (a `beforeQuery` or
     * per-field read access). The caller then saves the rows one by one.
     *
     * Run inside the caller's transaction, which a statement the database
     * refuses aborts: the caller undoes the batch and replays its rows one by
     * one to say which row failed. So no statement here carries the `COMMIT`
     * (`commitWithNextStatement`): a refusal the commit itself raises (a
     * deferred constraint), or fewer rows back than were sent (a trigger that
     * skips one), would leave no transaction to undo and replay in.
     *
     * Rows go out in order, in consecutive runs: a run ends where the next
     * row's conflict-update would set other columns, or where an upsert names
     * a key the run already holds (one statement cannot update a row twice),
     * so a key written twice still ends with the later values.
     */
    async saveRows(
        collectionPath: string,
        rows: readonly PersistBatchRow[],
        options?: {
            upsert?: boolean;
            onConflict?: readonly string[];
            /** Insert without reading the rows back: the caller may not read them. Not for an upsert. */
            unreadable?: boolean;
        } & ConflictRule
    ): Promise<(Record<string, unknown> | undefined)[] | undefined> {
        if (isNestedPath(collectionPath)) return undefined;
        const runtime = requireTableAt(collectionPath, this.registry);
        const returning = this.fetchService.insertReturning(runtime.slug);
        if (!returning) return undefined;
        const table = tableToWrite(pgTableOf(runtime, this.registry), rows.map(({ values }) => values));
        const idInfoArray = getPrimaryKeys(runtime, this.registry);
        const manyRelationKeys = [...runtime.relations.values()].filter(relation => relation.cardinality === "many").map(relation => relation.name);
        const targetFields = options?.onConflict && options.onConflict.length > 0
            ? [...options.onConflict]
            : idInfoArray.map(info => info.fieldName);
        const createStamps = createStampKeys(runtime.descriptor);
        // The conflict key as Postgres compares it, so a uuid sent in upper
        // case is the one stored in lower. A value with no spelling of its own
        // here (an instant, a decimal) goes by its text, and is matched by
        // position or not at all.
        const canonical = (field: string, value: unknown): string | undefined => {
            const column = runtime.columnsByKey.get(field);
            return column && canonicalValue(column.type.kind, value);
        };
        const keyOf = (row: Record<string, unknown>): string =>
            JSON.stringify(targetFields.map(field => canonical(field, row[field]) ?? String(row[field])));

        // Each row as `save` would write it, or `undefined` for the batch.
        const prepared: { data: Record<string, unknown>; set: string[]; key: string }[] = [];
        let keyed = 0;
        for (const row of rows) {
            assertNoReadOnlyRelationValues(row.values, runtime, this.registry);
            const { values: plainValues, fieldOps } = splitFieldOps(row.values, runtime.descriptor);
            if (Object.keys(fieldOps).length > 0) return undefined;
            if (manyRelationKeys.some(key => Object.prototype.hasOwnProperty.call(plainValues, key))) return undefined;
            const serialized = serializeDataToServer(plainValues, runtime);
            if (serialized.inverseRelationUpdates.length > 0 || serialized.joinPathRelationUpdates.length > 0) return undefined;
            const data = { ...(sanitizeAndConvertDates(serialized.scalarData) as Record<string, unknown>) };
            assertWritableColumns(data, table, collectionPath, runtime.descriptor);
            for (const info of idInfoArray) {
                if (data[info.fieldName] === "" || data[info.fieldName] === null || data[info.fieldName] === undefined) {
                    delete data[info.fieldName];
                }
            }
            let set: string[] = [];
            let key = "";
            if (options?.upsert && targetFields.length > 0 && targetFields.every(field => data[field] !== undefined)) {
                keyed++;
                const excluded = new Set([...idInfoArray.map(info => info.fieldName), ...targetFields, ...createStamps, ...(row.insertOnlyKeys ?? [])]);
                set = Object.keys(data).filter(field => !excluded.has(field)).sort();
                key = keyOf(data);
            }
            prepared.push({ data, set, key });
        }
        // As in `save`: a row without its conflict key has nothing to meet.
        const upsert = keyed > 0;
        if (upsert && keyed < prepared.length) return undefined;

        const target = upsert ? targetFields.map(field => {
            const column = table[field as keyof typeof table] as AnyPgColumn | undefined;
            if (!column) {
                throw ApiError.badRequest(
                    `'${field}' is not a column of "${collectionPath}", so it cannot be an upsert target.`,
                    "INVALID_CONFLICT_TARGET"
                );
            }
            return column;
        }) : [];
        const scope = upsert ? await this.writeScope(runtime, collectionPath, table) : undefined;
        const softDelete = upsert ? resolveSoftDelete(runtime) : undefined;
        const trashColumn = softDelete ? softDeleteColumn(runtime, table) : undefined;
        const writable = trashColumn ? (scope ? and(scope, isNull(trashColumn)) : isNull(trashColumn)) : scope;
        const conditional = Boolean(options?.ignoreDuplicates || options?.conflictWhere);
        const condition = upsert && options?.conflictWhere
            ? await this.fetchService.buildFilterConditions(options.conflictWhere, table, collectionPath)
            : [];
        const setWhere = condition.length > 0 ? and(...(writable ? [writable] : []), ...condition) : writable;
        // Consecutive runs, as the method comment says.
        const runs: { start: number; end: number }[] = [];
        let start = 0;
        let params = 0;
        let keys = new Set<string>();
        for (let i = 0; i < prepared.length; i++) {
            const row = prepared[i];
            const width = Object.keys(row.data).length;
            const breaks = i > start && (
                i - start >= BATCH_MAX_ROWS
                || params + width > BATCH_MAX_PARAMS
                || (upsert && (keys.has(row.key) || row.set.join(",") !== prepared[start].set.join(",")))
            );
            if (breaks) {
                runs.push({ start, end: i });
                start = i;
                params = 0;
                keys = new Set();
            }
            params += width;
            keys.add(row.key);
        }
        if (prepared.length > 0) runs.push({ start, end: prepared.length });

        const written: (Record<string, unknown> | undefined)[] = new Array(prepared.length);
        for (const run of runs) {
            const slice = prepared.slice(run.start, run.end);
            if (options?.unreadable && !upsert) {
                const inserted = await this.insertUnreadable(this.db, runtime.slug, table, slice.map(row => row.data));
                inserted.forEach(({ rendered }, i) => { written[run.start + i] = rendered; });
                continue;
            }
            const insertQuery = this.db.insert(table).values(slice.map(row => row.data));
            if (!upsert) {
                const result = await insertQuery.returning(returning.columns);
                if (result.length !== slice.length) {
                    throw new Error(`Inserted ${slice.length} rows into "${collectionPath}" and got ${result.length} back.`);
                }
                result.forEach((row, i) => { written[run.start + i] = returning.render(row); });
                continue;
            }
            const setColumns = slice[0].set;
            const set: Record<string, SQL> = {};
            for (const field of setColumns) {
                const column = table[field as keyof typeof table] as AnyPgColumn;
                set[field] = sql`excluded.${sql.identifier(column.name)}`;
            }
            const statement = setColumns.length > 0 && !options?.ignoreDuplicates
                ? insertQuery.onConflictDoUpdate({ target, set, setWhere }).returning(returning.columns)
                : insertQuery.onConflictDoNothing({ target }).returning(returning.columns);
            const result = await statement;
            // Every row came back, in the order sent.
            if (result.length === slice.length) {
                result.forEach((row, i) => { written[run.start + i] = returning.render(row); });
                continue;
            }
            // Otherwise matched back by key: a row the conflict branch left
            // alone (out of scope, in the trash, nothing to set) is not returned.
            const sent = new Map(slice.map((row, i) => [row.key, run.start + i]));
            for (const row of result) {
                const index = sent.get(keyOf(row));
                if (index === undefined) {
                    throw new Error(`A row upserted into "${collectionPath}" came back under a key none was sent with.`);
                }
                written[index] = returning.render(row);
            }
        }

        // A row its statement did not return is saved on its own, which
        // answers for it as a single upsert does: the stored row, a refusal,
        // or a row in the trash. Under a conflict rule, a row the rule kept
        // is `undefined` — asked of the row on its own only when a scope or
        // a trash could be what kept it instead.
        const saved: (Record<string, unknown> | undefined)[] = [];
        for (let i = 0; i < rows.length; i++) {
            if (written[i]) {
                saved.push(written[i]);
            } else if (conditional && (options?.ignoreDuplicates || (!scope && !trashColumn))) {
                saved.push(undefined);
            } else {
                saved.push(await this.saveUnlessKept(collectionPath, rows[i].values, undefined, undefined, {
                    upsert,
                    onConflict: options?.onConflict,
                    insertOnlyKeys: rows[i].insertOnlyKeys,
                    ignoreDuplicates: options?.ignoreDuplicates,
                    conflictWhere: options?.conflictWhere
                }));
            }
        }
        return saved;
    }

    /**
     * Update rows by id, each with its own values, as
     * `UPDATE … FROM (VALUES …) … RETURNING` statements, and return each row as
     * {@link save} returns it — or `undefined`, before anything is written,
     * for updates that need what only the row-by-row update does: a nested
     * path, a relation or field operation in a row, a collection whose rows the
     * write cannot return (`beforeQuery`, per-field read access) or that has a
     * trash. Consecutive updates setting the same columns share a statement;
     * an id named twice starts a new one, so the later values win.
     *
     * An id the statement did not update — not there, or not the caller's to
     * update — fails the call: the caller replays the updates one by one to say
     * which, and why. `replaced` is told the rows as they were, which takes the
     * lock below in a statement of its own.
     */
    async updateRows(
        collectionPath: string,
        updates: readonly { id: string | number; values: Record<string, unknown> }[],
        replaced?: ReplacedRows
    ): Promise<Record<string, unknown>[] | undefined> {
        if (isNestedPath(collectionPath)) return undefined;
        const runtime = requireTableAt(collectionPath, this.registry);
        if (resolveSoftDelete(runtime)) return undefined;
        const returning = this.fetchService.insertReturning(runtime.slug);
        if (!returning) return undefined;
        const table = tableToWrite(pgTableOf(runtime, this.registry), updates.map(({ values }) => values));
        const idInfoArray = requirePrimaryKeys(runtime, this.registry);
        const manyRelationKeys = [...runtime.relations.values()].filter(relation => relation.cardinality === "many").map(relation => relation.name);
        const columnOf = (field: string): AnyPgColumn => table[field as keyof typeof table] as AnyPgColumn;

        const prepared: { key: Record<string, unknown>; data: Record<string, unknown>; columns: string; id: string }[] = [];
        for (const { id, values } of updates) {
            assertNoReadOnlyRelationValues(values, runtime, this.registry);
            const { values: plainValues, fieldOps } = splitFieldOps(values, runtime.descriptor);
            if (Object.keys(fieldOps).length > 0) return undefined;
            if (manyRelationKeys.some(key => Object.prototype.hasOwnProperty.call(plainValues, key))) return undefined;
            const serialized = serializeDataToServer(plainValues, runtime);
            if (serialized.inverseRelationUpdates.length > 0 || serialized.joinPathRelationUpdates.length > 0) return undefined;
            const data = { ...(sanitizeAndConvertDates(serialized.scalarData) as Record<string, unknown>) };
            assertWritableColumns(data, table, collectionPath, runtime.descriptor, id);
            for (const info of idInfoArray) delete data[info.fieldName];
            if (Object.keys(data).length === 0) return undefined;
            if (!idCanAddressTable(id, table, idInfoArray)) return undefined;
            const key = parseIdValues(String(id), idInfoArray);
            prepared.push({ key, data, columns: Object.keys(data).sort().join(","), id: JSON.stringify(idInfoArray.map(info => String(key[info.fieldName]))) });
        }

        // Consecutive runs that set the same columns, without an id twice.
        const runs: { start: number; end: number }[] = [];
        let start = 0;
        let ids = new Set<string>();
        for (let i = 0; i < prepared.length; i++) {
            const row = prepared[i];
            const width = idInfoArray.length + Object.keys(row.data).length;
            if (i > start && (i - start >= BATCH_MAX_ROWS || (i - start) * width > BATCH_MAX_PARAMS
                || ids.has(row.id) || row.columns !== prepared[start].columns)) {
                runs.push({ start, end: i });
                start = i;
                ids = new Set();
            }
            ids.add(row.id);
        }
        if (prepared.length > 0) runs.push({ start, end: prepared.length });

        // Every row is locked first, in key order, so two batches naming the
        // same rows wait for each other instead of deadlocking: an UPDATE locks
        // its rows in whatever order its plan finds them, and the runs follow
        // the order of the batch. The first statement does it, which costs no
        // round trip; more rows than one statement names take their own.
        const sent = prepared.map(({ key, data }, i): RowUpdate => ({ id: String(updates[i].id), key, data }));
        const lockFirst = !replaced && updates.length > 1 && updates.length <= BATCH_MAX_ROWS;
        if (replaced || updates.length > BATCH_MAX_ROWS) await this.lockRows(collectionPath, sent.map(({ id }) => id), replaced, sent);
        const lockRows = () => {
            const order = idInfoArray.map(info => columnOf(info.fieldName));
            const { ctes, where } = strongerWhen(
                newUniqueValues(runtime, table, sent), this.db, table,
                rowsIdentityCondition(table, idInfoArray, sent.map(({ id }) => id), collectionPath), order);
            const locked = this.db.select({ one: sql`1`.as("one") }).from(table).where(where).orderBy(...order).for("no key update");
            return sql`WITH ${sql.join([
                ...ctes.map(cte => sql`${sql.identifier(cte._.alias)} AS (${cte._.sql})`),
                sql`"cora:locked" AS MATERIALIZED (${locked.getSQL()})`
            ], sql`, `)} `;
        };

        const written: Record<string, unknown>[] = new Array(prepared.length);
        for (const run of runs) {
            const slice = prepared.slice(run.start, run.end);
            const keyFields = idInfoArray.map(info => info.fieldName);
            const setFields = slice[0].columns.split(",");
            // Each value typed as its column, so the VALUES list is not read as
            // text, and encoded as drizzle encodes it for that column.
            const valueOf = (field: string, value: unknown) => {
                const column = columnOf(field);
                return sql`${sql.param(value ?? null, column)}::${sql.raw(castableType(column.getSQLType()))}`;
            };
            const rows = slice.map(row => sql`(${sql.join([
                ...keyFields.map(field => valueOf(field, row.key[field])),
                ...setFields.map(field => valueOf(field, row.data[field]))
            ], sql`, `)})`);
            const names = [...keyFields.map((_, i) => `k${i}`), ...setFields.map((_, i) => `c${i}`)];
            const returnedColumns = Object.entries(returning.columns);
            const locks = lockFirst && run.start === 0;
            const result = await this.db.execute(sql`${locks ? lockRows() : sql.empty()}UPDATE ${table} SET ${sql.join(
                setFields.map((field, i) => sql`${sql.identifier(columnOf(field).name)} = ${sql.identifier("v")}.${sql.identifier(`c${i}`)}`),
                sql`, `
            )} FROM (VALUES ${sql.join(rows, sql`, `)}) AS ${sql.identifier("v")}(${sql.raw(names.map(name => `"${name}"`).join(", "))}) WHERE ${sql.join(
                keyFields.map((field, i) => sql`${columnOf(field)} = ${sql.identifier("v")}.${sql.identifier(`k${i}`)}`),
                sql` AND `
            )}${locks ? sql` AND (SELECT count(*) FROM "cora:locked") > 0` : sql.empty()} RETURNING ${sql.join(returnedColumns.map(([, column]) => sql`${column}`), sql`, `)}`);

            // Decoded as a select decodes them, keyed by field.
            const byId = new Map<string, Record<string, unknown>>();
            for (const raw of rowsOfResult(result)) {
                const row: Record<string, unknown> = {};
                for (const [field, column] of returnedColumns) {
                    const value = raw[column.name];
                    row[field] = value === null || value === undefined ? null : column.mapFromDriverValue(value);
                }
                byId.set(JSON.stringify(keyFields.map(field => String(row[field]))), row);
            }
            slice.forEach((row, i) => {
                const stored = byId.get(row.id);
                if (!stored) {
                    throw new Error(`Update ${run.start + i} of ${prepared.length} matched no row in "${collectionPath}".`);
                }
                written[run.start + i] = returning.render(stored);
            });
        }
        return written;
    }

    /**
     * Update every row the conditions match, in one
     * `UPDATE … SET … WHERE … RETURNING` statement, and return each row as
     * {@link save} returns it. Field operations are compiled as for one row,
     * and their declared bounds are checked by the same statement: a matched
     * row an operation would take out of bounds fails the call.
     *
     * `undefined`, before anything is written, for a write that needs what
     * only the row-by-row update does: a relation in the values, or a
     * collection whose rows the statement cannot return (`beforeQuery`,
     * per-field read access). `options.commitsTransaction`: see
     * {@link PersistSaveOptions.commitsTransaction}; not honoured when bounds
     * are checked, which takes a statement after the update. `options.replaced`
     * is told the rows as they were.
     */
    async updateWhere(
        collectionPath: string,
        filter: FilterValues<string> | undefined,
        logical: LogicalCondition | undefined,
        values: Record<string, unknown>,
        options?: { commitsTransaction?: boolean; replaced?: ReplacedRows }
    ): Promise<Record<string, unknown>[] | undefined> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const returning = this.fetchService.insertReturning(runtime.slug);
        if (!returning) return undefined;
        assertNoReadOnlyRelationValues(values, runtime, this.registry);
        const table = tableToWrite(pgTableOf(runtime, this.registry), [values]);
        const { values: plainValues, fieldOps } = splitFieldOps(values, runtime.descriptor);
        if ([...runtime.relations.values()].some(relation => relation.cardinality === "many"
            && Object.prototype.hasOwnProperty.call(plainValues, relation.name))) return undefined;
        const serialized = serializeDataToServer(plainValues, runtime);
        if (serialized.inverseRelationUpdates.length > 0 || serialized.joinPathRelationUpdates.length > 0) return undefined;
        const data = { ...(sanitizeAndConvertDates(serialized.scalarData) as Record<string, unknown>) };
        assertWritableColumns(data, table, collectionPath, runtime.descriptor);
        const fieldOpKeys = Object.keys(fieldOps);
        if (fieldOpKeys.length > 0) {
            assertWritableColumns(Object.fromEntries(fieldOpKeys.map(key => [key, null])), table, collectionPath, runtime.descriptor);
        }
        if (Object.keys(data).length === 0 && fieldOpKeys.length === 0) {
            throw ApiError.badRequest(
                `A filtered update of "${collectionPath}" sets nothing: send at least one field to set.`,
                "INVALID_BULK_BODY"
            );
        }
        const compiledOps = fieldOpKeys.length > 0 ? compileFieldOps(table, fieldOps, { collectionPath }) : {};
        const bounds = fieldOpKeys.length > 0
            ? compileFieldOpBounds(table, fieldOps, runtime, { collectionPath })
            : [];
        const conditions = await this.fetchService.buildWriteConditions(filter, logical, table, collectionPath);
        if (conditions.length === 0) throw filterRequired(collectionPath);
        try {
            const set = { ...data, ...compiledOps };
            const holds = bounds.map(bound => bound.holds);
            const send = <T>(statement: PromiseLike<T>): PromiseLike<T> => {
                if (options?.commitsTransaction && bounds.length === 0) commitWithNextStatement();
                return statement;
            };
            const updated = options?.replaced
                ? await this.updateTelling(options.replaced, runtime, table, set, conditions, holds, returning, send)
                : await send(this.db.update(table).set(set).where(and(...conditions, ...holds)).returning(returning.columns));
            if (bounds.length > 0) {
                const broken = await brokenFieldOpBounds(this.db, table, conditions, bounds);
                if (broken.length > 0) throw fieldOpBoundsError(runtime.slug, broken);
            }
            return updated.map(row => returning.render(row));
        } catch (error: unknown) {
            throw this.toUserFriendlyError(error, runtime.slug, runtime);
        }
    }

    /**
     * The statement of {@link updateWhere}, which also tells `replaced` each
     * row as it was. It reads the row as it locks it: in the order its plan
     * finds the rows, which is the order an UPDATE alone locks them in.
     */
    private async updateTelling(
        replaced: ReplacedRows,
        runtime: RuntimeTable,
        table: PgTable,
        set: Record<string, unknown>,
        conditions: SQL[],
        holds: SQL[],
        returning: WrittenRowShape,
        send: <T>(statement: PromiseLike<T>) => PromiseLike<T>
    ): Promise<Record<string, unknown>[]> {
        const asked = this.fetchService.writtenRowShape(runtime.slug, replaced.fields) ?? returning;
        const keys = new Set(requirePrimaryKeys(runtime, this.registry).map(info => info.fieldName));
        // Named apart from the table's own columns, which the SET may name.
        const was = Object.entries(asked.columns).map(([field, column], i) => ({ field, column, name: `replaced:${i}` }));
        // Not `replaced` alone, which a project's own table may be called.
        const matched = and(...conditions) ?? sql`true`;
        const { ctes, where } = strongerWhen(newUniqueValue(runtime, table, matched, set), this.db, table, matched);
        const found = this.db.$with("cora:replaced").as(
            this.db.select(Object.fromEntries(was.map(({ name, column }) => [name, sql`${column}`.mapWith(column).as(name)])))
                .from(table).where(where).for("no key update")
        );
        const updated: Record<string, unknown>[] = await send(this.db.with(...ctes, found).update(table).set(set).from(found)
            .where(and(...was.filter(({ field }) => keys.has(field)).map(({ name, column }) => eq(column, found[name])), ...holds))
            .returning({ ...returning.columns, ...Object.fromEntries(was.map(({ name }) => [name, found[name]])) }));
        return updated.map(row => {
            const before: Record<string, unknown> = {};
            const after = { ...row };
            for (const { field, name } of was) {
                before[field] = row[name];
                delete after[name];
            }
            replaced.onReplaced(asked.render(before));
            return after;
        });
    }

    /**
     * Delete every row the conditions match, in one `DELETE … WHERE …
     * RETURNING` statement, and return each deleted row's key columns. A row
     * in the trash goes only when the filter asks for it ({@link filterNamesTrash}).
     * `options.commitsTransaction`: see {@link PersistSaveOptions.commitsTransaction}.
     * `options.replaced` is told the rows deleted.
     */
    async deleteWhere(
        collectionPath: string,
        filter: FilterValues<string> | undefined,
        logical: LogicalCondition | undefined,
        options?: { commitsTransaction?: boolean; replaced?: ReplacedRows }
    ): Promise<Record<string, unknown>[]> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const keyColumns: Record<string, AnyPgColumn> = Object.fromEntries(
            requirePrimaryKeys(runtime, this.registry).map(info => [info.fieldName, table[info.fieldName as keyof typeof table] as AnyPgColumn])
        );
        const conditions = await this.fetchService.buildWriteConditions(filter, logical, table, collectionPath);
        if (conditions.length === 0) throw filterRequired(collectionPath);
        withSoftDelete(conditions, runtime, table, filterNamesTrash(runtime, filter, logical));
        try {
            const { replaced } = options ?? {};
            const asked = replaced && this.fetchService.writtenRowShape(runtime.slug, replaced.fields);
            const statement = this.db.delete(table).where(and(...conditions)).returning({ ...asked?.columns, ...keyColumns });
            if (options?.commitsTransaction) commitWithNextStatement();
            const deleted = await statement;
            if (asked) for (const row of deleted) replaced?.onReplaced(asked.render(row));
            return deleted;
        } catch (error: unknown) {
            throw this.toUserFriendlyError(error, runtime.slug, runtime, "delete");
        }
    }

    /**
     * Delete the rows `ids` address, in one `DELETE … WHERE … RETURNING`
     * statement per {@link BATCH_MAX_ROWS} of them, and return the key columns
     * of the rows that went. `undefined`, before anything is written, for an id
     * the key cannot hold. `replaced` is told the rows deleted.
     */
    async deleteRows(collectionPath: string, ids: readonly string[], replaced?: ReplacedRows): Promise<Record<string, unknown>[] | undefined> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const idInfoArray = requirePrimaryKeys(runtime, this.registry);
        if (!ids.every(id => idCanAddressTable(id, table, idInfoArray))) return undefined;
        const keyColumns: Record<string, AnyPgColumn> = Object.fromEntries(
            idInfoArray.map(info => [info.fieldName, table[info.fieldName as keyof typeof table] as AnyPgColumn])
        );
        const asked = replaced && this.fetchService.writtenRowShape(runtime.slug, replaced.fields);
        const deleted: Record<string, unknown>[] = [];
        for (let start = 0; start < ids.length; start += BATCH_MAX_ROWS) {
            const rows: Record<string, unknown>[] = await this.db.delete(table)
                .where(rowsIdentityCondition(table, idInfoArray, ids.slice(start, start + BATCH_MAX_ROWS), collectionPath))
                .returning({ ...asked?.columns, ...keyColumns });
            if (asked) for (const row of rows) replaced?.onReplaced(asked.render(row));
            deleted.push(...rows);
        }
        return deleted;
    }

    /**
     * Whether the row `id` addresses matches `filter`, as the caller reads
     * it: for an upsert under a `conflictWhere` that found its row first.
     */
    async rowMatches(collectionPath: string, id: string | number, filter: FilterValues<string>): Promise<boolean> {
        const runtime = requireTableAt(collectionPath, this.registry);
        const table = pgTableOf(runtime, this.registry);
        const condition = rowIdentityCondition(table, requirePrimaryKeys(runtime, this.registry), id, collectionPath);
        const [row] = await this.db.select({ one: sql`1` }).from(table)
            .where(and(condition, ...await this.fetchService.buildFilterConditions(filter, table, collectionPath))).limit(1);
        return row !== undefined;
    }

    /**
     * Whether the stored row on an upsert's conflict target is one the
     * caller's write may not change at all — outside their `beforeQuery`
     * scope, or in the trash — rather than one a {@link ConflictRule} kept.
     * Asked only when there is a scope or a trash: without either, nothing
     * but the rule can have kept it, and no statement is sent.
     */
    private async storedRowRefusesWrite(
        tx: DrizzleClient,
        table: PgTable,
        key: SQL[],
        scope: SQL | undefined,
        trashColumn: AnyPgColumn | undefined
    ): Promise<boolean> {
        if (!scope && !trashColumn) return false;
        const writable = [...(scope ? [scope] : []), ...(trashColumn ? [isNull(trashColumn)] : [])];
        const [row] = await tx.select({ writable: sql<boolean>`${and(...writable)}` }).from(table).where(and(...key)).limit(1);
        return row !== undefined && row.writable !== true;
    }

    /**
     * The id of the stored row an INSERT of `values` conflicts with on
     * `target`: what the conflict-update that sets `set` returns, undone
     * again with what triggers made of it. The very update that follows, as
     * any other could need rights the caller lacks, or be one that a trigger
     * refuses. A refusal is no answer here: that update meets it too, and
     * says it to the caller.
     */
    private async idOfConflictingRow(
        tx: DrizzleClient,
        table: PgTable,
        values: Record<string, unknown>,
        target: AnyPgColumn[],
        set: Record<string, unknown>,
        idInfoArray: ReturnType<typeof requirePrimaryKeys>
    ): Promise<string | undefined> {
        const keys = Object.fromEntries(idInfoArray.map(info => [info.fieldName, table[info.fieldName as keyof typeof table] as AnyPgColumn]));
        let id: string | undefined;
        try {
            await tx.transaction(async attempt => {
                const [row] = await attempt.insert(table).values(values)
                    .onConflictDoUpdate({ target, set })
                    .returning(keys);
                if (row) id = buildCompositeId(row, idInfoArray);
                attempt.rollback();
            });
        } catch (error) {
            if (!(error instanceof TransactionRollbackError) && !extractPgError(error)) throw error;
        }
        return id;
    }

    /**
     * The caller's `beforeQuery` scope over this table, as one condition: what
     * a stored row must satisfy for a write that meets it to change it. The
     * same scope the update gate and the single get apply; `undefined` when the
     * collection declares no hook.
     */
    private writeScope(runtime: RuntimeTable, collectionPath: string, table: PgTable): Promise<SQL | undefined> {
        const [key] = getPrimaryKeys(runtime, this.registry);
        return beforeQueryCondition(
            { registry: this.registry, callContext: this.callContext },
            runtime, collectionPath, table as PgTable<never>,
            { operation: "get", query: {} },
            {
                owner: runtime,
                registry: this.registry,
                sourceIdColumn: key ? table[key.fieldName as keyof typeof table] as AnyPgColumn | undefined : undefined
            }
        );
    }

    /**
     * Get the RelationService instance for external use
     */
    getRelationService(): RelationService {
        return this.relationService;
    }

    /**
     * The write half, for external use. Separate from
     * {@link getRelationService} because they are separate objects now: reads
     * answer questions, writes change rows, and the callers of one are not the
     * callers of the other.
     */
    getRelationWriteService(): RelationWriteService {
        return this.relationWrites;
    }

    /**
     * Get the FetchService instance for external use
     */
    getFetchService(): FetchService {
        return this.fetchService;
    }

    /**
     * Translate raw PostgreSQL / Drizzle errors into user-friendly messages.
     *
     * `collection` is passed so the SQLSTATE can be turned into a *field*: the
     * error carries a physical column and the caller only ever sees wire names,
     * so `author_id` had to be translated to `authorId` by whoever read the
     * message — which nothing does. See `pgFieldViolations`.
     */
    private toUserFriendlyError(
        error: unknown,
        collectionSlug: string,
        runtime?: RuntimeTable,
        operation: "save" | "delete" = "save",
        /**
         * Set for a write that adds a row and returns it, which the caller has to be able to read.
         * `kept`: an insert through a door that always answers the row, so there is no option to name.
         */
        returnsNewRow?: "insert" | "kept" | "upsert",
        /** The values the refused INSERT carried: see {@link emptyRequiredColumns}. */
        insertedValues?: Record<string, unknown>
    ): Error {
        // Deliberate API errors already carry their own status, code and wording.
        // Re-wrapping one flattens it into a generic Error, and the status is lost
        // on the way out — a policy rejection would surface as a 500. Matched by
        // name as well as instance: a duplicated module copy breaks `instanceof`.
        // The registry's own refusals (`TABLE_WITHHELD`) are `CorabaseApiError`s.
        if (error instanceof ApiError || error instanceof CorabaseApiError || (error as Error)?.name === "ApiError") {
            return error as Error;
        }

        const pgError = extractPgError(error);

        if (pgError) {
            // This is the only layer that holds the SQLSTATE, so it is the only
            // one that can say whose fault a failure was. Returning a bare
            // `Error` threw that away, and the REST layer compensated by calling
            // *every* unclassified error a 400 — so an unreachable database was
            // reported to callers as a bad request. The caller's own data is a
            // 4xx; everything else — a dropped connection, a missing column, a
            // *privilege* problem — is ours, and stays a 500.
            const refusal = dataRefusal(pgError, collectionSlug, runtime, operation);
            if (refusal) return refusal;
            const { message } = pgErrorToFriendlyMessage(pgError, collectionSlug, { table: runtime?.descriptor });
            // With one exception inside class 42: a row-level-security policy
            // refusing the caller is not a fault at all, it is access control
            // working. It fell through to the 500 below, so the client could not
            // tell "you may not do this" from "the server is broken" — and a
            // 500's message is sanitized on the way out, so the reason was lost
            // too. `expected`, because a caller attempting what their policies
            // forbid is routine and should not page anyone; that is the same
            // treatment `unauthenticated()` gets one status code down.
            // `WRITE_DENIED`, the same code `explainZeroRowWrite` returns for an
            // UPDATE or DELETE that RLS refused. Those already answered 403; only
            // INSERT reached here, because a failed `WITH CHECK` raises 42501 while
            // a refused UPDATE simply matches no rows. Two spellings of one denial
            // should not be two status codes.
            //
            // Left at the default log level rather than `expected`: `ApiError`'s
            // own documentation puts "a permission the database refused" in the
            // stays-at-warn column, and the status code is the defect here. The
            // log level is a separate decision that already has an answer.
            if (isRowLevelSecurityDenial(error)) {
                // The policies are asked before NOT NULL is, so an owner column
                // left out is refused as somebody else's row.
                const empty = emptyRequiredColumns(runtime, insertedValues);
                const leftOut = empty.length > 0
                    ? ` The row has no value for ${empty.map(key => `"${key}"`).join(", ")}, which ${empty.length === 1 ? "is" : "are"} required.`
                    : "";
                // Postgres refuses a new row the caller may not read back with
                // the words it uses for one they may not add, so both are named.
                if (returnsNewRow) {
                    return ApiError.forbidden(
                        `Not permitted to add this row to "${collectionSlug}": either a row-level security policy refuses the row, ` +
                        "or the caller may not read it back, which " + (returnsNewRow !== "upsert"
                            ? "returning it needs." + (returnsNewRow === "kept"
                                ? ""
                                : " To add a row the caller may not read, ask not to get it back: " +
                                  "`Prefer: return=minimal`, or `returning: false` in the SDK.")
                            : "an upsert needs. A caller who may add rows and not read them has to use a plain insert.") + leftOut,
                        "WRITE_DENIED"
                    );
                }
                return ApiError.forbidden(message + leftOut, "WRITE_DENIED");
            }
            // `{ cause }` is load-bearing, not tidiness. The API error handler
            // walks the cause chain for a SQLSTATE and classifies from it: a
            // `42P01` becomes `DATABASE_SCHEMA_STALE` (`SCHEMA_DRIFT` to an SDK
            // before 0.43) with "table X does not exist. Run
            // `cora db push`", and a `42501` becomes `DB_PERMISSION_DENIED`
            // naming row-level security. A bare `new Error(message)` severs the
            // chain, so every write against a table the code expects and the
            // database lacks answered `INTERNAL_ERROR` / "An unexpected error
            // occurred" — the one failure with the most actionable fix in the
            // product, reported as the least actionable message in it. Reads
            // were classified correctly the whole time, which is why the
            // asymmetry went unnoticed.
            return new Error(message, { cause: error });
        }

        // No PG error found — try to extract a useful message from the
        // Drizzle wrapper instead of leaking the raw SQL query + params.
        const causeMessage = extractCauseMessage(error);
        if (causeMessage) {
            return new Error(`Database error in "${collectionSlug}": ${causeMessage}`, { cause: error });
        }

        // Last resort: generic message, never leak raw SQL
        if (error instanceof Error && error.message.startsWith("Failed query:")) {
            return new Error(`Failed to save row in "${collectionSlug}". Check server logs for details.`, { cause: error });
        }
        return new Error(`Database error in "${collectionSlug}": ${String(error)}`, { cause: error });
    }
}
