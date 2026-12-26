/**
 * Which large tables a push, or a boot, keeps others waiting for, and why: said
 * before it applies anything, because nothing else in the plan shows it.
 * `ALTER COLUMN … TYPE` on a million rows was one line of SQL and 4.5 s in
 * which nobody could read the table.
 *
 * Only what Postgres does row by row under a lock. A new nullable column, a
 * constant default or a dropped column is a moment on a table of any size.
 */

import { fromAlterTable, splitClauses } from "./destructive-sql";
import { quoteSqlLiteral } from "./plan/plan-schema";

/** Fewer rows than this are over before anyone waits. */
export const LARGE_TABLE_ROWS = 100_000;

const NAME = String.raw`"((?:[^"]|"")+)"`;
const TABLE_RE = new RegExp(String.raw`^ALTER\s+TABLE\s+${NAME}\.${NAME}\s+([\s\S]*)$`, "i");
const INDEX_RE = new RegExp(String.raw`^CREATE\s+(?:UNIQUE\s+)?INDEX\s+${NAME}\s+ON\s+${NAME}\.${NAME}`, "i");

const EVERYONE = "nobody can read or write the table meanwhile";
const WRITERS = "nobody can write to the table meanwhile";

/** The clauses of an `ALTER TABLE` Postgres works through row by row. */
const CLAUSES: readonly [RegExp, string][] = [
    [new RegExp(String.raw`^ALTER\s+COLUMN\s+${NAME}\s+TYPE\s`, "i"), `changes type, which can rewrite every row; ${EVERYONE}`],
    [new RegExp(String.raw`^ALTER\s+COLUMN\s+${NAME}\s+SET\s+NOT\s+NULL$`, "i"), `becomes NOT NULL, which reads every row; ${EVERYONE}`],
    [
        new RegExp(String.raw`^ADD\s+COLUMN\s+(?:IF\s+NOT\s+EXISTS\s+)?${NAME}\s[\s\S]*(?:\bGENERATED\s|\b(?:big|small)?serial\b|\b(?:gen_random_uuid|uuidv7|nextval|clock_timestamp|random)\()`, "i"),
        `is added with a value of its own in each row, which rewrites them all; ${EVERYONE}`
    ],
    [new RegExp(String.raw`^ADD\s+(?:CONSTRAINT\s+)?${NAME}\s+(?:UNIQUE|PRIMARY\s+KEY)\b`, "i"), `builds its index; ${EVERYONE}`],
    [new RegExp(String.raw`^ADD\s+CONSTRAINT\s+${NAME}\s+FOREIGN\s+KEY\b`, "i"), `is checked against every row; ${WRITERS}`]
];

const unquote = (name: string): string => name.replace(/""/g, "\"");

/** One thing a plan does to every row of a table (`schema.table`), in words. */
export interface SlowPushStep {
    table: string;
    what: string;
}

/** What the plan does row by row under a lock, with the table it is on. */
export function slowPushSteps(statements: readonly string[], searchColumns: readonly { table: string; column: string }[]): SlowPushStep[] {
    const steps: SlowPushStep[] = [];
    for (const statement of statements) {
        const index = INDEX_RE.exec(statement);
        if (index) steps.push({ table: `${unquote(index[2])}.${unquote(index[3])}`, what: `the index "${unquote(index[1])}" is built; ${WRITERS}` });
        const alter = TABLE_RE.exec(fromAlterTable(statement));
        if (!alter) continue;
        for (const clause of splitClauses(alter[3]).map(each => each.trim())) {
            for (const [shape, what] of CLAUSES) {
                const match = shape.exec(clause);
                if (match) steps.push({ table: `${unquote(alter[1])}.${unquote(alter[2])}`, what: `"${unquote(match[1])}" ${what}` });
            }
        }
    }
    for (const { table, column } of searchColumns) {
        steps.push({ table, what: `"${column}" is added for its search block, which rewrites every row; ${EVERYONE}, and nobody can write while its index is built after that` });
    }
    return steps;
}

/**
 * The lines to print before a plan is applied: its steps on large tables. By
 * estimate, as counting such a table is what the reader is warned of.
 */
export async function lockNotes(
    query: (text: string) => Promise<Record<string, unknown>[]>,
    steps: readonly SlowPushStep[]
): Promise<string[]> {
    if (steps.length === 0) return [];
    const names = [...new Set(steps.map(({ table }) => table))].map(quoteSqlLiteral).join(", ");
    const rows = new Map((await query(
        `SELECT n.nspname || '.' || c.relname AS name, GREATEST(c.reltuples, s.n_live_tup, 0)::bigint AS rows
         FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace LEFT JOIN pg_stat_user_tables s ON s.relid = c.oid
         WHERE c.relkind IN ('r', 'p') AND n.nspname || '.' || c.relname IN (${names})`
    )).map(row => [row.name, Number(row.rows)]));
    return steps.flatMap(({ table, what }) => {
        const count = rows.get(table) ?? 0;
        return count >= LARGE_TABLE_ROWS ? [`${table} (about ${count.toLocaleString("en-US")} rows): ${what}.`] : [];
    });
}
