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
 * others refuse company besides), and one that pg sends by a protocol of its
 * own: a cursor, a named statement, a `COPY`.
 *
 * @module
 */
import type { Pool, PoolClient, QueryResult } from "pg";
import { VALUE_FORMATS, VALUE_FORMATS_LOCAL } from "./connection";
import { runPipelined } from "./pipelined-transaction";

/** Blanks, comments and brackets a statement may start with. */
const LEAD = String.raw`^(?:\s|\(|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*`;
const ANSWERS_ROWS = new RegExp(`${LEAD}(?:select|with|values|table|insert|update|delete|merge|execute)\\b`, "i");
const BEGINS = new RegExp(`${LEAD}(?:begin|start\\s+transaction)\\b`, "i");

const WITH_BEGIN = VALUE_FORMATS.map(([setting, value]) => `SET LOCAL ${setting} = '${value}'`).join("; ");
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
function withoutTheFirst(results: unknown): QueryResult {
    const [, ...own] = results as [QueryResult, ...QueryResult[]];
    // pg answers one statement with its result, and several with a list.
    return (own.length === 1 ? own[0] : own) as QueryResult;
}

/** An error's position is counted in the text that was sent. */
function placedInOwnText(error: unknown): unknown {
    if (error instanceof Error && "position" in error && Number(error.position) > BEFORE.length) {
        error.position = String(Number(error.position) - BEFORE.length);
    }
    return error;
}

function carryValueFormats(client: PoolClient): void {
    const plain: (...args: unknown[]) => unknown = client.query.bind(client);
    const send = (statement: Statement) => plain(statement) as Promise<unknown>;

    const spelled = (statement: Statement): Promise<QueryResult> | undefined => {
        if (inTransaction(client)) return undefined;
        const { text, values } = statement;
        if (values?.length) return ANSWERS_ROWS.test(text) ? runPipelined(client, [{ text: VALUE_FORMATS_LOCAL }], statement) : undefined;
        if (ANSWERS_ROWS.test(text)) {
            return send({ ...statement, text: BEFORE + text }).then(withoutTheFirst, (error: unknown) => { throw placedInOwnText(error); });
        }
        if (BEGINS.test(text) && !text.trim().replace(/;$/, "").includes(";")) {
            return send({ ...statement, text: `${text.trim().replace(/;$/, "")}; ${WITH_BEGIN}` }).then((results) => (results as QueryResult[])[0]);
        }
        return undefined;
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
