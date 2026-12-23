/**
 * How the values of a statement outside a transaction are spelled, on a pool
 * behind a transaction-mode pooler.
 *
 * A session setting would stay with the pooler's connection and reach whatever
 * program gets it next, so each statement brings the settings of
 * `VALUE_FORMATS` for itself: sent with it, in the implicit transaction
 * Postgres runs what is sent together in, they end with it. No round trip is
 * added. A transaction opened with a plain `BEGIN` gets them with it.
 *
 * Only for a pool whose sessions spell values another way
 * (`ensurePooledRoleDefaults`). What cannot carry anything stays as it is: a
 * statement that answers no rows, and so has no value to spell (`VACUUM` and
 * others refuse company besides) or that must be alone to commit (`CALL`), one
 * that pg sends by a protocol of its own (a cursor, a named statement, a
 * `COPY`), and what a text of several says before its first read or after its
 * `COMMIT`. The boot's warning names them.
 *
 * @module
 */
import type { Pool, PoolClient, QueryResult } from "pg";
import { VALUE_FORMATS, VALUE_FORMATS_LOCAL } from "./connection";
import { runPipelined } from "./pipelined-transaction";

const ANSWERS_ROWS = /^(?:select|with|values|table|insert|update|delete|merge|execute|explain)\b/i;
const BEGINS = /^(?:begin|start)\b/i;

/** Where the comment that starts at `at` ends, one inside it included; `at` where none does. */
function afterComment(text: string, at: number): number {
    if (text.startsWith("--", at)) {
        const end = text.indexOf("\n", at);
        return end < 0 ? text.length : end + 1;
    }
    let open = 0;
    let next = at;
    do {
        const step = text.startsWith("/*", next) ? 1 : text.startsWith("*/", next) ? -1 : 0;
        if (open === 0 && step !== 1) return next;
        open += step;
        next += step === 0 ? 1 : 2;
    } while (open > 0 && next < text.length);
    return next;
}

/** The first character from `at` on, outside a comment, that `wanted` matches. */
function find(text: string, at: number, wanted: RegExp): number {
    let next = at;
    while (next < text.length) {
        const after = afterComment(text, next);
        if (after === next && wanted.test(text[next])) return next;
        next = Math.max(after, next + 1);
    }
    return text.length;
}

/** On a line of its own: a comment may end the text before it. */
const WITH_BEGIN = `\n; ${VALUE_FORMATS.map(([setting, value]) => `SET LOCAL ${setting} = '${value}'`).join("; ")}`;
const BEFORE = `${VALUE_FORMATS_LOCAL}; `;

type Answer = (error: Error | null | undefined, result?: QueryResult) => void;
interface Statement {
    text: string;
    values?: unknown[];
}

/** The statement `client.query` was called with; `undefined` for one that goes out by another protocol. */
function statementOf(first: unknown, second: unknown): Statement | undefined {
    const values = Array.isArray(second) ? second : undefined;
    if (typeof first === "string") return { text: first, values };
    if (typeof first !== "object" || first === null || "submit" in first) return undefined;
    if (!("text" in first) || typeof first.text !== "string" || Reflect.get(first, "name") || Reflect.get(first, "rows")) return undefined;
    const own: unknown = Reflect.get(first, "values");
    return { ...first, text: first.text, values: values ?? (Array.isArray(own) ? own : undefined) };
}

/** Private to pg, as in `guardPoolAgainstDirtyRelease`. Inside a transaction the settings are there already. */
function inTransaction(client: PoolClient): boolean {
    const status: unknown = Reflect.get(client, "_txStatus");
    return status === "T" || status === "E";
}

/** The answer of the caller's own statements, of all that a text of several was answered with. */
function withoutOurs(results: unknown, from: number, count: number): QueryResult {
    const own = [...results as QueryResult[]];
    own.splice(from, count);
    // pg answers one statement with its result, and several with a list.
    return (own.length === 1 ? own[0] : own) as QueryResult;
}

/** An error's position is counted in the text that was sent, which has `added` at `at`. */
function placedInOwnText(error: unknown, at: number, added: string): unknown {
    if (error instanceof Error && "position" in error && Number(error.position) > at + added.length) {
        error.position = String(Number(error.position) - added.length);
    }
    return error;
}

function carryValueFormats(client: PoolClient): void {
    const plain: (...args: unknown[]) => unknown = client.query.bind(client);
    /** Send `statement` with `added` at `at`, whose `count` answers come after the first `from`. */
    const sendWith = (statement: Statement, added: string, at: number, from: number, count: number): Promise<QueryResult> => {
        const { text } = statement;
        return (plain({ ...statement, text: text.slice(0, at) + added + text.slice(at) }) as Promise<unknown>).then(
            (results) => withoutOurs(results, from, count),
            (error: unknown) => { throw placedInOwnText(error, at, added); }
        );
    };

    const spelled = (statement: Statement): Promise<QueryResult> | undefined => {
        if (inTransaction(client)) return undefined;
        const { text, values } = statement;
        const start = find(text, 0, /[^\s;(]/);
        const first = text.slice(start, start + 10);
        const reads = ANSWERS_ROWS.test(first);
        if (!reads && !BEGINS.test(first)) return undefined;
        // One statement to a message there, so ours goes beside it and not into its text.
        if (values?.length || Reflect.get(statement, "queryMode") === "extended") {
            const ours = [{ text: VALUE_FORMATS_LOCAL }];
            return reads ? runPipelined(client, ours, statement) : runPipelined(client, [], statement, ours);
        }
        return reads
            ? sendWith(statement, BEFORE, 0, 0, 1)
            : sendWith(statement, WITH_BEGIN, find(text, start, /;/), 1, VALUE_FORMATS.length);
    };

    const query = (...args: unknown[]): unknown => {
        const statement = statementOf(args[0], args[1]);
        const answer = args.find((arg): arg is Answer => typeof arg === "function");
        const answered = statement && spelled(statement);
        if (!answered) return plain(...args);
        if (!answer) return answered;
        void answered.then((result) => answer(null, result), answer);
        return undefined;
    };
    Object.defineProperty(client, "query", { value: query, configurable: true, writable: true });
}

const carrying = new WeakSet<object>();

/** Have every statement on `pool` that answers rows bring the settings its values are read with. */
export function setValueFormatsPerStatement(pool: Pool): void {
    if (carrying.has(pool)) return;
    carrying.add(pool);
    pool.on("acquire", (client) => {
        if (carrying.has(client)) return;
        carrying.add(client);
        carryValueFormats(client);
    });
}
