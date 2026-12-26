/**
 * Raw SQL with `$n` placeholders, as one drizzle statement that binds each
 * parameter once.
 *
 * `corabase.sql(text, { params })` takes the text and parameters `pg` takes, and
 * has to mean what `pg` means by them. It used to split the text on every
 * `/\$(\d+)/` and bind each occurrence as a new parameter, which broke three
 * ways:
 *
 * - A `$1` written N times became N bind parameters. Postgres infers each
 *   one's type alone, so an uncast reuse failed with `could not determine data
 *   type of parameter $7` where `pg` ran the same text, and the value was sent
 *   N times.
 * - A `$1` inside a string literal, a quoted identifier, a comment or a
 *   dollar-quoted body was bound as a parameter, changing the statement.
 * - `a$1`, an identifier Postgres allows, was split in two.
 *
 * So the text is read as Postgres's lexer reads it (`sql-lexer.ts`), and only a
 * placeholder outside those spans is a parameter. The first occurrence of
 * each `$n` becomes a `sql.param`; drizzle numbers params in the order they
 * appear, so a later occurrence is written as the number drizzle gave the
 * first. Each value is sent once, and every occurrence is the same parameter.
 */
import { sql, type SQL } from "drizzle-orm";
import { readSql } from "./sql-lexer";

/** One piece of the statement: SQL text, or a reference to parameter `n` (1-based). */
export type SqlPiece = { text: string } | { param: number };

/**
 * Split `text` into SQL text and `$n` placeholders, leaving string literals,
 * quoted identifiers, comments and dollar-quoted bodies whole.
 */
export function splitPlaceholders(text: string): SqlPiece[] {
    const pieces: SqlPiece[] = [];
    let start = 0;
    const flush = (end: number) => {
        if (end > start) pieces.push({ text: text.slice(start, end) });
    };
    for (const span of readSql(text).spans) {
        if (span.kind !== "parameter") continue;
        flush(span.start);
        pieces.push({ param: Number(text.slice(span.start + 1, span.end)) });
        start = span.end;
    }
    flush(text.length);
    return pieces;
}

/**
 * `text` and `params` as one drizzle statement: each `$n` bound once, however
 * often it appears, and nothing inside a literal, identifier or comment bound.
 */
export function positionalStatement(text: string, params?: readonly unknown[]): SQL {
    if (!params || params.length === 0) return sql.raw(text);
    const chunks: SQL[] = [];
    // Parameter n (1-based, as written) → the number drizzle gave its first use.
    const bound = new Map<number, number>();
    for (const piece of splitPlaceholders(text)) {
        if ("text" in piece) {
            chunks.push(sql.raw(piece.text));
            continue;
        }
        const placed = bound.get(piece.param);
        if (placed !== undefined) {
            chunks.push(sql.raw(`$${placed}`));
        } else {
            bound.set(piece.param, bound.size + 1);
            chunks.push(sql`${sql.param(params[piece.param - 1])}`);
        }
    }
    return sql.join(chunks, sql.raw(""));
}
