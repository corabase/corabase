import { sql, type SQL } from "drizzle-orm";
import { ApiError, logger } from "@corabase/server";
import type { RowHistoryEntry, TableDescriptor } from "@corabase/types";

export type {
    RecordHistoryParams,
    FetchHistoryOptions,
    HistoryRetentionConfig
} from "@corabase/types";
import type { RecordHistoryParams, FetchHistoryOptions, HistoryRetentionConfig } from "@corabase/types";
import { firstSqlRow, sqlRows } from "@corabase/common";
import { holdsOnlyDeclaredPolicies } from "../security/served-table-protection";
import { currentWriteScope } from "../services/write-transaction-scope";
import { RECORD_HISTORY_FUNCTION, historyStampSql, type HistoryDb, type HistoryTableState } from "./ensure-history-table";

/**
 * A Postgres history row is already the wire shape — `updated_at` comes back
 * from the driver as a string. Kept as an alias because the name is used
 * throughout this package and in `PostgresBackendDriver`.
 */
export type HistoryEntry = RowHistoryEntry;

const DEFAULT_RETENTION: HistoryRetentionConfig = {
    maxEntries: 200,
    ttlDays: 90
};

/** The row stored now, as far as telling its history from an earlier row's needs it. */
interface RowLife {
    /** The key of the table's soft-delete column, when it has one. */
    softDeleteField?: string;
    /** The row is in the trash now. */
    inTrash: boolean;
}

const logPruneFailure = (error: unknown) => logger.error("History prune failed", { error });

/**
 * When an entry was written, as the API spells an instant: Postgres's own text
 * is an Invalid Date in Safari. All six digits, which is what tells apart the
 * entries of one write; `Date` would keep three.
 */
const SERVED_INSTANT = sql.raw("to_char(entity_history.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD\"T\"HH24:MI:SS.US\"Z\"') AS updated_at");

/** Entries one statement of {@link HistoryService.pruneExpired} deletes at most. */
export const PRUNE_BATCH_SIZE = 5_000;

/**
 * Service for recording and querying row change history.
 * Stores history entries in the `cora.entity_history` table.
 */
export class HistoryService {
    public retention: HistoryRetentionConfig;

    /**
     * Whether {@link RECORD_HISTORY_FUNCTION} exists, so an entry recorded
     * inside a write goes on that write's transaction. Without it, entries go
     * through the pool and commit on their own.
     */
    private readonly inTransaction: boolean;

    /**
     * What new entries are stored as — see `RowHistoryEntry.format`. `2`,
     * the previous values of the changed fields only, needs the table's
     * `format` column, so it is what `ensureHistoryTableExists` found; a
     * service built without saying stores whole rows, as it always did.
     */
    private readonly entryFormat: 1 | 2;

    /**
     * What the database lacks for history to be recorded, when it lacks
     * something — `the cora.entity_history table`. Set for a driver opened
     * without provisioning on a database no boot with history has prepared:
     * writes to a `history: true` collection are then refused before they
     * start (see {@link assertRecordable}), rather than made without their
     * audit entries.
     */
    private readonly unavailable?: string;

    /**
     * Whether recording an entry also prunes that row's history to
     * {@link retention}. Off for a process that does not know the retention the
     * project's server is configured with — `openCorabase` — which would
     * otherwise delete entries the server keeps. What it leaves is pruned by
     * the server: the row's next write, and the hourly sweep.
     */
    private readonly pruneOnRecord: boolean;

    constructor(
        private db: HistoryDb,
        retention?: Partial<HistoryRetentionConfig>,
        options?: Partial<HistoryTableState> & { unavailable?: string; pruneOnRecord?: boolean }
    ) {
        this.retention = { ...DEFAULT_RETENTION,
...retention };
        this.inTransaction = options?.inTransaction === true;
        this.entryFormat = options?.entryFormat === 2 ? 2 : 1;
        this.unavailable = options?.unavailable;
        this.pruneOnRecord = options?.pruneOnRecord !== false;
    }

    /**
     * Refuse a write to `collection` (a `history: true` collection's slug)
     * when its entry could not be recorded. Called by the driver before the
     * write runs anything — hooks included — so a refused write has no side
     * effects. Reads are never refused.
     */
    assertRecordable(collection: string): void {
        if (!this.unavailable) return;
        throw ApiError.serviceUnavailable(
            `Table "${collection}" keeps history (\`history: true\`), but this database is missing ` +
            `${this.unavailable} — no backend with history enabled has provisioned it. The write was refused ` +
            "rather than made without its audit entry; reads still work. Provision it by starting the backend " +
            "once with `history` enabled and `provision: true` (`cora dev` does).",
            "HISTORY_UNAVAILABLE"
        );
    }

    /**
     * Whether an entry recorded now is part of the write under way, and is
     * undone with it.
     *
     * @internal
     */
    get commitsWithWrite(): boolean {
        return this.inTransaction && currentWriteScope()?.tx !== undefined;
    }

    /**
     * Record a history entry for a row change.
     *
     * ## Why this is allowed to fail the write
     *
     * It used to swallow every error into a log line, and the driver called it
     * without `await`, so the promise was dropped on the floor. Both halves of
     * that made the same claim: that the audit trail is a nice-to-have. It is
     * not — `history: true` is opted into by collections whose changes somebody
     * has to be able to reconstruct, and a trail with gaps is worse than no
     * trail, because nothing distinguishes "no change was made" from "the entry
     * did not get written". The gaps were silent and unbounded: a transient
     * error on the history insert lost the entry for a row that committed
     * anyway, and nobody found out.
     *
     * So it throws, and the driver awaits it inside the write's transaction.
     * The row and its history entry commit together or neither does — which
     * needs the entry written *on* that transaction, not merely while it is
     * open. This service is built once, on the pool, and for a long time it
     * wrote there: a batch that rolled back after its first row left that
     * row's entry behind, describing a row that never existed. Inside a write
     * it now goes through {@link RECORD_HISTORY_FUNCTION} on the write's own
     * transaction (found through `currentWriteScope`). That is a
     * real trade — a broken `cora.entity_history` now fails writes to the
     * collections that declare history, where before it failed quietly — and it
     * is the right side of it for a table that exists to answer "who changed
     * this". The table is created at boot (`ensureHistoryTableExists`), so the
     * failure mode is a database that is broken in other ways too.
     *
     * The pruning pass stays non-blocking: a prune that does not run leaves
     * *extra* history, which is not a loss and is fixed by the next write.
     */
    async recordHistory(params: RecordHistoryParams): Promise<void> {
        const { tableName, id, action, updatedBy, values, previousValues } = params;
        this.assertRecordable(tableName);
        // Both are the stored row, read back the way `GET /:id` serves it with
        // no `include` — wire values, a relation as its foreign key, never a
        // related row's values. An entry recorded before that (the admin's
        // view model) is read as the wire row by the history routes.

        const changedFields = previousValues && values
            ? findChangedFields(previousValues, values)
            : null;


        // Skip recording if this is an update with zero actual changes

        if (action === "update" && (!changedFields || changedFields.length === 0)) {
            return;
        }

        // An update's previous values, for the fields it changed — every other
        // field held what it holds now, which `values` already records. Two
        // copies of the whole row was 1,108 of a 1,256-byte entry for a
        // one-field change to a 20-field row. A revert writes `values`, so it
        // reads the same entry either way.
        const compact = this.entryFormat === 2;
        const storedPrevious = compact && previousValues && changedFields
            ? previousValuesOf(previousValues, changedFields)
            : previousValues;
        const format = compact ? sql`, ${2}::smallint` : sql``;

        try {
            // Checked and used with no `await` between, so the transaction
            // cannot close in the gap.
            const scope = this.inTransaction ? currentWriteScope() : undefined;
            if (scope?.tx) {
                await scope.track(scope.tx.execute(sql`
                    SELECT ${sql.raw(RECORD_HISTORY_FUNCTION)}(
                        ${tableName},
                        ${String(id)},
                        ${action},
                        ${changedFields ? sql`ARRAY[${sql.join(changedFields.map(f => sql`${f}`), sql`, `)}]::text[]` : sql`NULL::text[]`},
                        ${values ? sql`${JSON.stringify(values)}::jsonb` : sql`NULL::jsonb`},
                        ${storedPrevious ? sql`${JSON.stringify(storedPrevious)}::jsonb` : sql`NULL::jsonb`},
                        ${updatedBy ?? null}::text${format}
                    )
                `));
            } else await this.db.execute(sql`
                INSERT INTO cora.entity_history
                    (table_name, entity_id, action, changed_fields, "values", previous_values, updated_by${compact ? sql`, format` : sql``}, updated_at)
                SELECT
                    ${tableName},
                    ${String(id)},
                    ${action},
                    ${changedFields ? sql`ARRAY[${sql.join(changedFields.map(f => sql`${f}`), sql`, `)}]::text[]` : sql`NULL::text[]`},
                    ${values ? sql`${JSON.stringify(values)}::jsonb` : sql`NULL::jsonb`},
                    ${storedPrevious ? sql`${JSON.stringify(storedPrevious)}::jsonb` : sql`NULL::jsonb`},
                    ${updatedBy ?? null}::text${format},
                    ${sql.raw(historyStampSql("p.table_name", "p.entity_id"))}
                FROM (SELECT ${tableName}::text AS table_name, ${String(id)}::text AS entity_id) AS p
            `);
        } catch (error) {
            logger.error("Failed to record row history", { error });
            // Rethrown, not swallowed. See the docblock: the entry commits with
            // its row or the write does not happen. Wrapped so the caller reads
            // a sentence naming the audit trail rather than a bare SQLSTATE
            // from a table they did not know they were writing to.
            throw new Error(
                `Could not record the history entry for "${tableName}" (${String(id)}). ` +
                "The write was rolled back: this table declares `history: true`, and a row " +
                "that commits without its audit entry leaves a gap nothing can distinguish from " +
                "\"no change was made\".",
                { cause: error }
            );
        }

        // Non-blocking prune for this specific row. Outside the try, and
        // deliberately not awaited: a prune that fails leaves *extra* history,
        // which is not a loss and is fixed by the next write to this row.
        // Deferred until after commit when inside a write transaction so it
        // never races the commit or runs on a single-connection DB (e.g. PGlite)
        // while `SET LOCAL ROLE cora_user` is still active.
        if (!this.pruneOnRecord) return;
        const scope = currentWriteScope();
        if (scope) {
            scope.afterCommit(() => this.pruneSoon(tableName, String(id)));
        } else {
            this.pruneEntity(tableName, id).catch(logPruneFailure);
        }
    }

    /** The rows whose history waits to be pruned, by table. Empty but for the moment after a commit. */
    private readonly pruneDue = new Map<string, Set<string>>();

    /**
     * Prune a row's history together with that of the other rows of its write:
     * one statement for each table. The hooks of a commit run one after the
     * other in one go, so what they collect is complete by the next microtask.
     */
    private pruneSoon(tableName: string, id: string): void {
        const ids = this.pruneDue.get(tableName);
        if (ids) {
            ids.add(id);
            return;
        }
        this.pruneDue.set(tableName, new Set([id]));
        queueMicrotask(() => {
            const due = [...this.pruneDue.get(tableName) ?? []];
            this.pruneDue.delete(tableName);
            (due.length === 1 ? this.pruneEntity(tableName, due[0]) : this.pruneEntities(tableName, due))
                .catch(logPruneFailure);
        });
    }

    /**
     * Fetch history entries for an row, ordered by most recent first.
     *
     * `id` breaks a tie in `updated_at`, so the order is the same on every
     * read and `offset` pages neither repeat nor skip an entry. Entries written
     * by `cora.record_history` carry the moment they were written, so one
     * write's entries do not tie; the tiebreak covers those that do.
     *
     * With `life`, only the entries of the row stored now — see
     * {@link lifeEntryIds}.
     */
    async fetchHistory(
        tableName: string,
        id: string,
        options: FetchHistoryOptions & { life?: RowLife } = {}
    ): Promise<{ data: HistoryEntry[]; total: number }> {
        const limit = options.limit ?? 20;
        const offset = options.offset ?? 0;
        const ofLife = options.life ? sql`AND id IN (${lifeEntryIds(tableName, String(id), options.life)})` : sql``;

        const [countResult, dataResult] = await Promise.all([
            this.db.execute(sql`
                SELECT COUNT(*) as count
                FROM cora.entity_history
                WHERE table_name = ${tableName}
                  AND entity_id = ${String(id)}
                  ${ofLife}
            `),
            this.db.execute(sql`
                SELECT id, table_name, entity_id, action, changed_fields,
                       "values", previous_values, updated_by, ${SERVED_INSTANT}, ${this.formatColumn()}
                FROM cora.entity_history
                WHERE table_name = ${tableName}
                  AND entity_id = ${String(id)}
                  ${ofLife}
                ORDER BY entity_history.updated_at DESC, id DESC
                LIMIT ${limit}
                OFFSET ${offset}
            `)
        ]);

        const total = parseInt(
            (countResult.rows[0] as Record<string, string>)?.count ?? "0",
            10
        );

        return {
            data: sqlRows<HistoryEntry>(dataResult),
            total
        };
    }

    /**
     * Fetch a single history entry by ID. With `life`, `null` for an entry of
     * an earlier row under the same key — see {@link lifeEntryIds}.
     */
    async fetchHistoryEntry(historyId: string, life?: RowLife): Promise<HistoryEntry | null> {
        const result = await this.db.execute(sql`
            SELECT id, table_name, entity_id, action, changed_fields,
                   "values", previous_values, updated_by, ${SERVED_INSTANT}, ${this.formatColumn()}
            FROM cora.entity_history
            WHERE id = ${historyId}
        `);

        const entry = firstSqlRow<HistoryEntry>(result) ?? null;
        if (!entry || !life) return entry;
        const inLife = await this.db.execute(sql`
            SELECT 1 WHERE ${historyId} IN (${lifeEntryIds(entry.table_name, entry.entity_id, life)})
        `);
        return firstSqlRow(inLife) ? entry : null;
    }

    /**
     * Whether the database holds the table to its declared rules and nothing
     * else, so that they say which rows an administrator reads. `tables` is
     * every table served.
     */
    async holdsOnlyDeclaredPolicies(table: TableDescriptor, tables: readonly TableDescriptor[]): Promise<boolean> {
        return holdsOnlyDeclaredPolicies(async text => sqlRows<Record<string, unknown>>(await this.db.execute(sql.raw(text))), table, tables);
    }

    /**
     * Every entry's `values` and `previous_values`, of every row, a page at a
     * time in id order — for a whole-store sweep. `cora storage orphans`
     * reads it because a history revert restores the values an entry holds,
     * so a file only an entry names is still in use.
     */
    async *scanStoredValues(pageSize = 1000): AsyncGenerator<unknown[]> {
        const limit = Math.max(1, pageSize);
        let after: string | undefined;
        for (;;) {
            const result = await this.db.execute(sql`
                SELECT id, "values", previous_values
                FROM cora.entity_history
                ${after === undefined ? sql`` : sql`WHERE id > ${after}`}
                ORDER BY id
                LIMIT ${limit}
            `);
            const rows = sqlRows<{ id: string; values: unknown; previous_values: unknown }>(result);
            if (rows.length > 0) yield rows.map(row => [row.values, row.previous_values]);
            if (rows.length < limit) return;
            after = rows[rows.length - 1].id;
        }
    }

    /**
     * Each entry's `format`. A table without the column holds only entries
     * that store the whole previous row, which is what `1` says.
     */
    private formatColumn() {
        return this.entryFormat === 2 ? sql`format` : sql`1::smallint AS format`;
    }

    // ───────── Retention / Pruning ─────────

    /**
     * Prune history for a single row: enforce maxEntries and TTL.
     */
    async pruneEntity(tableName: string, id: string): Promise<number> {
        // One statement for both rules: older than `ttlDays`, or beyond the
        // newest `maxEntries`. They were two DELETEs, each its own pool
        // checkout after every recorded change — 2,000 of them queued by a
        // 1,000-row bulk. Together they remove the same rows: an expired entry
        // is older than every live one, so the newest `maxEntries` of all of
        // them are the newest of the live ones whenever there are that many,
        // and otherwise every entry past them has expired anyway.
        const result = await this.db.execute(sql`
            DELETE FROM cora.entity_history
            WHERE table_name = ${tableName}
              AND entity_id = ${String(id)}
              AND (
                updated_at < NOW() - MAKE_INTERVAL(days => ${this.retention.ttlDays})
                OR id IN (
                    SELECT id FROM cora.entity_history
                    WHERE table_name = ${tableName}
                      AND entity_id = ${String(id)}
                    ORDER BY updated_at DESC, id DESC
                    OFFSET ${this.retention.maxEntries}
                )
              )
        `);
        return result.rowCount ?? 0;
    }

    /**
     * {@link pruneEntity} for several rows of one table, in one statement.
     *
     * `SKIP LOCKED`, which one row's prune does not need: two bulk writes over
     * the same rows prune them in no common order and could deadlock. What
     * another prune has locked, it is deleting.
     */
    private async pruneEntities(tableName: string, ids: string[]): Promise<void> {
        await this.db.execute(sql`
            DELETE FROM cora.entity_history
            WHERE id IN (
                SELECT id FROM cora.entity_history
                WHERE id IN (
                    SELECT entry.id
                    FROM unnest(${sql.param(ids)}::text[]) AS written(entity_id)
                    CROSS JOIN LATERAL (
                        SELECT id, updated_at, row_number() OVER (ORDER BY updated_at DESC, id DESC) AS place
                        FROM cora.entity_history
                        WHERE table_name = ${tableName}
                          AND entity_id = written.entity_id
                    ) AS entry
                    WHERE entry.place > ${this.retention.maxEntries}
                       OR entry.updated_at < NOW() - MAKE_INTERVAL(days => ${this.retention.ttlDays})
                )
                FOR UPDATE SKIP LOCKED
            )
        `);
    }

    /**
     * Delete every entry older than `ttlDays`, whichever row it belongs to.
     *
     * The inline prune above only ever visits a row that was just written,
     * so a row nobody writes again — every deleted one — kept its history for
     * good, whatever `ttlDays` said. This is the other half: the backend runs
     * it once an hour, on one instance of the fleet (see
     * `startHistoryRetentionSweep` in `@corabase/server`).
     *
     * In batches of {@link PRUNE_BATCH_SIZE}, each its own statement, repeated
     * until one comes back short: a first sweep over a year of backlog is many
     * short deletes, not one that holds millions of row locks and a pool
     * connection for minutes. `SKIP LOCKED`, so two instances sweeping at once
     * (or a sweep meeting an inline prune) split the work instead of waiting
     * on each other. Each batch reads `idx_history_updated_at`, built in the
     * background at boot (`ensureHistoryIndexes`), and deletes its rows where
     * it found them: by `id`, Postgres read the whole table once per batch. The
     * lock holds each row in its place until then.
     *
     * The oldest go first: an entry never outlives the later one that says its
     * row was deleted, so what is left of an earlier row is never taken for
     * the history of the row stored now ({@link lifeEntryIds}).
     *
     * `signal` ends it after the batch in flight: a shutdown waits for the
     * sweep, and a first sweep over a large backlog is hundreds of batches.
     * What is left goes in the next sweep.
     */
    async pruneExpired(options?: { signal?: AbortSignal }): Promise<number> {
        let total = 0;
        for (;;) {
            if (options?.signal?.aborted) return total;
            const result = await this.db.execute(sql`
                DELETE FROM cora.entity_history
                WHERE ctid = ANY (ARRAY(
                    SELECT ctid FROM cora.entity_history
                    WHERE updated_at < NOW() - MAKE_INTERVAL(days => ${this.retention.ttlDays})
                    ORDER BY updated_at
                    LIMIT ${PRUNE_BATCH_SIZE}
                    FOR UPDATE SKIP LOCKED
                ))
            `);
            const deleted = result.rowCount ?? 0;
            total += deleted;
            if (deleted < PRUNE_BATCH_SIZE) return total;
        }
    }
}

/**
 * The ids of the entries that belong to the row stored now under this key, as
 * a subquery — not those of an earlier row that had the same key.
 *
 * Entries are kept by table and key, and outlive the row: once a row is
 * deleted for good its key is free, and whoever creates the next row under it
 * may read that one, not the values of the one before. So a row's history
 * begins, going back from the newest entry, at whichever comes first:
 *
 * - a `create`, that entry included. Also when no delete precedes it: a row
 *   deleted by SQL, by a cascade or while history was off leaves no entry, and
 *   the next create is then the only mark of it. (Two upserts racing once
 *   recorded a create each; the row's history then begins at the later one.)
 * - a `delete` that removed the row, that entry left out. A row created next
 *   by SQL has no `create` of its own.
 *
 * A soft delete is recorded as `delete` too, and ends nothing. No entry says
 * which one it was; what came next does: the row was in the trash when it was
 * restored, purged, or read just now (`life.inTrash`). A row found live after
 * a `delete` counts as another row.
 *
 * With neither mark (a row created by SQL, or before history was on), every
 * entry is the row's.
 *
 * In the order they were written: `updated_at` is strictly increasing per row
 * (`historyStampSql`). Entries of older versions can share an instant; then a
 * create counts as first and a delete as last, which can only leave entries out.
 */
function lifeEntryIds(tableName: string, id: string, life: RowLife): SQL {
    const field = life.softDeleteField;
    // Whether the row was in the trash right before the change an entry
    // records. A delete holds the row it found; an update, what its changed
    // fields held before, and the whole row before it in format 1.
    const wasInTrash = field === undefined ? sql`false` : sql`
        CASE action
            WHEN 'delete' THEN "values" ->> ${field}::text
            WHEN 'update' THEN CASE WHEN jsonb_exists(previous_values, ${field}::text) THEN previous_values ELSE "values" END ->> ${field}::text
        END IS NOT NULL`;
    const written = sql`updated_at, CASE action WHEN 'create' THEN 0 WHEN 'update' THEN 1 ELSE 2 END, id`;
    return sql`
        SELECT id FROM (
            SELECT id, action, begins, COUNT(*) FILTER (WHERE begins) OVER (ORDER BY place DESC) AS beginnings
            FROM (
                SELECT id, action, place,
                       action = 'create' OR (action = 'delete' AND NOT LEAD(was_in_trash, 1, ${life.inTrash}::boolean) OVER (ORDER BY place)) AS begins
                FROM (
                    SELECT id, action, ${wasInTrash} AS was_in_trash, ROW_NUMBER() OVER (ORDER BY ${written}) AS place
                    FROM cora.entity_history
                    WHERE table_name = ${tableName}
                      AND entity_id = ${id}
                ) AS written
            ) AS marked
        ) AS counted
        WHERE beginnings = 0 OR (beginnings = 1 AND begins AND action = 'create')
    `;
}

/**
 * What `previous` held in `fields`. A field it did not have is left out, so it
 * reads as absent before the change, as it was.
 */
function previousValuesOf(previous: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
    const kept: Record<string, unknown> = {};
    for (const field of fields) {
        if (Object.prototype.hasOwnProperty.call(previous, field)) kept[field] = previous[field];
    }
    return kept;
}

/**
 * Deep equality without JSON.stringify.
 * Handles primitives, arrays, Dates, and plain objects recursively.
 */
function deepEqual(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (a == null || b == null) return false;
    if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length) return false;
        return a.every((v, i) => deepEqual(v, b[i]));
    }
    if (typeof a === "object" && typeof b === "object") {
        const aObj = a as Record<string, unknown>;
        const bObj = b as Record<string, unknown>;
        const aKeys = Object.keys(aObj);
        const bKeys = Object.keys(bObj);
        if (aKeys.length !== bKeys.length) return false;
        return aKeys.every(k => deepEqual(aObj[k], bObj[k]));
    }
    return false;
}

/**
 * Shallow comparison to find top-level keys that changed between two objects.
 */
export function findChangedFields(
    oldValues: Record<string, unknown>,
    newValues: Record<string, unknown>
): string[] | null {
    const changed: string[] = [];
    const allKeys = new Set([
        ...Object.keys(oldValues),
        ...Object.keys(newValues)
    ]);

    for (const key of allKeys) {
        const oldVal = oldValues[key];
        const newVal = newValues[key];

        // Skip internal metadata
        if (key.startsWith("__")) continue;

        if (oldVal !== newVal) {
            // For objects/arrays, use structural comparison
            if (
                typeof oldVal === "object" && oldVal !== null &&
                typeof newVal === "object" && newVal !== null
            ) {
                if (!deepEqual(oldVal, newVal)) {
                    changed.push(key);
                }
            } else {
                changed.push(key);
            }
        }
    }

    return changed.length > 0 ? changed : null;
}
