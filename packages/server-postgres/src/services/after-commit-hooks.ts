/**
 * A table's `afterCommit` hooks: when they run, and what they are handed.
 *
 * The other write hooks run inside the write's transaction (see
 * `TableHooks`). These run once that transaction has committed, never when it
 * rolls back, and a throw is logged rather than answered. Their props are JSON
 * data plus a context rebuilt from the caller, so nothing they receive is bound
 * to this process: the write's transaction is over, and there is no driver.
 *
 * Where a write's hook waits, in order of precedence:
 *
 * 1. the {@link AfterCommitQueue} of the batch transaction the driver is bound
 *    to (`inBatchTransaction`), which hands it on when that transaction ends:
 *    to the enclosing one when it was a savepoint, or runs it once it was the
 *    outermost and committed;
 * 2. the request's write transaction (`WriteTransactionScope.afterCommitted`),
 *    which runs it after its COMMIT, with the caller's context;
 * 3. neither: the write was its own transaction and has already committed, so
 *    the driver runs it as the write's last step.
 *
 * Best effort, in-process: a crash between the commit and the hook loses the
 * call. Durable work is a job enqueued inside the transaction.
 *
 * @module
 */
import { logger } from "@corabase/server";
import type {
    CorabaseCallContext,
    TableAfterCommitContext,
    TableAfterCommitEvent,
    TableAfterCommitProps,
    TableRow
} from "@corabase/types";
import { hasRowHook, requireHookTable, type TableHookSet } from "./table-hooks";
import { runUnderFrame, type WriteFrame } from "./write-depth";
import { currentWriteScope } from "./write-transaction-scope";

/** One write's `afterCommit` hooks, ready to run with the caller's context. */
export type AfterCommitTask = (context: CorabaseCallContext) => Promise<void>;

/** The `afterCommit` hooks a transaction's writes queued, in write order. */
export class AfterCommitQueue {
    private readonly tasks: AfterCommitTask[] = [];

    add(task: AfterCommitTask): void {
        this.tasks.push(task);
    }

    /** Take every task queued so far, leaving the queue empty. */
    drain(): AfterCommitTask[] {
        return this.tasks.splice(0);
    }
}

/** What a write tells its `afterCommit` hooks. */
export interface AfterCommitWrite {
    path: string;
    operation: TableAfterCommitEvent["operation"];
    id: string | number;
    values: TableRow;
    previousValues?: TableRow;
}

/** Whether `afterCommit` runs for this table, global or the table's. */
export function hasAfterCommit(set: TableHookSet): boolean {
    return hasRowHook(set, "afterCommit");
}

/**
 * A value as JSON carries it: what `JSON.stringify` makes of it, read back.
 * A `bigint`, which `JSON.stringify` refuses, becomes its decimal string.
 */
export function toJsonData<T>(value: T): T {
    if (value === undefined) return value;
    const text = JSON.stringify(value, (_key, item: unknown) => typeof item === "bigint" ? item.toString() : item);
    const parsed: T = JSON.parse(text);
    return parsed;
}

/**
 * The caller's context without what is bound to this process: the driver.
 * `client` stays a getter, so a hook that never reaches for it does not need
 * one (the server's client is attached at boot, and a driver built outside it
 * has none).
 */
export function afterCommitContext(context: CorabaseCallContext): TableAfterCommitContext {
    return {
        get client() {
            return context.client;
        },
        data: context.data,
        storageSource: context.storageSource,
        ...(context.user !== undefined ? { user: context.user } : {}),
        ...(context.credential !== undefined ? { credential: context.credential } : {})
    };
}

/**
 * The task that runs a write's `afterCommit` hooks — global, then the
 * table's — or `undefined` when the table has none. The event is taken now,
 * as JSON, so nothing that happens to the row objects later reaches it. Each
 * tier is guarded: a throw is logged, and the next still runs.
 */
export function afterCommitTask(set: TableHookSet, write: AfterCommitWrite, frame: WriteFrame | undefined): AfterCommitTask | undefined {
    if (!hasAfterCommit(set)) return undefined;
    const event: TableAfterCommitEvent = {
        table: requireHookTable(set, write.path),
        path: write.path,
        operation: write.operation,
        id: write.id,
        values: toJsonData(write.values),
        ...(write.previousValues !== undefined ? { previousValues: toJsonData(write.previousValues) } : {})
    };
    const tiers = [["global", set.global], ["table", set.own]] as const;
    return async (context) => {
        const props: TableAfterCommitProps = { ...event, context: afterCommitContext(context) };
        for (const [tier, hooks] of tiers) {
            const hook = hooks?.afterCommit;
            if (!hook) continue;
            try {
                await runUnderFrame(frame, "afterCommit", async () => { await hook.call(hooks, props); });
            } catch (error) {
                logger.error(
                    `[${write.operation}] The ${tier} afterCommit hook for "${write.path}" threw; the write had already committed`,
                    { error }
                );
            }
        }
    };
}

/**
 * Queue `task` behind the transaction that holds its write: the batch's
 * `queue` when there is one, else — when the write ran on a transaction
 * handle — the request's write transaction. Answers the task back when
 * neither holds the write: it ran on the pool, in a transaction of its own
 * that has committed, and the caller runs the task once its own work on the
 * write is done.
 */
export function deferAfterCommit(
    task: AfterCommitTask | undefined,
    queue: AfterCommitQueue | undefined,
    onTransactionHandle: boolean
): AfterCommitTask | undefined {
    if (!task) return undefined;
    if (queue) {
        queue.add(task);
        return undefined;
    }
    const scope = onTransactionHandle ? currentWriteScope() : undefined;
    if (scope) {
        scope.afterCommitted(task);
        return undefined;
    }
    return task;
}

/** Run tasks whose transaction committed, in order. Each task guards its own hooks. */
export async function runAfterCommitTasks(tasks: readonly AfterCommitTask[], context: CorabaseCallContext): Promise<void> {
    for (const task of tasks) {
        try {
            await task(context);
        } catch (error) {
            logger.error("[transaction] An after-commit hook threw; the write had already committed", { error });
        }
    }
}
