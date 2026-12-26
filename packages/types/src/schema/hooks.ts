import type { CorabaseCallContext } from "../call_context";
import type { CorabaseServerClient } from "../controllers/client";
import type { GeneratedDatabase } from "../types/register";
import type { User } from "../users";
import type { RowStatus } from "../types/entities";
import type { QueryNarrowing, ReadOperation, ReadQuery } from "../types/read_query";
import type { TableDescriptor, TableHookFlags } from "./descriptor";

/** A row, keyed by column key. */
export type TableRow = Record<string, unknown>;

/**
 * The `context` a table hook receives. A table hook runs on the server, so
 * `context.client` is the server's own client, with everything it always has.
 *
 * @group Schema
 */
export type TableHookContext<USER extends User = User, DB = GeneratedDatabase> =
    Omit<CorabaseCallContext<USER, DB>, "client"> & {
        /**
         * The `corabase` singleton: functions, storage, email, and `dataAsAdmin`
         * when a hook needs an admin's reach on purpose. A hook's own queries go
         * through `context.data`, which acts as the caller.
         */
        client: CorabaseServerClient<DB>;
    };

/**
 * What every table hook receives.
 *
 * @group Schema
 */
export interface TableHookProps<USER extends User = User> {
    /** The table the hook runs for, as the server knows it. */
    table: TableDescriptor;
    /** The path the request addressed: the slug, or a nested path. */
    path: string;
    /**
     * The caller, and `context.data` scoped to them — typed from a registered
     * generated `Database` (`Register.database`). Not from `Register.tables`:
     * a schema's own hooks typed from that same schema is a cycle TypeScript
     * refuses.
     */
    context: TableHookContext<USER>;
}

/**
 * Props of `hooks.beforeQuery`: runs before every read, and may narrow it.
 *
 * @group Schema
 */
export interface TableBeforeQueryProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableHookProps<USER> {
    /** Which kind of read is about to run. */
    operation: ReadOperation;
    /** The query as the caller sent it. */
    query: ReadQuery<Row>;
}

/**
 * Props of `hooks.afterRead`: runs on every row leaving the server — REST,
 * realtime and MCP alike — and returns the row to serve.
 *
 * @group Schema
 */
export interface TableAfterReadProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableHookProps<USER> {
    /** The row as stored, after field-level access has been applied. */
    values: Row;
}

/**
 * Props of `hooks.beforeSave`: runs before a create or an update, and returns
 * the values to write.
 *
 * @group Schema
 */
export interface TableBeforeSaveProps<
    Row extends TableRow = TableRow,
    Insert extends TableRow = Row,
    USER extends User = User
> extends TableHookProps<USER> {
    /** The row's id. Absent on a create whose id the database generates. */
    id?: string | number;
    /** The values being written: all of them on a create, the changed ones on an update. */
    values: Partial<Insert>;
    /** The row as it was, on an update. */
    previousValues?: Partial<Row>;
    /** Whether the row is new, existing, or a copy. */
    status: RowStatus;
}

/**
 * Props of `hooks.afterSave`: runs after the row is written, inside the
 * write's transaction, before it commits. See {@link TableHooks}.
 *
 * @group Schema
 */
export interface TableAfterSaveProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableHookProps<USER> {
    id: string | number;
    /** The values that were written. */
    values: Partial<Row>;
    /** The row as it was, on an update. */
    previousValues?: Partial<Row>;
    status: RowStatus;
}

/**
 * Props of `hooks.afterSaveError`: runs when the write failed.
 *
 * @group Schema
 */
export interface TableAfterSaveErrorProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableHookProps<USER> {
    id?: string | number;
    values: Partial<Row>;
    previousValues?: Partial<Row>;
    status: RowStatus;
    /** What the write failed with. */
    error: unknown;
}

/**
 * Props of `hooks.beforeDelete` and `hooks.afterDelete`. Both run inside the
 * delete's transaction. See {@link TableHooks}.
 *
 * @group Schema
 */
export interface TableDeleteProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableHookProps<USER> {
    id: string | number;
    /** The row being deleted. */
    values: Row;
}

/**
 * What an after-commit hook is told about a write: everything but `context` is
 * plain JSON, the same data whether the hook runs in this process or is later
 * handed to another one.
 *
 * @group Schema
 */
export interface TableAfterCommitEvent<Row extends TableRow = TableRow> {
    /** The table written, as the server describes it on the wire. */
    table: TableDescriptor;
    /** The path the write addressed: the slug, or a nested path. */
    path: string;
    /**
     * What the write did. An upsert is reported as `"create"`, as history
     * records it: the write cannot tell which branch its statement took.
     */
    operation: "create" | "update" | "delete";
    /** The row's address. */
    id: string | number;
    /**
     * The row as stored after the write; on a delete, the row as it was
     * before it went. JSON values: a date is an ISO string, a `bigint` a
     * decimal string, as the REST API serves them.
     */
    values: Partial<Row>;
    /** The row as it was, on an update whose write read it first. Same JSON form as `values`. */
    previousValues?: Partial<Row>;
}

/**
 * The `context` an after-commit hook receives: the caller, rebuilt after the
 * commit. `context.data` acts as that caller (under their row-level security),
 * each call in a transaction of its own; the write's transaction is over.
 * There is no `driver`: nothing here is bound to the write, so the same
 * context can be rebuilt from the caller's identity anywhere.
 *
 * @group Schema
 */
export type TableAfterCommitContext<USER extends User = User> = Omit<TableHookContext<USER>, "driver">;

/**
 * Props of `hooks.afterCommit`: the write as JSON data, and the caller.
 *
 * @group Schema
 */
export interface TableAfterCommitProps<Row extends TableRow = TableRow, USER extends User = User>
    extends TableAfterCommitEvent<Row> {
    /** The caller, rebuilt after the commit. See {@link TableAfterCommitContext}. */
    context: TableAfterCommitContext<USER>;
}

/**
 * The server-side lifecycle hooks of a table.
 *
 * They run in the backend only, for every door into the table: REST, the SDK
 * (`corabase.data`, a hook's `context.data`), the realtime socket, MCP, batch
 * writes and the admin panel. Their code is never serialized: the wire says
 * which hooks exist (`TableDescriptor.hooks`), not what they do.
 *
 * ### Two tiers: in the transaction, and after the commit
 *
 * **In the transaction**: `beforeSave`, `afterSave`, `beforeDelete`,
 * `afterDelete`. Each runs inside the one transaction that carries the write,
 * and is awaited. So:
 *
 * - a throw in any of them undoes the write, `afterSave` and `afterDelete`
 *   included: the row is rolled back and the caller is answered
 *   `400 CALLBACK_REJECTED` with `details.stage` naming the hook;
 * - what they do through `context.data` acts as the caller on that same
 *   transaction, and commits or rolls back with the write — as do the jobs they
 *   enqueue, the history entry and the webhook deliveries the write records;
 * - while one runs it holds the transaction open: its locks and its pooled
 *   connection. Slow work, and anything that talks to a third party, belongs
 *   in a job enqueued here, or in `afterCommit`.
 *
 * `afterSaveError` runs when a save failed, after its transaction has ended,
 * so what it enqueues is not rolled back with the write; a throw in it is
 * logged and never replaces the failure the caller gets.
 *
 * **After the commit**: `afterCommit`. It runs only once the transaction that
 * held the write has committed — for a batch or a request that writes several
 * rows, once per write after the whole transaction, in write order — and not at
 * all when it rolls back. It cannot change or undo the write: a throw is logged
 * and the caller's response stays the success it was. Its props are plain JSON
 * plus a `context` rebuilt from the caller's identity
 * ({@link TableAfterCommitProps}), so it is the form of hook that can run outside
 * this process.
 *
 * `afterCommit` is best effort: it runs in this process after the commit, so a
 * crash between the commit and the hook loses the call. Work that must happen
 * belongs in a job enqueued from `afterSave` or `afterDelete`, which commits
 * with the write.
 *
 * `beforeQuery` and `afterRead` run around reads, in the read's own
 * transaction.
 *
 * @group Schema
 */
export interface TableHooks<
    Row extends TableRow = TableRow,
    Insert extends TableRow = Row,
    USER extends User = User
> {
    /** Narrow a read before it runs. Return a filter to AND into the query. */
    beforeQuery?(props: TableBeforeQueryProps<Row, USER>):
        QueryNarrowing<Row> | void | Promise<QueryNarrowing<Row> | void>;
    /** Shape a row on its way out: mask, redact, derive. Return the row to serve. */
    afterRead?(props: TableAfterReadProps<Row, USER>): TableRow | Promise<TableRow>;
    /** Validate or complete a write. Return the values to store; throw to refuse. */
    beforeSave?(props: TableBeforeSaveProps<Row, Insert, USER>): Partial<Insert> | Promise<Partial<Insert>>;
    /**
     * React to a write, inside its transaction, before it commits. Awaited; a
     * throw undoes the write. What it does through `context.data`, and the jobs
     * it enqueues, commit with the write or not at all.
     */
    afterSave?(props: TableAfterSaveProps<Row, USER>): void | Promise<void>;
    /** React to a failed write, after its transaction ended. A throw is logged, never answered. */
    afterSaveError?(props: TableAfterSaveErrorProps<Row, USER>): void | Promise<void>;
    /** Runs before a delete, inside its transaction. Return `false` or throw to refuse it. */
    beforeDelete?(props: TableDeleteProps<Row, USER>): boolean | void | Promise<boolean | void>;
    /**
     * React to a delete, inside its transaction, before it commits. Awaited; a
     * throw undoes the delete.
     */
    afterDelete?(props: TableDeleteProps<Row, USER>): void | Promise<void>;
    /**
     * React to a create, update or delete once its transaction has committed.
     * Never runs for a write that rolled back, cannot undo the write, and a
     * throw is logged without failing the caller's response. Best effort: a
     * crash between the commit and the hook loses the call, so durable work
     * goes in a job enqueued from `afterSave`.
     *
     * @example
     * afterCommit: async ({ operation, id, values, context }) => {
     *     if (operation === "create") await context.client.functions.invoke("welcome", { id, email: values.email });
     * }
     */
    afterCommit?(props: TableAfterCommitProps<Row, USER>): void | Promise<void>;
}

/**
 * Props of a column's `transform.beforeSave`.
 *
 * @group Schema
 */
export interface ColumnBeforeSaveProps<T = unknown, USER extends User = User> extends TableHookProps<USER> {
    /** The value being written to this column. */
    value: T;
    /** The value the column held, on an update. */
    previousValue: T | undefined;
    /** Every value being written. */
    values: TableRow;
    /** The row as it was, on an update. */
    previousValues?: TableRow;
    /** The row's id. Absent on a create whose id the database generates. */
    id?: string | number;
    /** Whether the row is new, existing, or a copy. */
    status: RowStatus;
}

/**
 * Props of a column's `transform.afterRead`.
 *
 * @group Schema
 */
export interface ColumnAfterReadProps<T = unknown, USER extends User = User> extends TableHookProps<USER> {
    /** The stored value of this column. */
    value: T;
    /** The row being read. */
    values: TableRow;
}

/**
 * Field-level hooks: `col.text().transform({ beforeSave, afterRead })`.
 *
 * @group Schema
 */
export interface ColumnTransform<T = unknown, USER extends User = User> {
    /** Returns the value to store. */
    beforeSave?(props: ColumnBeforeSaveProps<T, USER>): T | Promise<T>;
    /** Returns the value to serve. */
    afterRead?(props: ColumnAfterReadProps<T, USER>): T | Promise<T>;
}

/**
 * When a table hook runs, relative to the transaction of the operation it is
 * attached to.
 *
 * - `"read"`: around a read, in the read's transaction.
 * - `"in-transaction"`: inside a write's transaction, awaited; a throw undoes
 *   the write.
 * - `"after-write"`: once a failed write's transaction has ended (`afterSaveError`).
 * - `"after-commit"`: once a write's transaction has committed, on JSON props;
 *   a throw is logged and changes nothing.
 *
 * @group Schema
 */
export type TableHookTier = "read" | "in-transaction" | "after-write" | "after-commit";

/**
 * The tier of every table hook, by name: what a reader of
 * {@link TableHookFlags} needs to tell the hooks that tie a table to the
 * process holding its transactions (`"read"`, `"in-transaction"`,
 * `"after-write"`) from the ones that could run elsewhere (`"after-commit"`).
 *
 * @group Schema
 */
export const TABLE_HOOK_TIERS: Readonly<Record<keyof TableHookFlags, TableHookTier>> = {
    beforeQuery: "read",
    afterRead: "read",
    beforeSave: "in-transaction",
    afterSave: "in-transaction",
    afterSaveError: "after-write",
    beforeDelete: "in-transaction",
    afterDelete: "in-transaction",
    afterCommit: "after-commit"
};
