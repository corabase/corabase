/**
 * "This row belongs to the caller", as SQL that runs on the table it is for.
 *
 * Shared by the `fix` a person reads and the remediation an agent runs, so the
 * two cannot disagree about which clause to rewrite or how to compare the
 * column. Written apart, the printed fix put a WITH CHECK on a DELETE policy,
 * which Postgres refuses, and rewrote USING while the `WITH CHECK (true)` beside
 * it stood.
 */
import type { DbPolicy, DbRelation, DbSnapshot } from "../types";

import { callerIdCall, callerIdCallFor, OWNER_COLUMNS, qi, qrel, relationAt } from "./util";

/** A token in `sql` or in the Corabase rules that must be replaced before use. */
export interface Placeholder {
    /** Exactly as it appears in the text, e.g. `<owner_column>`. */
    token: string;
    /** What to put there, and how to find it out. */
    meaning: string;
}

export type Clause = "USING" | "WITH CHECK";

export const clauseExpr = (policy: DbPolicy, clause: Clause): string | null =>
    clause === "USING" ? policy.using : policy.withCheck;

/** The clauses of `policy` whose expression `test` flags. */
export function flaggedClauses(policy: DbPolicy, test: (expr: string) => boolean): Clause[] {
    return (["USING", "WITH CHECK"] as const).filter((clause) => {
        const expr = clauseExpr(policy, clause);
        return expr !== null && test(expr);
    });
}

export function alterPolicySql(policy: DbPolicy, replace: Partial<Record<Clause, string>>): string {
    const lines = [`ALTER POLICY ${qi(policy.name)} ON ${qrel(policy.schema, policy.table)}`];
    for (const clause of ["USING", "WITH CHECK"] as const) {
        const expr = replace[clause];
        if (expr !== undefined) lines.push(`    ${clause} (${expr})`);
    }
    return `${lines.join("\n")};`;
}

const OWNER_PLACEHOLDER = "<owner_column>";

/** Types `auth.uid()`'s uuid can be compared with once cast to text. */
const TEXT_TYPE = /^(text|citext|character varying|varchar)\b/;

export interface OwnerScope {
    /** The predicate, e.g. `"user_id" = auth.uid()`. */
    sql: string;
    /** The column, or the placeholder, for `ownerField`. */
    ownerField: string;
    placeholders: Placeholder[];
}

/**
 * "This row belongs to the caller", spelled for this table and this platform.
 *
 * The column is one that looks like the owner's id *and* compares with the
 * caller id without an error: `auth.uid()` is a uuid, so a uuid column
 * compares directly, a text column through `::text`, and an integer
 * `account_id` not at all — that table gets a placeholder rather than a
 * statement that fails with "operator does not exist". Corabase's `cora.uid()`
 * is text, and its own compiler casts the column, so this does too.
 */
export function ownerScope(snapshot: DbSnapshot, rel: DbRelation | undefined, policy?: DbPolicy): OwnerScope {
    const uid = policy ? callerIdCallFor(snapshot, policy) : callerIdCall(snapshot);
    const corabase = uid !== "auth.uid()";

    for (const name of OWNER_COLUMNS) {
        const column = rel?.columns.find((c) => c.name === name);
        if (!column) continue;
        if (corabase) return { sql: `${qi(name)}::text = ${uid}`, ownerField: name, placeholders: [] };
        if (column.type === "uuid") return { sql: `${qi(name)} = ${uid}`, ownerField: name, placeholders: [] };
        if (TEXT_TYPE.test(column.type)) return { sql: `${qi(name)} = ${uid}::text`, ownerField: name, placeholders: [] };
    }

    const where = rel ? `${rel.schema}.${rel.name}` : "the table";
    return {
        sql: corabase ? `${OWNER_PLACEHOLDER}::text = ${uid}` : `${OWNER_PLACEHOLDER} = ${uid}`,
        ownerField: OWNER_PLACEHOLDER,
        placeholders: [{
            token: OWNER_PLACEHOLDER,
            meaning:
                `The column of ${where} that holds the id of the user who owns the row, as a quoted identifier ` +
                `(e.g. "user_id"); in the Corabase rule, its property name. ` +
                (corabase
                    ? `The SQL already casts it to text to compare with ${uid}.`
                    : `${uid} returns uuid: for a text column write "<column>" = ${uid}::text instead.`)
        }]
    };
}

/**
 * `ALTER POLICY` scoping `clauses` to the row's owner, for a printed fix. A
 * table with no column that looks like the owner's gets the statement as a
 * comment with a blank to fill, never one that fails when it is pasted.
 */
export function scopeToOwnerFix(
    snapshot: DbSnapshot,
    policy: DbPolicy,
    clauses: Clause[],
    words: { intro: string; introWithoutColumn: string }
): string {
    const scope = ownerScope(snapshot, relationAt(snapshot, policy.schema, policy.table), policy);
    const statement = alterPolicySql(policy, Object.fromEntries(clauses.map((clause) => [clause, scope.sql])));
    if (scope.placeholders.length === 0) return `-- ${words.intro}:\n${statement}\n`;
    return `-- ${words.introWithoutColumn}:\n${commentedOut(statement)}\n`;
}

/** `sql` as `--` lines. */
export const commentedOut = (sql: string): string => sql.split("\n").map((line) => `-- ${line}`).join("\n");
