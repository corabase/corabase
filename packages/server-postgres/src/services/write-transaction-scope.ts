import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { ApiError, logger, type AmbientTransaction } from "@corabase/server";
import type { TableHookContext, DataDriver } from "@corabase/types";
import type { DrizzleClient } from "../interfaces";
import { databaseStateRefusal, extractPgError } from "../utils/pg-error-utils";
import { currentWriteFrame, type WriteFrame } from "./write-depth";

type RunSql = (sqlText: string, params?: unknown[]) => Promise<Record<string, unknown>[]>;

/**
 * The write transaction a request is running inside, published to whatever
 * the request's callbacks call into.
 *
 * `AuthenticatedPostgresBackendDriver.withTransaction` opens one of these for
 * every read-write transaction. A collection callback runs inside that
 * transaction, and what it hands off — a job, a queue message, a topic event,
 * a history entry — has to commit with the write or not at all. Those are
 * written by code that is not handed the transaction (the job store lives in
 * `@corabase/server` and knows no driver), so the transaction is found here
 * instead: through `AsyncLocalStorage`, and through the resolver
 * `@corabase/server` reads.
 *
 * Only write transactions. A read opens its own `READ ONLY` transaction, where
 * an insert would fail with 25006, and nothing a read does is undone by
 * anything — so inside a read the scope is explicitly empty and a queued job
 * commits on its own, as it always did.
 */
export class WriteTransactionScope implements AmbientTransaction {
    private run?: RunSql;
    private open = true;
    private readonly inflight = new Set<Promise<unknown>>();
    private readonly commitHooks: Array<() => void> = [];
    /** The first tracked statement that failed, whether or not its caller caught it. */
    private failure?: unknown;
    private readonly settledHooks: Array<(context: TableHookContext) => Promise<void>> = [];
    private readonly committedHooks: Array<(context: TableHookContext) => Promise<void>> = [];
    /** Whether application code (a hook) has run on this transaction. See {@link noteApplicationCode}. */
    private applicationCodeRan = false;
    /**
     * Whether SQL of the application's own ran on this transaction: it may
     * have written the rows the transaction's writes name, so what those say
     * of their rows is no longer all that happened to them.
     */
    rawSqlRan = false;
    private settledContext?: TableHookContext;

    constructor(
        /** The driver this is a transaction of, by which `@corabase/server` knows which database it is on. */
        readonly driver?: DataDriver
    ) {}

    /** The transaction handle, for statements in this package that are already written against drizzle. */
    tx?: DrizzleClient;

    /** Attach the transaction, once it has begun. */
    bind(tx: DrizzleClient, run: RunSql): void {
        this.tx = tx;
        this.run = run;
    }

    /** Bound, and not yet committing. */
    get active(): boolean {
        return this.open && this.run !== undefined;
    }

    exec(sqlText: string, params?: unknown[]): Promise<Record<string, unknown>[]> {
        if (!this.active) {
            return Promise.reject(new Error("This write's transaction is no longer open to new statements."));
        }
        // Not between a sibling write's savepoint and its rollback, which
        // would undo this statement with it.
        return this.track(oneAtATime("a statement of `@corabase/server` (a job, a queue message)", () => this.active
            ? this.run!(sqlText, params)
            : Promise.reject(new Error("This write's transaction is no longer open to new statements."))));
    }

    /**
     * Count a statement as part of the transaction, so the commit waits for it.
     * A callback that queues work without awaiting it has still asked for that
     * work to be part of the write.
     *
     * Settled into a native promise first, and only that one is handed back:
     * drizzle's query builders re-run their statement on every `.then()`, so
     * observing one here and awaiting it at the call site would insert twice.
     */
    track<T>(statement: PromiseLike<T>): Promise<T> {
        const settled = Promise.resolve(statement);
        this.inflight.add(settled);
        const done = () => { this.inflight.delete(settled); };
        settled.then(done, (error: unknown) => {
            this.failure ??= error;
            done();
        });
        return settled;
    }

    afterCommit(fn: () => void): void {
        this.commitHooks.push(fn);
    }

    /**
     * What waits for the commit so far, taken as a savepoint opens. Calling the
     * result drops everything queued since: the savepoint rolled back, so the
     * webhooks and job wake-ups of its rows are about rows that never existed,
     * though the transaction around it may still commit. What waits for the
     * transaction to be *over* ({@link afterSettled}) is kept: a failure hook
     * runs whichever way it went.
     */
    markCommitHooks(): () => void {
        const commit = this.commitHooks.length;
        const committed = this.committedHooks.length;
        return () => {
            this.commitHooks.length = Math.min(this.commitHooks.length, commit);
            this.committedHooks.length = Math.min(this.committedHooks.length, committed);
        };
    }

    /**
     * Wait for every tracked statement, then close to new ones — called as the
     * last thing inside the transaction, before its commit. A statement that
     * arrives after this cannot be part of the write, so it runs on its own
     * connection, as if outside any write.
     */
    async settle(): Promise<void> {
        while (this.inflight.size > 0) {
            await Promise.allSettled([...this.inflight]);
        }
        this.open = false;
    }

    /**
     * Refuse to commit a transaction a failed statement has aborted.
     *
     * Once any statement fails, Postgres aborts the whole transaction, and
     * catching the error in JavaScript does not undo that. The COMMIT that
     * follows is answered with the tag `ROLLBACK` and no error, so the driver
     * resolves it: the write reported success — 200, webhooks, realtime,
     * the idempotency record — while nothing was stored. A callback that
     * wrapped a lookup or a job enqueue in `try/catch` was enough.
     *
     * So one statement is asked of the transaction before its commit. On an
     * aborted one it fails with `25P02`, and the write is refused and rolled
     * back instead. A `context.data` create, update or delete that failed is
     * not caught by this: each runs in a savepoint, hooks included, is undone
     * on its own, and leaves the transaction usable — which is what makes
     * catching one safe.
     */
    async assertCommittable(): Promise<void> {
        if (!this.tx) return;
        // Only application code can catch a failed statement and carry on:
        // the framework's own catches rethrow anything that reached the
        // database. With no hook run and no tracked statement failed, the
        // transaction cannot be aborted, and asking it costs a round trip on
        // every write for nothing.
        if (!this.applicationCodeRan && this.failure === undefined) return;
        try {
            await this.tx.execute(sql`SELECT 1`);
        } catch (error) {
            if (extractPgError(error)?.code !== "25P02") throw error;
            logger.error(
                "[transaction] A statement on this write's transaction failed and its error was caught; the write was rolled back",
                { error: this.failure ?? error }
            );
            // Not something a hook did: the database could not take the statement.
            if (databaseStateRefusal(this.failure)) throw this.failure;
            const refusal = new ApiError(
                500,
                "TRANSACTION_ABORTED",
                "A statement on this write's transaction failed and its error was caught. That aborts the " +
                "transaction in Postgres, so the write was rolled back and nothing was stored. Only a " +
                "`context.data` create, update or delete that failed is undone on its own and may " +
                "be caught; any other failed statement — a read, a job enqueue — has to be let through."
            );
            refusal.cause = this.failure ?? error;
            throw refusal;
        }
    }

    /**
     * Application code — a global or table hook, a column `.transform()`, a
     * `beforeQuery` — is about to run on this transaction, so it may catch a
     * failed statement and leave the transaction aborted: the commit then has
     * to ask ({@link assertCommittable}).
     */
    noteApplicationCode(): void {
        this.applicationCodeRan = true;
    }

    /**
     * What a hook deferred with {@link afterSettled} is handed as `context`:
     * the same caller, on a driver where every call is a transaction of its
     * own. The write's transaction is gone by the time the hook runs, so a
     * context bound to it would be bound to a connection back in the pool.
     */
    setSettledContext(context: TableHookContext): void {
        this.settledContext = context;
    }

    /**
     * Run `fn` once this write's transaction is over, whichever way it went,
     * outside it — for what a failure hook hands off (a job, a queue message,
     * a webhook), which must not ride the transaction the failure rolls back.
     * `false` when this scope has no context to hand it; the caller runs it
     * itself then.
     */
    afterSettled(fn: (context: TableHookContext) => Promise<void>): boolean {
        if (!this.settledContext) return false;
        this.settledHooks.push(fn);
        return true;
    }

    /**
     * Run `fn` once this write's transaction has COMMITTED, outside it, with
     * the same context {@link afterSettled} hands out — for a table's
     * `afterCommit` hooks. Dropped when the transaction rolls back. The caller
     * guards its own errors; one that escapes is logged.
     */
    afterCommitted(fn: (context: TableHookContext) => Promise<void>): void {
        this.committedHooks.push(fn);
    }

    /**
     * The transaction committed: run what {@link afterCommitted} queued, in
     * the order it was queued, outside any write.
     */
    async runCommitted(): Promise<void> {
        const hooks = this.committedHooks.splice(0);
        if (hooks.length === 0) return;
        const context = this.settledContext;
        if (!context) {
            logger.error(`[transaction] ${hooks.length} after-commit hook(s) had no caller context to run with and were skipped`);
            return;
        }
        for (const hook of hooks) {
            try {
                await storage.run(undefined, () => hook(context));
            } catch (error) {
                logger.error("[transaction] An after-commit hook threw; the write had already committed", { error });
            }
        }
    }

    /** The transaction rolled back: what waited for a commit never runs. */
    discardCommitted(): void {
        this.committedHooks.length = 0;
    }

    /** The transaction committed or rolled back: run what was waiting for either. */
    async settled(): Promise<void> {
        const context = this.settledContext;
        if (!context) return;
        for (const hook of this.settledHooks.splice(0)) {
            try {
                await storage.run(undefined, () => hook(context));
            } catch (error) {
                logger.error("[transaction] A hook deferred to the end of the write threw", { error });
            }
        }
    }

    /**
     * The transaction is over, whichever way it went. Nothing may reach it now:
     * its client is back in the pool, and a callback's detached promise still
     * carries this scope in its async context.
     */
    close(): void {
        this.open = false;
    }

    /** The transaction committed: run what was waiting for that, outside any write. */
    committed(): void {
        for (const hook of this.commitHooks.splice(0)) {
            try {
                storage.run(undefined, hook);
            } catch (error) {
                logger.error("[transaction] An after-commit hook threw; the write had already committed", { error });
            }
        }
    }
}

/**
 * On `globalThis`, like the singleton, so two copies of this package share one
 * store: the copy that opened a transaction and the copy whose code asks for it
 * are not guaranteed to be the same.
 */
const STORAGE_SLOT = Symbol.for("corabase.postgres.writeTransactionScope");
const storage: AsyncLocalStorage<WriteTransactionScope | undefined> =
    ((globalThis as Record<symbol, unknown>)[STORAGE_SLOT] ??=
        new AsyncLocalStorage<WriteTransactionScope | undefined>()) as AsyncLocalStorage<WriteTransactionScope | undefined>;

/**
 * How long a write waits its turn behind another while no write begins or ends
 * in the transaction. A hook of the one ahead may be waiting for this very
 * write, and nothing says so: an `await` leaves no trace of what it waits on.
 * Twice the default statement timeout, so no single statement gets here.
 */
export const QUIET_WRITE_LIMIT_MS = 60_000;

/**
 * One level of a write transaction: the transaction itself, or a savepoint
 * opened in it for a write a hook started.
 *
 * Savepoints on one connection nest, they do not run side by side: rolling
 * one back undoes every statement sent since, whoever sent it. A hook may
 * start several writes at once (`Promise.all`), so the writes started at one
 * level take turns, and a level ends only when the last of them has.
 */
class SavepointLevel {
    /** The last turn taken, while it has not ended. */
    private tail: Promise<void> | undefined;
    /** The write whose turn it is. */
    private running: string | undefined;

    constructor(
        readonly scope: WriteTransactionScope,
        /** The write this level was opened in: `undefined` for one a caller started. */
        readonly openedIn: WriteFrame | undefined
    ) {}

    /**
     * Run `work` once every turn before it has ended — at once when none is
     * running. `write` names it, for the refusal of a turn that never comes.
     */
    takeTurn<T>(write: string, work: () => Promise<T>): Promise<T> {
        const before = this.tail;
        const start = async () => {
            this.running = write;
            return work();
        };
        const turn = before ? this.turnAfter(before, write).then(start) : start();
        // A refused turn ends at once, and the one it waited behind has not.
        const ended: Promise<void> = Promise.allSettled([before, turn]).then(() => {
            const progress = currentWriteFrame()?.progress;
            if (progress) progress.at = Date.now();
            if (this.tail === ended) this.tail = undefined;
        });
        this.tail = ended;
        return turn;
    }

    /** `before`, or a refusal once the transaction has been quiet for {@link QUIET_WRITE_LIMIT_MS}. */
    private turnAfter(before: Promise<void>, write: string): Promise<void> {
        const queued = Date.now();
        const progress = currentWriteFrame()?.progress;
        let timer: ReturnType<typeof setTimeout> | undefined;
        const refused = new Promise<never>((_resolve, reject) => {
            const check = () => {
                const left = Math.max(queued, progress?.at ?? 0) + QUIET_WRITE_LIMIT_MS - Date.now();
                if (left <= 0) reject(waitingError(write, this.running));
                else timer = setTimeout(check, left);
            };
            check();
        });
        return Promise.race([before, refused]).finally(() => clearTimeout(timer));
    }

    async idle(): Promise<void> {
        while (this.tail) await this.tail;
    }
}

function waitingError(write: string, ahead = "another write"): ApiError {
    return new ApiError(
        500,
        "WRITES_WAIT_FOR_EACH_OTHER",
        `The write ${write} waited ${QUIET_WRITE_LIMIT_MS / 1000} seconds for the write ${ahead}, started before it on the same ` +
        "transaction, and was not made. Writes a hook starts together run one after the other, so when a hook of the first " +
        "awaits the second neither can end. Start the second from inside that hook, or await the first before starting it.",
        { waiting: write, ahead }
    );
}

const LEVEL_SLOT = Symbol.for("corabase.postgres.savepointLevel");
type GlobalWithLevels = typeof globalThis & { [LEVEL_SLOT]?: AsyncLocalStorage<SavepointLevel> };
const levels: AsyncLocalStorage<SavepointLevel> =
    ((globalThis as GlobalWithLevels)[LEVEL_SLOT] ??= new AsyncLocalStorage<SavepointLevel>());

/** The level of the open write transaction the caller is at, if any. */
function currentLevel(): SavepointLevel | undefined {
    const level = levels.getStore();
    return level && level.scope === currentWriteScope() ? level : undefined;
}

/** Run `work` when no write started at the caller's level is in progress, and before the next one starts. */
export function oneAtATime<T>(write: string, work: () => Promise<T>): Promise<T> {
    const level = currentLevel();
    return level ? level.takeTurn(write, work) : work();
}

/** Run `work`, which opens a savepoint, in its turn and as a level of its own. */
export function inSavepointLevel<T>(write: string, work: () => Promise<T>): Promise<T> {
    const level = currentLevel();
    if (!level) return work();
    return level.takeTurn(write, () => levels.run(new SavepointLevel(level.scope, currentWriteFrame()), work));
}

/**
 * Wait for the writes started at this level, awaited by their hook or not:
 * before a statement they must not be mixed with, and before the savepoint or
 * the transaction they are part of ends.
 */
export async function startedWritesSettled(): Promise<void> {
    await currentLevel()?.idle();
}

/**
 * Whether the write the caller is inside has a savepoint, or the whole
 * transaction, that is undone when it fails — so its statements need none of
 * their own. True of the write a level was opened for and of each row of a
 * batch; a write a hook starts gets a level of its own.
 */
export function writeIsUndoneWhole(): boolean {
    const level = currentLevel();
    const frame = currentWriteFrame();
    return level !== undefined && frame !== undefined && frame.parent === level.openedIn;
}

/** The open write transaction the caller is inside, if any. */
export function currentWriteScope(): WriteTransactionScope | undefined {
    const scope = storage.getStore();
    return scope?.active ? scope : undefined;
}

/**
 * Run `fn` with `scope` as the current write transaction. `undefined` clears
 * it: a read nested inside a write's callback is not part of that write.
 */
export function runInWriteScope<T>(scope: WriteTransactionScope | undefined, fn: () => Promise<T>): Promise<T> {
    return storage.run(scope, () => scope ? levels.run(new SavepointLevel(scope, currentWriteFrame()), fn) : fn());
}

/**
 * Publish the scope to `@corabase/server`'s job store and webhook dispatcher.
 *
 * Written to the slot directly, not through `setAmbientTransactionResolver`:
 * the runtime image supplies `@corabase/server` while a bundle brings this
 * package, and importing a function an older image does not export would fail
 * to link and stop the boot. Through the slot, an older server simply never
 * reads it. The key is frozen — `@corabase/server/src/db/ambient-transaction.ts`
 * reads the same one, and `write-transaction-scope-e2e.test.ts` fails if they
 * drift apart.
 *
 * Under both of its names: a server from 0.40 or 0.41.0 reads only the one from
 * before the rename to Corabase, and a bundle built today still runs on such an
 * image. `write-transaction-scope-slots.test.ts` reads each name on its own.
 */
(globalThis as Record<symbol, unknown>)[Symbol.for("corabase.server.ambientTransactionResolver")] = currentWriteScope;
