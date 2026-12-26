/**
 * SQL text cut into the spans Postgres's own lexer (`scan.l`) reads: code,
 * and the literals, quoted identifiers and comments whose text is not code.
 *
 * What decides whether a caller's SQL may run, and which `$1` is a parameter,
 * is this reading. Where it differs from Postgres's, text one takes for a
 * string is a function call to the other. So the rules are `scan.l`'s:
 *
 * - `--` ends at a carriage return as well as at a line feed;
 * - `/*` nests, and starts a comment inside a run of operator characters too;
 * - a string goes on in the next pair of quotes when only whitespace holding
 *   a line break (and `--` comments) stands between them, and an `E'…'` keeps
 *   its backslash escapes there;
 * - every character past ASCII is an identifier character, so `é$$` is a name
 *   and `$é$` a dollar quote;
 * - `$` continues an identifier but never a number or a parameter.
 *
 * Text Postgres versions read differently, or refuse, sets `doubt`: a caller
 * that decides something by the reading refuses it.
 */

export type SqlSpanKind =
    | "code"
    | "parameter"
    | "string"
    | "dollar-quoted"
    | "quoted-identifier"
    | "line-comment"
    | "block-comment";

/** `text.slice(start, end)`, prefix (`E`, `U&`) and quotes included. */
export interface SqlSpan {
    kind: SqlSpanKind;
    start: number;
    end: number;
}

export interface SqlReading {
    /** Every character of the text, in order. */
    spans: SqlSpan[];
    /** Why the text cannot be read with certainty, if it cannot. */
    doubt?: string;
}

const IDENT_START = /[A-Za-z_\u0080-\uFFFF]/;
const IDENT_PART = /[A-Za-z0-9_$\u0080-\uFFFF]/;
/** What may run on from a number (`1e5`, `0x1F`, `1_000`), `$` left out. */
const NUMBER_RUN = /[A-Za-z0-9_\u0080-\uFFFF]*/y;
const DOLLAR_TAG = /\$(?:[A-Za-z_\u0080-\uFFFF][A-Za-z0-9_\u0080-\uFFFF]*)?\$/y;
const PARAMETER = /\$[0-9]+/y;
const LINE_COMMENT = /--[^\n\r]*/y;

function matchAt(pattern: RegExp, text: string, at: number): string | undefined {
    pattern.lastIndex = at;
    return pattern.exec(text)?.[0];
}

/** Past the block comment opening at `at`, or `undefined` when it never ends. */
function blockCommentEnd(text: string, at: number): number | undefined {
    let depth = 1;
    let i = at + 2;
    while (i < text.length) {
        if (text.startsWith("/*", i)) {
            depth++;
            i += 2;
        } else if (text.startsWith("*/", i)) {
            depth--;
            i += 2;
            if (depth === 0) return i;
        } else i++;
    }
    return undefined;
}

/** The quote that continues a string closed just before `at`, or `undefined`. */
function continuingQuote(text: string, at: number): number | undefined {
    let newline = false;
    let i = at;
    while (i < text.length) {
        const char = text[i];
        if (char === "\n" || char === "\r") {
            newline = true;
            i++;
        } else if (char === " " || char === "\t" || char === "\f" || char === "\v") {
            i++;
        } else if (text.startsWith("--", i)) {
            i += matchAt(LINE_COMMENT, text, i)?.length ?? 2;
        } else {
            return newline && char === "'" ? i : undefined;
        }
    }
    return undefined;
}

/** Past the string whose opening quote is at `quote`, continuations included. */
function stringEnd(text: string, quote: number, backslash: boolean): number | undefined {
    let i = quote + 1;
    while (i < text.length) {
        if (backslash && text[i] === "\\") {
            i += 2;
        } else if (text[i] !== "'") {
            i++;
        } else if (text[i + 1] === "'") {
            i += 2;
        } else {
            const next = continuingQuote(text, i + 1);
            if (next === undefined) return i + 1;
            i = next + 1;
        }
    }
    return undefined;
}

/** Past the quoted identifier whose opening quote is at `quote`. */
function identifierEnd(text: string, quote: number): number | undefined {
    let i = quote + 1;
    while (i < text.length) {
        if (text[i] !== "\"") i++;
        else if (text[i + 1] === "\"") i += 2;
        else return i + 1;
    }
    return undefined;
}

/**
 * Read `text` as Postgres does. `plainBackslash` is the reading of a database
 * with `standard_conforming_strings` off, where `'…'` takes backslash escapes
 * as `E'…'` does.
 */
export function readSql(text: string, { plainBackslash = false }: { plainBackslash?: boolean } = {}): SqlReading {
    const spans: SqlSpan[] = [];
    let doubt: string | undefined;
    const doubtful = (reason: string) => { doubt ??= reason; };
    let i = 0;

    const take = (kind: SqlSpanKind, end: number | undefined, unended: string) => {
        if (end === undefined) doubtful(unended);
        const stop = Math.min(end ?? text.length, text.length);
        const last = spans[spans.length - 1];
        if (kind === "code" && last?.kind === "code") last.end = stop;
        else spans.push({ kind, start: i, end: stop });
        i = stop;
    };
    const code = (end: number) => take("code", end, "");
    // `1$$`, `1a$$` and `$1e'…'` are a syntax error from Postgres 15 on, and
    // two tokens before it.
    const checkRunOn = () => {
        const next = text[i + (matchAt(NUMBER_RUN, text, i)?.length ?? 0)];
        if (next === "$" || next === "'") doubtful("a number runs into a quote");
    };

    if (text.includes("\0")) doubtful("it holds a NUL character");
    while (i < text.length) {
        const char = text[i];
        const next = text[i + 1];
        if (char === "-" && next === "-") {
            take("line-comment", i + (matchAt(LINE_COMMENT, text, i)?.length ?? 2), "");
        } else if (char === "/" && next === "*") {
            take("block-comment", blockCommentEnd(text, i), "a comment never ends");
        } else if (char === "'") {
            take("string", stringEnd(text, i, plainBackslash), "a string never ends");
        } else if (char === "\"") {
            take("quoted-identifier", identifierEnd(text, i), "a quoted identifier never ends");
        } else if (next === "'" && /[eE]/.test(char)) {
            take("string", stringEnd(text, i + 1, true), "a string never ends");
        } else if (next === "'" && /[bBxXnN]/.test(char)) {
            take("string", stringEnd(text, i + 1, plainBackslash && /[nN]/.test(char)), "a string never ends");
        } else if (next === "&" && /[uU]/.test(char) && text[i + 2] === "'") {
            take("string", stringEnd(text, i + 2, plainBackslash), "a string never ends");
        } else if (next === "&" && /[uU]/.test(char) && text[i + 2] === "\"") {
            take("quoted-identifier", identifierEnd(text, i + 2), "a quoted identifier never ends");
        } else if (IDENT_START.test(char)) {
            let end = i + 1;
            while (end < text.length && IDENT_PART.test(text[end])) end++;
            code(end);
        } else if (char >= "0" && char <= "9") {
            checkRunOn();
            code(i + (matchAt(NUMBER_RUN, text, i)?.length ?? 1));
        } else if (char === "$") {
            const parameter = matchAt(PARAMETER, text, i);
            const tag = parameter ? undefined : matchAt(DOLLAR_TAG, text, i);
            if (parameter) {
                take("parameter", i + parameter.length, "");
                checkRunOn();
            } else if (tag) {
                const close = text.indexOf(tag, i + tag.length);
                take("dollar-quoted", close === -1 ? undefined : close + tag.length, "a dollar-quoted string never ends");
            } else {
                code(i + 1);
            }
        } else {
            code(i + 1);
        }
    }
    return doubt === undefined ? { spans } : { spans, doubt };
}

/**
 * `text` with every span of `kinds` left out, for a search of its words that
 * must not find one inside a literal. Text that cannot be read with certainty
 * comes back whole.
 */
export function withoutSpans(text: string, kinds: readonly SqlSpanKind[]): string {
    const { spans, doubt } = readSql(text);
    if (doubt) return text;
    return spans.map(({ kind, start, end }) => kinds.includes(kind) ? " " : text.slice(start, end)).join("");
}
