/**
 * A request's transaction, opened in the same round trip as its first query.
 *
 * Every request runs in a transaction that starts with two statements of its
 * own: `BEGIN`, and the `set_config` that hands Postgres the caller's identity
 * and drops to the restricted role (`authContextStatement`). Sent one after
 * the other, each waits for the last, and a lone read paid four round trips —
 * `BEGIN`, the context, the read, `COMMIT` — where the same read in SQL pays
 * one. Against a database a few milliseconds away that is most of the request.
 *
 * Postgres accepts several statements in one batch: the extended protocol's
 * Parse/Bind/Execute for each, then one Sync. The server runs them in order
 * and answers them together, so this sends nothing when the transaction is
 * opened and puts its opening statements in front of the first query instead.
 * Should one of them fail, the server skips the rest up to the Sync: a refused
 * role switch fails the batch before the query runs, with the same error a
 * statement of its own would have raised.
 *
 * A read-only transaction at READ COMMITTED goes one step further. Each of its
 * statements reads its own snapshot, so running each statement in a batch of
 * its own with the context in front — a transaction that ends at the Sync —
 * is the same transaction as far as anything inside it can tell, minus the
 * `BEGIN` and `COMMIT`. A lone read is then one round trip, as in SQL. A
 * statement that only means something inside a transaction block (a
 * savepoint, `SET LOCAL`, a cursor, a transaction-scoped lock) opens a real
 * one, from that statement on.
 *
 * A write that knows its last statement (`commitWithNextStatement`) sends its
 * `COMMIT` in the same batch, behind it: a lone write is then `BEGIN`, the
 * context, the statement and `COMMIT` in one round trip, where it was two.
 * Should the statement fail, the server skips the `COMMIT` and the
 * transaction is rolled back like every failed one. A statement sent after it
 * opens a new transaction, with the same opening.
 *
 * Statement values are serialized by pg's own `prepareValue`, so a value means
 * the same here as in any other query; rows are parsed with the query's own
 * type parsers, as pg's `Query` parses them.
 */
// The declaration of `pg/lib/utils.js` is a script, not a module, so no
// import can bring it along: referenced, it reaches every program that
// compiles this file, the ones that do not list `src/types` included.
// eslint-disable-next-line @typescript-eslint/triple-slash-reference
/// <reference path="./types/pg-lib-utils.d.ts" />
import { AsyncLocalStorage } from "node:async_hooks";
import pg, { type Connection, type FieldDef, type Pool, type PoolClient, type QueryResult, type QueryResultRow, type Submittable } from "pg";
import { prepareValue } from "pg/lib/utils.js";
import { NodePgDatabase, NodePgSession, NodePgTransaction } from "drizzle-orm/node-postgres";
import { PgDialect, type PgTransactionConfig } from "drizzle-orm/pg-core";
import type { ExtractTablesWithRelations, RelationalSchemaConfig, TablesRelationalConfig } from "drizzle-orm";
import { declaredErrorAnswer } from "@corabase/server";
import { DROP_TEMPORARY, isPooledPool, VALUE_FORMATS_LOCAL } from "./connection";
import type { DrizzleClient } from "./interfaces";
import { connectionFor, type ServedClient } from "./leave-with-client";
import { connectionLossOf, outcomeUnknownBeside, SQLSTATE, writeNotServed, writeOutcomeUnknown } from "./lost-connection";
import { isWaiting } from "./transaction-clients";
import { extractPgError } from "./utils/pg-error-utils";

/** A statement and its values, as the extended protocol sends it. */
export interface PipelineStatement {
    text: string;
    values?: readonly unknown[];
}

/** What `NodePgSession` hands `client.query` for a statement: pg's query config. */
interface ClientQueryConfig {
    text: string;
    values?: unknown[];
    name?: string;
    rowMode?: string;
    rows?: number;
    types?: { getTypeParser: typeof pg.types.getTypeParser };
    query_timeout?: number;
}

type RowParser = (value: string) => unknown;
type ResultCallback = (error: Error | null, result?: QueryResult) => void;

const COMMAND_TAG = /^([A-Za-z]+)(?: (\d+))?(?: (\d+))?/;

/**
 * Statements sent as one batch: Parse/Bind/Describe/Execute for each, one
 * Sync, one round trip. The result is the one statement's the caller asked
 * for (`last`); the statements around it are run for their effect and their
 * rows are dropped unparsed.
 *
 * A pg {@link Submittable}, the interface pg-cursor is built on: pg writes
 * nothing for it but what `submit` writes, and hands it each message the
 * server sends back until ReadyForQuery.
 */
export class PipelinedQuery implements Submittable {
    /** How many statements this batch sends. */
    readonly statementCount: number;
    /** Set by `client.query`, which wraps it for its read timeout. */
    callback?: ResultCallback;
    /** The limit the result's statement has of its own, read by `client.query`. */
    readonly query_timeout: number | undefined;

    /** The statements, in the order they are sent, with their serialized values. */
    readonly statements: { text: string; values: (string | Buffer | null)[] }[];
    private readonly rowMode: string | undefined;
    private readonly types: { getTypeParser: typeof pg.types.getTypeParser };
    /** Statements ahead of the result's whose completion has not arrived yet. */
    private ahead: number;
    /** Whether the result's statement has completed: what follows it is not the result. */
    private answered = false;
    /** Whether the result's statement completed, whatever became of what was sent behind it. */
    get resultCompleted(): boolean {
        return this.answered;
    }
    private fields: FieldDef[] = [];
    private parsers: RowParser[] = [];
    private readonly rows: unknown[] = [];
    private command = "";
    private rowCount: number | null = null;
    private oid = 0;
    private rowError: Error | undefined;
    private settled = false;

    constructor(lead: readonly PipelineStatement[], last: ClientQueryConfig, callback: ResultCallback, trail: readonly PipelineStatement[] = []) {
        // Serialized up front, so a value pg cannot send fails the call
        // before anything reaches the connection.
        this.statements = [...lead, last, ...trail].map(statement => ({
            text: statement.text,
            values: (statement.values ?? []).map(value => prepareValue(value))
        }));
        this.statementCount = this.statements.length;
        this.ahead = lead.length;
        this.rowMode = last.rowMode;
        this.types = last.types ?? pg.types;
        this.query_timeout = last.query_timeout;
        this.callback = callback;
    }

    submit(connection: Connection): void {
        connection.stream.cork();
        try {
            for (const statement of this.statements) {
                connection.parse({ text: statement.text, name: "", types: [] }, true);
                connection.bind({ portal: "", statement: "", values: statement.values }, true);
                connection.describe({ type: "P", name: "" }, true);
                connection.execute({ portal: "" }, true);
            }
            connection.sync();
        } finally {
            connection.stream.uncork();
        }
    }

    handleRowDescription(message: { fields: FieldDef[] }): void {
        if (this.ahead > 0 || this.answered) return;
        this.fields = message.fields;
        this.parsers = message.fields.map(field => this.types.getTypeParser(field.dataTypeID, "text") as RowParser);
    }

    handleDataRow(message: { fields: (string | null)[] }): void {
        if (this.ahead > 0 || this.answered || this.rowError) return;
        const values = message.fields;
        try {
            if (this.rowMode === "array") {
                const row = new Array<unknown>(values.length);
                for (let i = 0; i < values.length; i++) {
                    const raw = values[i];
                    row[i] = raw === null ? null : this.parsers[i](raw);
                }
                this.rows.push(row);
            } else {
                const row: Record<string, unknown> = {};
                for (let i = 0; i < values.length; i++) {
                    const raw = values[i];
                    row[this.fields[i].name] = raw === null ? null : this.parsers[i](raw);
                }
                this.rows.push(row);
            }
        } catch (error) {
            // Reported at ReadyForQuery, as pg's own Query does.
            this.rowError = error instanceof Error ? error : new Error(String(error));
        }
    }

    handleCommandComplete(message: { text: string }): void {
        if (this.ahead > 0) {
            this.ahead -= 1;
            return;
        }
        if (this.answered) return;
        this.answered = true;
        const match = COMMAND_TAG.exec(message.text);
        if (!match) return;
        this.command = match[1];
        if (match[3]) {
            this.oid = Number.parseInt(match[2], 10);
            this.rowCount = Number.parseInt(match[3], 10);
        } else if (match[2]) {
            this.rowCount = Number.parseInt(match[2], 10);
        }
    }

    /** An empty statement completes with EmptyQueryResponse rather than CommandComplete. */
    handleEmptyQuery(): void {
        if (this.ahead > 0) this.ahead -= 1;
        else this.answered = true;
    }

    handlePortalSuspended(): void {
        // Every Execute asks for all rows, so no portal is ever suspended.
    }

    handleError(error: Error): void {
        if (this.settled) return;
        this.settled = true;
        this.callback?.(error);
    }

    handleReadyForQuery(): void {
        if (this.settled) return;
        this.settled = true;
        if (this.rowError) {
            this.callback?.(this.rowError);
            return;
        }
        const result: QueryResult<QueryResultRow> = {
            command: this.command,
            rowCount: this.rowCount,
            oid: this.oid,
            fields: this.fields,
            rows: this.rows as QueryResultRow[]
        };
        this.callback?.(null, result);
    }
}

/**
 * Send `lead`, `last` and `trail` in one round trip; the result is `last`'s.
 * `onFailure` is told of a batch that failed before its promise rejects.
 */
export function runPipelined(
    client: PoolClient,
    lead: readonly PipelineStatement[],
    last: ClientQueryConfig,
    trail: readonly PipelineStatement[] = [],
    onFailure?: (error: Error, batch: PipelinedQuery) => void
): Promise<QueryResult> {
    return new Promise((resolve, reject) => {
        const batch: PipelinedQuery = new PipelinedQuery(lead, last, (error, result) => {
            if (error) {
                onFailure?.(error, batch);
                reject(error);
            } else if (result) resolve(result);
        }, trail);
        client.query(batch);
    });
}

/**
 * A statement that means something only inside a transaction block, so a
 * read cannot run it in a batch of its own: savepoints, transaction-local
 * settings, cursors and transaction-scoped locks.
 */
const NEEDS_TRANSACTION_BLOCK = /^\s*(?:savepoint|release|rollback|set\s+local|set\s+transaction|declare|lock|prepare\s+transaction)\b|\bset_config\s*\(|\bpg_advisory_xact_lock|\bpg_try_advisory_xact_lock/i;

/**
 * A statement pg runs with a protocol of its own: COPY streams, a named
 * statement pg keeps track of, a portal read page by page. Sent as pg sends
 * it, after the transaction's opening has gone ahead in a batch of its own.
 */
function cannotPipeline(config: ClientQueryConfig): boolean {
    return Boolean(config.name) || Boolean(config.rows) || /^\s*copy\b/i.test(config.text);
}

function toQueryConfig(statement: PipelineStatement): ClientQueryConfig {
    return { text: statement.text, values: statement.values ? [...statement.values] : undefined };
}

function beginStatement(config: PgTransactionConfig | undefined): string {
    const parts = ["begin"];
    if (config?.isolationLevel) parts.push(`isolation level ${config.isolationLevel}`);
    if (config?.accessMode) parts.push(config.accessMode);
    if (typeof config?.deferrable === "boolean") parts.push(config.deferrable ? "deferrable" : "not deferrable");
    return parts.join(" ");
}

/**
 * Whether a transaction with these settings can run each statement in a batch
 * of its own. Read-only, at READ COMMITTED: every statement takes its own
 * snapshot there anyway, and none of them can write.
 */
export function runsStatementByStatement(config: PgTransactionConfig | undefined): boolean {
    return config?.accessMode === "read only"
        && (config.isolationLevel === undefined || config.isolationLevel === "read committed")
        && config.deferrable !== true;
}

/**
 * A savepoint being set or released: a statement with no result to wait for,
 * which can go out with whatever is sent next.
 */
const DEFERRABLE = /^\s*(?:savepoint|release(?:\s+savepoint)?)\s+[A-Za-z_][A-Za-z0-9_]*\s*;?\s*$/i;

const SAVEPOINT = /^\s*(savepoint|release)\s+(?:savepoint\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*$/i;
/**
 * How a statement fails for want of another: the transaction was aborted, or
 * the savepoint to go back to was refused with it.
 */
const FOLLOWS_A_FAILURE = new Set(["25P02", "3B001"]);
const ROLLBACK_TO = /^\s*rollback\s+to\s+(?:savepoint\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*;?\s*$/i;

function settledWithoutSending(text: string): Promise<QueryResult> {
    const command = text.trim().split(/\s+/)[0].toUpperCase();
    return Promise.resolve({ command, rowCount: null, oid: 0, fields: [], rows: [] });
}

const COMMIT: PipelineStatement = { text: "commit" };
/** Goes out right ahead of the `COMMIT`, in its batch. See {@link dropTemporaryAtCommit}. */
const NOTHING_TEMPORARY: PipelineStatement = { text: DROP_TEMPORARY };

const OUTCOME_SAVEPOINT: PipelineStatement = { text: "savepoint cora_outcome" };
const BACK_TO_OUTCOME_SAVEPOINT: PipelineStatement = { text: "rollback to savepoint cora_outcome" };
/** The role the transaction runs as, kept aside, and the connection's own in its place. */
const AS_OWNER: readonly PipelineStatement[] = [
    { text: "select set_config('cora.role_before', current_setting('role'), true)" },
    { text: "reset role" }
];
const ROLE_BEFORE: PipelineStatement = { text: "select set_config('role', current_setting('cora.role_before'), true)" };

/** Whether the database refused what a statement stores: a value it cannot represent (class 22) or hold (class 54). */
function refusesTheValue(error: unknown): boolean {
    for (let cause: unknown = error, depth = 0; typeof cause === "object" && cause !== null && depth < 8; depth++) {
        const code: unknown = Reflect.get(cause, "code");
        if (typeof code === "string" && SQLSTATE.test(code)) return /^(?:22|54)/.test(code);
        cause = Reflect.get(cause, "cause");
    }
    return false;
}

/**
 * What {@link TransactionOpening.commitRecording} does before its `COMMIT`,
 * statement by statement, for a transaction that is not pipelined.
 */
export async function recordOutcome(
    run: (text: string, values?: readonly unknown[]) => Promise<unknown>,
    attempts: readonly PipelineStatement[]
): Promise<void> {
    for (const [index, statement] of attempts.entries()) {
        await run((index === 0 ? OUTCOME_SAVEPOINT : BACK_TO_OUTCOME_SAVEPOINT).text);
        for (const { text } of AS_OWNER) await run(text);
        try {
            await run(statement.text, statement.values);
            await run(ROLE_BEFORE.text);
            return;
        } catch (error) {
            if (!refusesTheValue(error) || index === attempts.length - 1) throw error;
        }
    }
}

/**
 * The client side of one transaction: sends its opening with the first query,
 * holds savepoints back until a statement goes out after them, and sends
 * `COMMIT` or `ROLLBACK` only when something was sent — or sends the `COMMIT`
 * behind the statement it was told is the last.
 */
class TransactionOpening {
    /**
     * `fresh`: nothing sent, or what was sent has committed (the next
     * statement opens a new transaction). `implicit`: each statement ran in a
     * batch of its own. `open`: in a transaction block.
     */
    private state: "fresh" | "implicit" | "open" = "fresh";
    /** In a block: statements accepted and not yet sent, which go out ahead of the next one. */
    private pending: PipelineStatement[] = [];
    /** In a block: whether its `BEGIN` has reached the server. */
    private begun = false;
    /** Whether the next statement sent carries the `COMMIT` behind it. See {@link commitWithNext}. */
    private commitsWithNext = false;
    /** What goes out ahead of the `COMMIT`. */
    private lastly: PipelineStatement[] = [];
    /** The savepoints set and not released. */
    private savepoints: string[] = [];
    /** Those that ended with the transaction, at a `COMMIT` sent behind a statement, and that their callers are still to end. */
    private endedSavepoints: string[] = [];
    /** Whether the connection was lost under the transaction. */
    private lost = false;
    /** Set when it was lost with the `COMMIT` sent and unanswered: the transaction may have committed. */
    private unknown = false;
    /** What aborted the transaction, until it goes back to a savepoint. */
    private abortedBy: { error: unknown } | undefined;
    /** The failures that only follow from an earlier one, with that one. */
    private readonly followed = new WeakMap<object, { error: unknown }>();

    private failed(error: unknown): void {
        const refused = extractPgError(error);
        if (this.abortedBy && refused?.code && FOLLOWS_A_FAILURE.has(refused.code)) this.followed.set(refused, this.abortedBy);
        this.abortedBy ??= { error };
    }

    /** What to tell of a failure: the one that aborted the transaction, where this one only follows from it. */
    told(error: unknown): unknown {
        const refused = extractPgError(error);
        // An answer the application chose stays.
        const first = refused && !declaredErrorAnswer(error) ? this.followed.get(refused) : undefined;
        return first ? first.error : error;
    }

    /** Whether the `COMMIT` was sent and its answer lost, so nobody can say what became of the transaction. */
    get outcomeUnknown(): boolean {
        return this.unknown;
    }

    /** Whether the connection was lost before the `COMMIT` was sent, which undid the transaction. */
    get undoneByLoss(): boolean {
        return this.lost && !this.unknown;
    }

    constructor(
        private readonly client: PoolClient,
        private readonly begin: string,
        private readonly opening: readonly PipelineStatement[],
        private readonly statementByStatement: boolean
    ) {}

    /** The `query` the transaction's drizzle session calls. Decides synchronously, so concurrent calls queue in order. */
    query(config: ClientQueryConfig | string, values?: unknown[]): Promise<QueryResult> {
        const statement: ClientQueryConfig = typeof config === "string"
            ? { text: config, values }
            : values !== undefined ? { ...config, values } : config;
        const pipelinable = !cannotPipeline(statement);
        const rollbackTo = ROLLBACK_TO.exec(statement.text);

        const [, verb, name] = SAVEPOINT.exec(statement.text) ?? [];
        const savepoint = name ?? rollbackTo?.[1];
        if (verb?.toLowerCase() === "savepoint") {
            this.savepoints.push(name);
        } else if (savepoint && this.endedSavepoints.includes(savepoint) && !this.savepoints.includes(savepoint)) {
            return this.endSavepoint(statement.text, rollbackTo !== null);
        } else if (verb && this.savepoints.includes(name)) {
            this.savepoints.length = this.savepoints.lastIndexOf(name);
        }

        if (this.state !== "open") {
            if (this.statementByStatement && pipelinable && !NEEDS_TRANSACTION_BLOCK.test(statement.text)) {
                this.state = "implicit";
                return runPipelined(this.client, [READ_ONLY_STATEMENT, ...this.opening], statement);
            }
            this.state = "open";
            this.pending = [{ text: this.begin }, ...this.opening];
        }

        // Back to a savepoint that has not gone out yet: nothing ran after it,
        // so there is nothing to undo, and neither needs sending.
        if (rollbackTo) {
            const at = this.pending.findLastIndex(pending => pending.text.trim().toLowerCase() === `savepoint ${rollbackTo[1].toLowerCase()}`);
            if (at >= 0) {
                this.pending = this.pending.slice(0, at);
                return settledWithoutSending(statement.text);
            }
        }
        if (DEFERRABLE.test(statement.text) && !statement.values?.length) {
            this.pending.push({ text: statement.text });
            return settledWithoutSending(statement.text);
        }
        return this.send(statement, pipelinable).then((result) => {
            if (rollbackTo) this.abortedBy = undefined;
            return result;
        }, (error: unknown) => {
            if (connectionLossOf(error)) this.lost = true;
            this.failed(error);
            throw error;
        });
    }

    /**
     * Release, or go back to, a savepoint of a transaction that has ended.
     * There is nothing to release, and all there is to undo is what was sent
     * since, which has a transaction of its own.
     */
    private async endSavepoint(text: string, undo: boolean): Promise<QueryResult> {
        if (undo) {
            await this.rollback();
            this.state = "fresh";
            this.begun = false;
        }
        return settledWithoutSending(text);
    }

    /** The `COMMIT` sent behind a statement was answered: what is sent from here on is a transaction of its own, opened as this one was. */
    private ended(): void {
        this.state = "fresh";
        this.begun = false;
        this.lastly = [];
        this.endedSavepoints = this.savepoints;
        this.savepoints = [];
    }

    /**
     * Send the `COMMIT` behind the next statement, in its batch. `false`, and
     * nothing changes, for a transaction that runs each statement in a batch
     * of its own (a read has no `COMMIT` to send).
     */
    commitWithNext(): boolean {
        if (this.statementByStatement) return false;
        this.commitsWithNext = true;
        return true;
    }

    /** Send {@link NOTHING_TEMPORARY} ahead of the `COMMIT`, whichever statement it goes behind. */
    dropTemporary(): void {
        this.lastly = [NOTHING_TEMPORARY];
    }

    /** `statement`, with everything pending in front of it. */
    private send(statement: ClientQueryConfig, pipelinable = true): Promise<QueryResult> {
        const lead = this.pending;
        this.pending = [];
        if (lead.length > 0) this.begun = true;
        if (this.commitsWithNext && pipelinable) {
            this.commitsWithNext = false;
            return runPipelined(this.client, lead, statement, [...this.lastly, COMMIT], (error, batch) => {
                // Ended by the database during the statement, the transaction
                // is undone; the database's answer to the statement means it
                // had gone on to the `COMMIT`.
                const loss = connectionLossOf(error);
                this.unknown = loss === "silent" || (loss === "ended" && batch.resultCompleted);
                // The `COMMIT` was refused (a deferred constraint), which ends
                // the transaction as well.
                if (!loss && batch.resultCompleted) this.ended();
            }).then(result => {
                this.ended();
                return result;
            });
        }
        if (lead.length === 0) return this.client.query(statement);
        if (pipelinable) return runPipelined(this.client, lead, statement);
        return runPipelined(this.client, lead.slice(0, -1), toQueryConfig(lead[lead.length - 1]))
            .then(() => this.client.query(statement));
    }

    async commit(): Promise<void> {
        this.commitsWithNext = false;
        // Nothing reached the server: there is nothing to commit.
        if (this.state === "open" && this.begun) {
            this.pending.push(...this.lastly);
            try {
                await this.send({ text: "commit" });
            } catch (error) {
                const loss = connectionLossOf(error);
                this.lost = loss !== undefined;
                this.unknown ||= loss === "silent" || loss === "ended";
                throw error;
            }
        }
        this.pending = [];
    }

    /**
     * Commit, with the outcome recorded in the same batch: the first of
     * `attempts` whose value the database takes. Each runs as the
     * connection's owner; the role is put back before the `COMMIT`, which is
     * where a deferred trigger of the application's runs.
     */
    async commitRecording(attempts: readonly PipelineStatement[]): Promise<void> {
        this.commitsWithNext = false;
        if (this.state !== "open") {
            this.state = "open";
            this.pending = [{ text: this.begin }, ...this.opening];
        }
        for (const [index, statement] of attempts.entries()) {
            const lead = [...this.pending, index === 0 ? OUTCOME_SAVEPOINT : BACK_TO_OUTCOME_SAVEPOINT, ...AS_OWNER];
            this.pending = [];
            this.begun = true;
            let refused = false;
            try {
                await runPipelined(this.client, lead, toQueryConfig(statement), [ROLE_BEFORE, ...this.lastly, COMMIT], (error, batch) => {
                    const loss = connectionLossOf(error);
                    this.lost = loss !== undefined;
                    this.unknown = loss === "silent" || (loss === "ended" && batch.resultCompleted);
                    refused = !loss && !batch.resultCompleted && refusesTheValue(error);
                });
                this.state = "fresh";
                this.begun = false;
                return;
            } catch (error) {
                if (!refused || index === attempts.length - 1) throw error;
            }
        }
    }

    async rollback(): Promise<void> {
        this.commitsWithNext = false;
        // What is still pending never reached the server, and goes with the transaction.
        this.pending = [];
        if (this.state === "open" && this.begun) await this.client.query("rollback");
    }
}

/**
 * What `SET TRANSACTION READ ONLY` sets, as a statement that can run in a batch
 * outside a transaction block — where `SET TRANSACTION` warns and does nothing.
 */
const READ_ONLY_STATEMENT: PipelineStatement = { text: "SELECT set_config('transaction_read_only', 'on', true)" };

/** The relational schema a drizzle handle was built with, for a session over another client. */
function schemaConfigOf(db: NodePgDatabase<Record<string, unknown>>): RelationalSchemaConfig<TablesRelationalConfig> | undefined {
    const { schema, fullSchema, tableNamesMap } = db._;
    return schema && fullSchema ? { schema, fullSchema, tableNamesMap } : undefined;
}

const dialect = new PgDialect();

/** The pipelined transaction the current async context runs in. */
const currentTransaction = new AsyncLocalStorage<TransactionOpening>();

/**
 * Send the current transaction's `COMMIT` in the same batch as its next
 * statement: for a write whose next statement is its last, so it is one round
 * trip rather than two. Call it right before that statement, with nothing in
 * between that could send another.
 *
 * `false`, with nothing changed, outside a pipelined write transaction (a
 * PGlite handle, a read, no transaction at all): the caller's statement runs
 * as it would have, and the transaction commits when it ends.
 *
 * Nothing sent after that statement belongs to its transaction: it opens a
 * new one, with the same opening. So only the reads that explain why a write
 * changed nothing may follow it — the write committed nothing to undo.
 */
export function commitWithNextStatement(): boolean {
    return currentTransaction.getStore()?.commitWithNext() ?? false;
}

/**
 * Have the current transaction drop its session's temporary tables as it
 * commits, for one that runs an application's SQL: a table made by it or by a
 * function it calls outlives the transaction, on a connection the next request
 * gets. In the batch of the `COMMIT`, so no round trip is added.
 *
 * `false`, with nothing changed, outside a pipelined transaction.
 */
export function dropTemporaryAtCommit(): boolean {
    const transaction = currentTransaction.getStore();
    transaction?.dropTemporary();
    return transaction !== undefined;
}

/**
 * The drizzle handle and pg pool to run a pipelined transaction on, or
 * `undefined` for a handle that is not a drizzle database over a pg pool of
 * this process's pg (PGlite, a transaction, a caller's own copy of either
 * library), which opens its transactions statement by statement.
 */
export function pipelineTarget(db: unknown): { db: NodePgDatabase<Record<string, unknown>>; pool: Pool } | undefined {
    if (!(db instanceof NodePgDatabase) || !("$client" in db)) return undefined;
    const client = db.$client;
    return client instanceof pg.Pool ? { db, pool: client } : undefined;
}

/**
 * Run `work` in a transaction on a client of `pool`, its opening sent with the
 * first query.
 *
 * `opening` runs at the start of the transaction, after the `BEGIN` that
 * `config` describes — and, for a read-only transaction at READ COMMITTED,
 * ahead of every statement, each in a transaction of its own (see the module
 * comment). `work` gets a drizzle transaction like the one
 * `db.transaction()` hands out: savepoints nest inside it, and it commits
 * when `work` resolves and rolls back when it throws.
 *
 * A write whose connection is lost fails with what is known of it: `503
 * DATABASE_UNAVAILABLE` when it was undone, `504 WRITE_OUTCOME_UNKNOWN` when
 * its `COMMIT` had been sent. See `lost-connection.ts`.
 *
 * `record`, when given, is asked for the statements that record what `work`
 * resolved to; they commit with it. See `DataDriver.recordingOutcome`.
 *
 * `served`, when given, is the client this is for: see `leave-with-client.ts`.
 */
export async function runPipelinedTransaction<T, TSchema extends Record<string, unknown>>(
    db: NodePgDatabase<TSchema>,
    pool: Pool,
    opening: readonly PipelineStatement[],
    config: PgTransactionConfig | undefined,
    work: (tx: NodePgTransaction<TSchema, ExtractTablesWithRelations<TSchema>>) => Promise<T>,
    record?: (result: T) => readonly PipelineStatement[],
    served?: ServedClient
): Promise<T> {
    const client = await connectionFor(pool, served, config?.accessMode !== "read only");
    const transaction = new TransactionOpening(client, beginStatement(config), opening, runsStatementByStatement(config));
    // The client drizzle's session talks to: this transaction's `query`, and
    // the pooled client for everything else.
    const sessionClient = new Proxy(client, {
        get(target, property) {
            if (property === "query") return transaction.query.bind(transaction);
            const value: unknown = Reflect.get(target, property, target);
            return typeof value === "function" ? value.bind(target) : value;
        }
    });
    const schema = schemaConfigOf(db as NodePgDatabase<Record<string, unknown>>) as RelationalSchemaConfig<ExtractTablesWithRelations<TSchema>> | undefined;
    const session = new NodePgSession(sessionClient, dialect, schema);
    const tx = new NodePgTransaction<TSchema, ExtractTablesWithRelations<TSchema>>(dialect, session, schema);
    // A client that could not even roll back is closed, not handed to the next request.
    let broken = false;
    try {
        let result: T;
        try {
            result = await currentTransaction.run(transaction, () => work(tx));
            const outcome = record?.(result) ?? [];
            if (outcome.length > 0) await transaction.commitRecording(outcome);
        } catch (error) {
            // What failed is what the caller is told, not that the connection
            // it took down could not be asked to roll back.
            if (transaction.outcomeUnknown) broken = true;
            else await transaction.rollback().catch(() => { broken = true; });
            throw error;
        }
        await transaction.commit();
        return result;
    } catch (error) {
        // A read stores nothing: how it failed is all there is to say.
        const writes = config?.accessMode !== "read only";
        if (transaction.outcomeUnknown) {
            broken = true;
            if (writes) throw writeOutcomeUnknown(error);
        }
        const beside = outcomeUnknownBeside(error);
        if (beside) throw beside;
        if (writes && transaction.undoneByLoss && connectionLossOf(error)) throw writeNotServed(error);
        throw transaction.told(error);
    } finally {
        client.release(broken || isWaiting(client));
    }
}

/**
 * `db.transaction(work)`, on a pg pool through {@link runPipelinedTransaction},
 * so a lost connection is reported for what it did to the write: drizzle's own
 * transaction reports the `ROLLBACK` it could not send, whether or not the
 * `COMMIT` had gone out before it. Any other handle — PGlite, a transaction
 * already open, where this is a savepoint — runs drizzle's. Behind a pooler it
 * opens with the settings its values are read with, which its session lacks.
 */
export function inTransaction<T>(db: DrizzleClient, work: (tx: DrizzleClient) => Promise<T>): Promise<T> {
    const target = pipelineTarget(db);
    return target
        ? runPipelinedTransaction(target.db, target.pool, isPooledPool(target.pool) ? [{ text: VALUE_FORMATS_LOCAL }] : [], undefined, work)
        : db.transaction(tx => work(tx));
}
