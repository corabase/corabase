/**
 * A small SQL tokenizer: enough to rename a function call or find which
 * objects a piece of SQL names, without ever touching a string, a comment or a
 * quoted identifier that only looks like one.
 *
 * Not a parser. Postgres has already parsed everything this reads (a policy as
 * `pg_policies` prints it, a function as `pg_get_functiondef` does), so the
 * text is well-formed; what is needed is to tell `auth.uid()` the call from
 * `'auth.uid()'` the text.
 *
 * A dollar-quoted body is code here, not text: `pg_get_functiondef` prints the
 * whole function body as one, so {@link rewriteNames} and {@link sqlReferences}
 * read inside it.
 */

/** One lexical piece of SQL. Joining every `text` gives the input back. */
export interface SqlToken {
    kind: "space" | "comment" | "string" | "dollar" | "name" | "number" | "symbol";
    text: string;
    /** For a `name`: the identifier as Postgres resolves it (unquoted, or folded to lower case). */
    name?: string;
    /** For a `dollar`: the tag (`$function$`) and what is between the two. */
    tag?: string;
    body?: string;
}

const NAME_START = /[A-Za-z_\u0080-\uffff]/;
const NAME = /[A-Za-z0-9_$\u0080-\uffff]*/y;
const SPACE = /\s+/y;
const NUMBER = /\d[\w.]*/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uffff][A-Za-z0-9_\u0080-\uffff]*)?\$/y;

function matchAt(pattern: RegExp, sql: string, at: number): string | undefined {
    pattern.lastIndex = at;
    return pattern.exec(sql)?.[0];
}

/** Where the quoted run starting at `at` ends (just past the closing quote). A doubled quote stays inside. */
function quotedEnd(sql: string, at: number, quote: string, backslash: boolean): number {
    let i = at + 1;
    while (i < sql.length) {
        if (backslash && sql[i] === "\\") {
            i += 2;
            continue;
        }
        if (sql[i] === quote) {
            if (sql[i + 1] !== quote) return i + 1;
            i += 2;
            continue;
        }
        i++;
    }
    return sql.length;
}

/** Where the block comment starting at `at` ends. They nest in Postgres. */
function commentEnd(sql: string, at: number): number {
    let depth = 0;
    let i = at;
    while (i < sql.length) {
        if (sql.startsWith("/*", i)) {
            depth++;
            i += 2;
        } else if (sql.startsWith("*/", i)) {
            depth--;
            i += 2;
            if (depth === 0) return i;
        } else i++;
    }
    return sql.length;
}

/** Split SQL into its tokens. */
export function tokenizeSql(sql: string): SqlToken[] {
    const tokens: SqlToken[] = [];
    let at = 0;
    while (at < sql.length) {
        const char = sql[at];
        const space = matchAt(SPACE, sql, at);
        if (space) {
            tokens.push({ kind: "space", text: space });
            at += space.length;
            continue;
        }
        if (sql.startsWith("--", at)) {
            const newline = sql.indexOf("\n", at);
            const end = newline === -1 ? sql.length : newline;
            tokens.push({ kind: "comment", text: sql.slice(at, end) });
            at = end;
            continue;
        }
        if (sql.startsWith("/*", at)) {
            const end = commentEnd(sql, at);
            tokens.push({ kind: "comment", text: sql.slice(at, end) });
            at = end;
            continue;
        }
        if (char === "'" || (/[eEbBxXnN]/.test(char) && sql[at + 1] === "'")) {
            const open = char === "'" ? at : at + 1;
            const end = quotedEnd(sql, open, "'", char === "e" || char === "E");
            tokens.push({ kind: "string", text: sql.slice(at, end) });
            at = end;
            continue;
        }
        if (char === "\"") {
            const end = quotedEnd(sql, at, "\"", false);
            const text = sql.slice(at, end);
            tokens.push({ kind: "name", text, name: text.slice(1, -1).replace(/""/g, "\"") });
            at = end;
            continue;
        }
        if (char === "$") {
            const tag = matchAt(DOLLAR_TAG, sql, at);
            if (tag) {
                const close = sql.indexOf(tag, at + tag.length);
                const end = close === -1 ? sql.length : close + tag.length;
                tokens.push({ kind: "dollar", text: sql.slice(at, end), tag, body: sql.slice(at + tag.length, close === -1 ? sql.length : close) });
                at = end;
                continue;
            }
        }
        if (NAME_START.test(char)) {
            const text = matchAt(NAME, sql, at) ?? char;
            tokens.push({ kind: "name", text, name: text.toLowerCase() });
            at += text.length;
            continue;
        }
        const number = matchAt(NUMBER, sql, at);
        if (number) {
            tokens.push({ kind: "number", text: number });
            at += number.length;
            continue;
        }
        tokens.push({ kind: "symbol", text: char });
        at++;
    }
    return tokens;
}

/** A name used in SQL: `uid` in `auth.uid()` is `{ schema: "auth", name: "uid", call: true }`. */
export interface SqlReference {
    /** What qualifies the name: a schema, or a table alias. */
    schema?: string;
    name: string;
    /** Followed by `(`. */
    call: boolean;
    /** Followed by `.`, so it qualifies something else: an alias or a table before a column. */
    qualifies: boolean;
    /** Written in double quotes, so never a keyword. */
    quoted: boolean;
}

/** Every name in a piece of SQL, dollar-quoted bodies included; and every string literal. */
export function sqlReferences(sql: string): { references: SqlReference[]; strings: string[] } {
    const references: SqlReference[] = [];
    const strings: string[] = [];
    const visit = (text: string): void => {
        const tokens = tokenizeSql(text).filter(token => token.kind !== "space" && token.kind !== "comment");
        tokens.forEach((token, i) => {
            if (token.kind === "string") {
                strings.push(token.text);
            } else if (token.kind === "dollar") {
                visit(token.body ?? "");
            } else if (token.kind === "name" && token.name !== undefined) {
                const qualifier = tokens[i - 1]?.text === "." ? tokens[i - 2]?.name : undefined;
                references.push({
                    ...(qualifier !== undefined ? { schema: qualifier } : {}),
                    name: token.name,
                    call: tokens[i + 1]?.text === "(",
                    qualifies: tokens[i + 1]?.text === ".",
                    quoted: token.text.startsWith("\"")
                });
            }
        });
    };
    visit(sql);
    return { references, strings };
}

/**
 * What to write in place of a name, or `undefined` to leave it. `schema` is
 * `undefined` for an unqualified name; `call` says a `(` follows.
 */
export type NameRewriter = (schema: string | undefined, name: string, call: boolean) => string | undefined;

/** Replace every name the rewriter answers for, inside dollar-quoted bodies too. */
export function rewriteNames(sql: string, rewrite: NameRewriter): string {
    const tokens = tokenizeSql(sql);
    let out = "";
    let i = 0;
    while (i < tokens.length) {
        const token = tokens[i];
        if (token.kind === "dollar") {
            out += `${token.tag ?? ""}${rewriteNames(token.body ?? "", rewrite)}${token.tag ?? ""}`;
            i++;
            continue;
        }
        if (token.kind === "name" && token.name !== undefined && tokens[i - 1]?.text !== ".") {
            const member = tokens[i + 1]?.text === "." ? tokens[i + 2] : undefined;
            const qualified = member?.kind === "name" && member.name !== undefined;
            const end = qualified ? i + 3 : i + 1;
            const call = tokens[end]?.text === "(";
            const replacement = qualified && member.name !== undefined
                ? rewrite(token.name, member.name, call)
                : member === undefined ? rewrite(undefined, token.name, call) : undefined;
            if (replacement !== undefined) {
                out += replacement;
                i = end;
                continue;
            }
        }
        out += token.text;
        i++;
    }
    return out;
}

/** The SQL with whitespace collapsed and comments dropped, to compare two spellings of one expression. */
export function normalizeSql(sql: string): string {
    return tokenizeSql(sql)
        .filter(token => token.kind !== "comment" && token.kind !== "space")
        .map(token => token.name ?? token.text)
        .join(" ");
}

/** Without the parentheses that wrap the whole expression. */
export function stripParens(sql: string): string {
    let text = sql.trim();
    for (;;) {
        const tokens = tokenizeSql(text);
        if (tokens[0]?.text !== "(" || tokens[tokens.length - 1]?.text !== ")") return text;
        let depth = 0;
        const closesEarly = tokens.some((token, i) => {
            if (token.text === "(") depth++;
            if (token.text === ")") depth--;
            return depth === 0 && i < tokens.length - 1;
        });
        if (closesEarly) return text;
        text = text.slice(1, -1).trim();
    }
}

/** A string literal. */
export const quoteText = (value: string): string => `'${value.replace(/'/g, "''")}'`;

/** An identifier, always quoted. */
export const quoteName = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
