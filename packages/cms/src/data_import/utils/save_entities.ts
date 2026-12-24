import type { CollectionConfig, TableAccessor, AdminRow } from "@corabase/cms-types";
import { getPrimaryKeys } from "@corabase/cms-types";
import { idOfRow } from "@corabase/app";
import { findEntitiesByIds } from "../../util/find_entities_by_ids";
import { mergeDeep } from "@corabase/utils";
import { changedValues } from "./changed_values";

/**
 * The reads and writes an import makes through a collection accessor. A
 * `CorabaseData` accessor is one, and so is any source that can find rows by id
 * and create and update them.
 */
export type ImportAccessor = Pick<TableAccessor, "find" | "findById" | "create" | "update" | "createMany" | "updateMany">;

/**
 * Rows written per request, and per transaction where the data source has one.
 *
 * It was 25, which made a 10,000-row import 400 sequential round trips. The
 * server takes up to 1,000 rows per `POST /bulk`; 500 keeps a failed batch's
 * rollback small enough to retry, and the byte cap below bounds the body.
 */
export const IMPORT_BATCH_SIZE = 500;

/**
 * The most JSON one batch carries, in UTF-8 bytes. ~1 MB: a tenth of the
 * server's default body limit (10 MB, `maxBodySize`), and under the 1 MiB a
 * reverse proxy commonly allows by default (nginx's `client_max_body_size`),
 * so wide rows shrink the batch instead of failing it with a 413. A row larger
 * than this still goes, alone.
 */
export const IMPORT_BATCH_MAX_BYTES = 1_000_000;

/**
 * An import failure that says where it stopped.
 *
 * "Error saving data / null value in column "sku" violates not-null constraint"
 * on a ten-thousand-row import named no row, and the Retry button restarted at
 * zero — where the rows already written now conflicted, so it could never
 * succeed. Both halves of that are what this carries.
 */
export interface ImportSaveError extends Error {
    /** Rows written and confirmed before the failure. Where a retry resumes. */
    committed: number;
    /** Index of the first row that was not written, 0-based. */
    failedFrom: number;
    /** Index after the last row of the batch that was not written. */
    failedTo: number;
    /**
     * Index of the row the server named as the cause, 0-based, when it named
     * one (`Row 37: …` — every server message about one row of a bulk write
     * starts that way, counted within the batch). The message is rewritten to
     * name it the way the file does: from 1, counted from the first row.
     */
    failedRow?: number;
}

/**
 * The rows of an import into a table keyed on several columns. The file's `id`
 * is those columns joined, for whoever reads it: the table has no such column,
 * and a row that carried it was refused. What a row is stored under is in its
 * key columns. A file without them still names a stored row by its `id`, and
 * so does one whose key is a relation, which is no text to join.
 */
function rowsByTheirKeys(rows: Partial<AdminRow<any>>[], collection: CollectionConfig): Partial<AdminRow<any>>[] {
    const keys = getPrimaryKeys(collection);
    return rows.map(row => {
        const values: Record<string, unknown> = { ...row.values };
        const joinable = keys.every(key => typeof values[key] !== "object" || values[key] instanceof Date);
        return { ...row, id: (joinable ? idOfRow(values, collection) : undefined) ?? row.id };
    });
}

/** Creates for such a table, without the joined id. */
function withoutId(row: Partial<AdminRow<any>>): Partial<AdminRow<any>> {
    return { ...row, id: undefined };
}

/** The row with the default values chosen for the import where the file says nothing. */
export function withImportDefaults<R extends Partial<AdminRow<any>>>(row: R, defaultValues: Record<string, unknown> | undefined): R {
    if (!defaultValues || Object.keys(defaultValues).length === 0) return row;
    return { ...row, values: mergeDeep(defaultValues, row.values ?? {}) };
}

/** The row a bulk write takes: the values, with the chosen id as a column. */
function toBulkRow(entity: Partial<AdminRow<any>>): Record<string, unknown> {
    const values = { ...(entity.values ?? {}) } as Record<string, unknown>;
    if (entity.id !== undefined && entity.id !== null && entity.id !== "") {
        // Exactly what single-row `create(values, id)` puts on the wire.
        values.id = entity.id;
    }
    return values;
}

function isBulkUnsupported(error: unknown): boolean {
    if ((error as { code?: string })?.code === "BULK_UNSUPPORTED") return true;
    const message = (error as Error)?.message ?? "";
    return /bulk writes are not supported|does not support bulk/i.test(message);
}

/** The body was refused for its size: a proxy's or the server's 413, or too many rows. */
function isTooLarge(error: unknown): boolean {
    const status = (error as { status?: number; statusCode?: number })?.status
        ?? (error as { statusCode?: number })?.statusCode;
    if (status === 413) return true;
    const code = (error as { code?: string })?.code;
    return code === "PAYLOAD_TOO_LARGE" || code === "BULK_TOO_LARGE";
}

/** The length of a string in UTF-8 bytes, which is what a body limit counts. */
function utf8Length(text: string): number {
    let bytes = 0;
    for (let i = 0; i < text.length; i++) {
        const code = text.charCodeAt(i);
        if (code < 0x80) bytes += 1;
        else if (code < 0x800) bytes += 2;
        else if (code >= 0xD800 && code <= 0xDBFF) {
            bytes += 4;
            i++;
        } else bytes += 3;
    }
    return bytes;
}

/** `{"rows":[`, `],"upsert":true}` and some slack. */
const BULK_ENVELOPE_BYTES = 64;

/**
 * Where the batch starting at `start` ends: at `maxRows` rows, or before the
 * row that would take the body past `maxBytes` — never before one row.
 */
function batchEnd(data: Partial<AdminRow<any>>[], start: number, maxRows: number, maxBytes: number): number {
    let bytes = BULK_ENVELOPE_BYTES;
    let end = start;
    while (end < data.length && end - start < maxRows) {
        const rowBytes = utf8Length(JSON.stringify(toBulkRow(data[end]))) + 1;
        if (end > start && bytes + rowBytes > maxBytes) break;
        bytes += rowBytes;
        end++;
    }
    return end;
}

/**
 * The row a server message names, counted within the batch, and the message
 * with that row counted the way the user's file counts it.
 */
function locateFailedRow(error: unknown, start: number): { row: number, message: string } | undefined {
    const message = (error as Error)?.message;
    if (typeof message !== "string") return undefined;
    const match = /^Row (\d+)(?: of \d+)?/.exec(message);
    if (!match) return undefined;
    const row = start + Number(match[1]);
    return { row, message: `Row ${row + 1}` + message.slice(match[0].length) };
}

function isConflict(error: unknown): boolean {
    const status = (error as { status?: number; statusCode?: number })?.status
        ?? (error as { statusCode?: number })?.statusCode;
    if (status === 409) return true;
    const code = (error as { code?: string })?.code;
    return code === "CONFLICT" || code === "23505";
}

/**
 * Whether the collection's rows are the users, read the way the server reads it
 * (`collection.auth`, `true` or `{ enabled: true }`).
 *
 * The server refuses an upsert there: a create hashes the password and runs
 * `onCreateUser`, an update may not demote the last administrator, and an
 * upsert decides between the two too late to follow either rule.
 */
function isAuthCollection(collection: CollectionConfig | undefined): boolean {
    const auth = collection?.auth;
    return auth === true || (!!auth && typeof auth === "object" && auth.enabled === true);
}

/**
 * The row a user creation takes. A row that carries a `password` asks the
 * server to waive its password policy (`skipPasswordPolicy`): the accounts in
 * an import had their passwords set under another system's rules. The server
 * honours it only for an administrator.
 */
function toUserCreationRow(entity: Partial<AdminRow<any>>): Record<string, unknown> {
    const row = toBulkRow(entity);
    return typeof row.password === "string" && row.password !== "" ? { ...row, skipPasswordPolicy: true } : row;
}

/** What an import writes to, for a batch: the collection, and the columns that carry a part of a map. */
interface ImportTarget {
    collection: CollectionConfig;
    /** Its rows are keyed on several columns: see {@link rowsByTheirKeys}. */
    compositeKey: boolean;
    splitColumns: readonly string[];
}

/** A row of a batch: an update of a stored row, with what it changes there, or a new one. */
interface ImportRow {
    entity: Partial<AdminRow<any>>;
    /** Its index in the batch. */
    index: number;
    /** For an update: the values it changes, which may be none. */
    changes?: Record<string, unknown>;
    /** A new row the file has named before: the first one brought the default values. */
    repeated?: boolean;
}

/** Each row of a batch, read against what is stored under its id. */
async function readBatch(accessor: ImportAccessor, batch: Partial<AdminRow<any>>[], target: ImportTarget): Promise<ImportRow[]> {
    const ids = batch.map(entity => entity.id).filter((id): id is string | number => id !== undefined && id !== null && id !== "");
    const stored = new Map([...await findEntitiesByIds(accessor, target.collection, ids)].map(([id, row]) => [id, row.values]));
    const created = new Set<string>();
    return batch.map((entity, index) => {
        const id = String(entity.id);
        const before = entity.id === undefined || entity.id === null ? undefined : stored.get(id);
        if (!before) {
            const repeated = created.has(id);
            if (entity.id !== undefined && entity.id !== null && entity.id !== "") created.add(id);
            return { entity, index, repeated };
        }
        const changes = changedValues(before, entity.values ?? {}, target.collection.properties ?? {}, target.splitColumns);
        // A file may name a row twice: the later one is read against the earlier.
        stored.set(id, { ...before, ...changes });
        return { entity, index, changes };
    });
}

/** Runs a bulk write of some rows of a batch; "Row 1" of the rows sent is "Row <n>" of the batch. */
async function writeRows(rows: ImportRow[], write: () => Promise<unknown>): Promise<void> {
    try {
        await write();
    } catch (e) {
        const message = (e as Error)?.message;
        const match = typeof message === "string" ? /^Row (\d+)/.exec(message) : null;
        if (match && rows[Number(match[1])]) {
            (e as Error).message = `Row ${rows[Number(match[1])].index}` + message.slice(match[0].length);
        }
        throw e;
    }
}

/**
 * Write one batch, all-or-nothing wherever the data source can.
 *
 * A row whose id is stored is an update of what it changes there: the columns
 * the file does not carry keep their values, and so does what the file shows as
 * it is stored. The rest are created, where a new row needs every required
 * column: as an upsert, or on the users collection, which takes none, as a
 * plain create the server runs through user creation. There a stored id among
 * them is a conflict, never an overwrite of a user's password.
 *
 * A batch that has both is two transactions. A refused create leaves the
 * updates before it written, and a retry finds nothing left to change in them.
 *
 * The import's default values fill new rows only: a stored one keeps what the
 * file does not say.
 *
 * Without the collection nothing says what is stored, and every row is an upsert.
 */
async function writeBatch(accessor: ImportAccessor,
    batch: Partial<AdminRow<any>>[],
    bulkUnsupported: { current: boolean },
    written: { count: number },
    target: ImportTarget | undefined,
    defaultValues: Record<string, unknown> | undefined): Promise<void> {

    const rows: ImportRow[] = target
        ? await readBatch(accessor, batch, target)
        : batch.map((entity, index) => ({ entity, index }));
    const usersCollection = isAuthCollection(target?.collection);
    const updates = rows.filter(({ changes }) => changes && Object.keys(changes).length > 0);
    const asCreated = ({ entity, repeated }: ImportRow) => repeated ? entity : withImportDefaults(entity, defaultValues);
    const creates = rows.filter(({ changes }) => !changes)
        .map(row => ({ ...row, entity: target?.compositeKey ? withoutId(asCreated(row)) : asCreated(row) }));

    if (accessor.createMany && !bulkUnsupported.current) {
        const createMany = accessor.createMany.bind(accessor);
        try {
            if (updates.length > 0) {
                const { updateMany } = accessor;
                if (updateMany) {
                    await writeRows(updates, () => updateMany.call(accessor,
                        updates.map(({ entity, changes }) => ({ id: entity.id as string | number, data: changes ?? {} }))));
                } else {
                    for (const { entity, changes } of updates) await accessor.update(entity.id as string | number, changes ?? {});
                }
            }
            if (creates.length > 0) {
                await writeRows(creates, () => usersCollection
                    ? createMany(creates.map(({ entity }) => toUserCreationRow(entity)))
                    : createMany(creates.map(({ entity }) => toBulkRow(entity)), { upsert: true }));
            }
            written.count = batch.length;
            return;
        } catch (e) {
            if (!isBulkUnsupported(e)) throw e;
            // A data source without bulk writes: remember it, so the failed
            // round trip is not paid again on every later batch.
            bulkUnsupported.current = true;
        }
    }

    // Sequential, not `Promise.all`: a rejected write does not cancel its
    // siblings, so a parallel batch commits an indeterminate subset of itself
    // and nobody can say which rows landed.
    for (const row of rows) {
        const { entity, changes } = row;
        if (changes) {
            if (Object.keys(changes).length > 0) await accessor.update(entity.id as string | number, changes);
            written.count++;
            continue;
        }
        try {
            const created = asCreated(row).values;
            const values = usersCollection
                ? toUserCreationRow({ values: created })
                : created ?? {};
            await accessor.create(values, target?.compositeKey ? undefined : entity.id);
        } catch (e) {
            // Without `/bulk` there is no upsert, so the preview's promise is
            // honoured the only way left: a row that collided on an id the user
            // supplied is overwritten. A row with no id had nothing to collide
            // on, and every other failure is still a failure.
            if (entity.id === undefined || !isConflict(e)) throw e;
            await accessor.update(entity.id, entity.values ?? {});
        }
        written.count++;
    }
}

/**
 * Write imported entities in batches, reporting what was committed.
 *
 * Resumable on purpose: a failure at row 4 000 leaves rows 1–3 999 in the table
 * whatever this does, so the only useful thing to report is where to carry on
 * from. `offset` is that point — the Retry button passes back the `committed`
 * count of the error it is retrying, instead of starting from zero and
 * conflicting on every row that already exists.
 *
 * @throws {ImportSaveError} naming the rows that were not written.
 */
export async function saveImportedRows(dataClient: { table(slug: string): ImportAccessor },
    path: string,
    data: Partial<AdminRow<any>>[],
    {
        offset = 0,
        batchSize = IMPORT_BATCH_SIZE,
        maxBatchBytes = IMPORT_BATCH_MAX_BYTES,
        onBatchCommitted = () => undefined,
        bulkUnsupported = { current: false },
        collection,
        defaultValues,
        splitColumns = [],
        shouldStop = () => false
    }: {
        offset?: number;
        batchSize?: number;
        /** See {@link IMPORT_BATCH_MAX_BYTES}. */
        maxBatchBytes?: number;
        onBatchCommitted?: (rowsWritten: number) => void;
        bulkUnsupported?: { current: boolean };
        /**
         * The collection written to. With it, a row whose id is stored is
         * written as an update of what it changes there.
         */
        collection?: CollectionConfig;
        /** What a new row gets where the file says nothing. */
        defaultValues?: Record<string, unknown>;
        /**
         * The property paths the file fills a map through, key by key
         * (`address.city`). The stored map keeps its other keys.
         */
        splitColumns?: readonly string[];
        /** Asked before each batch: the import was cancelled, and sends no more. */
        shouldStop?: () => boolean;
    } = {}): Promise<void> {

    console.debug("Saving imported data", offset, batchSize);

    const accessor = dataClient.table(path);
    const compositeKey = collection !== undefined && getPrimaryKeys(collection).length > 1;
    if (compositeKey) data = rowsByTheirKeys(data, collection);

    // Lowered for the rest of the import when a batch is refused for its
    // size — a server or proxy configured below the byte cap — so an import
    // that worked in small batches does not fail in large ones.
    let maxRows = Math.max(1, batchSize);
    let start = offset;
    while (start < data.length) {
        if (shouldStop()) return;
        const batch = data.slice(start, batchEnd(data, start, maxRows, maxBatchBytes));
        const written = { count: 0 };
        try {
            await writeBatch(accessor, batch, bulkUnsupported, written, collection && { collection, compositeKey, splitColumns }, defaultValues);
        } catch (e) {
            if (written.count === 0 && batch.length > 1 && isTooLarge(e)) {
                maxRows = Math.max(1, Math.floor(batch.length / 2));
                continue;
            }
            const located = locateFailedRow(e, start + written.count);
            throw Object.assign(e as Error, {
                committed: start + written.count,
                failedFrom: start + written.count,
                failedTo: start + batch.length,
                ...(located ? { failedRow: located.row, message: located.message } : {})
            }) as ImportSaveError;
        }
        start += batch.length;
        onBatchCommitted(start);
    }

    onBatchCommitted(data.length);
}
