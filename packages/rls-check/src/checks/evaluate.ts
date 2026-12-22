/**
 * What a policy expression comes to for one kind of caller.
 *
 * The shapes in `policy-anonymous-tautology` are recognised by how they are
 * written, and a clause written any other way — an `OR`, a `coalesce`, reversed
 * operands, a role list — was read as "something we do not understand" and passed
 * in silence, open or not. This reads the expression instead: with the caller's
 * identity filled in and every column unknown, is it still certainly true? Then
 * it is true for every row, however it is spelled.
 *
 * It answers only when certain. A subquery over a table, a function it does not
 * know, a syntax it does not parse: each is `unknown`, and an expression that
 * depends on one is not reported.
 */
import type { DbRelation } from "../types";

import { matchParen, tokenize, type SqlToken } from "./sql";

export type Value =
    | { kind: "null" }
    | { kind: "bool"; value: boolean }
    | { kind: "num"; value: number }
    | { kind: "text"; value: string }
    | { kind: "array"; items: Value[] }
    /** A claim set; `rest` is what a claim it does not list reads as. */
    | { kind: "json"; fields: Record<string, Value>; rest: Value }
    /** The id of some signed-in caller: itself, and none of the literals a policy names. */
    | { kind: "caller" }
    /**
     * `key` names what is unknown, so that `x IS NULL OR x IS NOT NULL` is seen
     * to be true whatever `x` is; `negated` marks its opposite.
     */
    | { kind: "unknown"; nonNull: boolean; key?: string; negated?: boolean };

/** Who is asking: what the identity functions and settings return for them. */
export interface World {
    /** By function name, e.g. `cora.uid`. */
    calls: Record<string, Value>;
    /** By setting name, e.g. `request.jwt.claims`. */
    settings: Record<string, Value>;
    currentUser?: string;
}

export const NULL: Value = { kind: "null" };
export const UNKNOWN: Value = { kind: "unknown", nonNull: false };
const PRESENT: Value = { kind: "unknown", nonNull: true };
export const text = (value: string): Value => ({ kind: "text", value });
export const bool = (value: boolean): Value => ({ kind: "bool", value });

const NOBODY: World = { calls: {}, settings: {} };

/** Is `expr` true for every row when `world` is asking? */
export function isAlwaysTrueFor(expr: string | null | undefined, world: World, rel?: DbRelation): boolean {
    if (expr == null) return false;
    const value = evaluate(expr, world, rel);
    return value.kind === "bool" && value.value;
}

/**
 * Is `expr` true whatever the row and whoever the caller?
 *
 * `true`, `NOT false`, `1 = 1`, `true OR x`, `(SELECT true)`, `x IS NULL OR x IS
 * NOT NULL` — and, given the table, a null test on a column that is NOT NULL.
 * Never a match on the text: `(is_public = true AND owner = auth.uid())` contains
 * `true` and is a scoped policy.
 */
export const isUnconditionalTrue = (expr: string | null | undefined, rel?: DbRelation): boolean =>
    isAlwaysTrueFor(expr, NOBODY, rel);

/** Does `expr` look at any row: a column, or a subquery over a table? */
export function readsData(expr: string): boolean {
    const evaluator = new Evaluator(tokenize(expr), NOBODY, undefined);
    try {
        evaluator.whole();
    } catch (error) {
        if (!(error instanceof Unreadable)) throw error;
    }
    return evaluator.sawData;
}

function evaluate(expr: string, world: World, rel?: DbRelation): Value {
    try {
        return new Evaluator(tokenize(expr), world, rel).whole();
    } catch (error) {
        if (error instanceof Unreadable) return UNKNOWN;
        throw error;
    }
}

/** Syntax this does not read. Never leaves this module: it means `unknown`. */
class Unreadable extends Error {}

// ---------------------------------------------------------------------------
// Three-valued logic, with "cannot tell" beside NULL
// ---------------------------------------------------------------------------

const isBool = (v: Value, value: boolean): boolean => v.kind === "bool" && v.value === value;
const isPresent = (v: Value): boolean => (v.kind === "unknown" ? v.nonNull : v.kind !== "null");

function not(v: Value): Value {
    if (v.kind === "bool") return bool(!v.value);
    if (v.kind === "unknown") return { ...v, negated: !v.negated };
    return NULL;
}

function or(a: Value, b: Value): Value {
    if (isBool(a, true) || isBool(b, true)) return bool(true);
    if (isBool(a, false)) return b;
    if (isBool(b, false)) return a;
    if (a.kind === "null" && b.kind === "null") return NULL;
    if (a.kind === "unknown" && b.kind === "unknown" && a.key !== undefined && a.key === b.key) {
        if (Boolean(a.negated) === Boolean(b.negated)) return a;
        if (a.nonNull && b.nonNull) return bool(true);
    }
    return { kind: "unknown", nonNull: isPresent(a) && isPresent(b) };
}

const and = (a: Value, b: Value): Value => not(or(not(a), not(b)));

function equals(a: Value, b: Value): Value {
    if (a.kind === "null" || b.kind === "null") return NULL;
    if (a.kind === "caller" && b.kind === "caller") return bool(true);
    if (a.kind === "caller" || b.kind === "caller") {
        return (a.kind === "caller" ? b : a).kind === "text" ? bool(false) : unknownUnlessNull(a, b);
    }
    if (a.kind === "text" && b.kind === "text") return bool(a.value === b.value);
    if (a.kind === "num" && b.kind === "num") return bool(a.value === b.value);
    if (a.kind === "bool" && b.kind === "bool") return bool(a.value === b.value);
    // A setting holding a claim set is not the empty string.
    if (a.kind === "json" && b.kind === "text" && b.value === "") return bool(false);
    if (b.kind === "json" && a.kind === "text" && a.value === "") return bool(false);
    // `is_public = true` is `is_public`.
    if (a.kind === "unknown" && b.kind === "bool") return b.value ? a : not(a);
    if (b.kind === "unknown" && a.kind === "bool") return a.value ? b : not(b);
    if (a.kind === "unknown" && b.kind === "unknown" && a.key !== undefined && a.key === b.key
        && Boolean(a.negated) === Boolean(b.negated) && a.nonNull) {
        return bool(true);
    }
    return unknownUnlessNull(a, b);
}

/** A comparison nobody can settle, keyed so that its own negation is recognised. */
function unknownUnlessNull(a: Value, b: Value): Value {
    const key = comparisonKey(a, b) ?? comparisonKey(b, a);
    return { kind: "unknown", nonNull: isPresent(a) && isPresent(b), ...(key ? { key } : {}) };
}

function comparisonKey(a: Value, b: Value): string | undefined {
    if (a.kind !== "unknown" || a.key === undefined) return undefined;
    if (b.kind === "text" || b.kind === "num") return `${a.key} = ${b.kind} ${b.value}`;
    return undefined;
}

function isNull(v: Value): Value {
    if (v.kind === "null") return bool(true);
    if (isPresent(v)) return bool(false);
    const key = v.kind === "unknown" && v.key !== undefined ? `${v.key} is null` : undefined;
    return { kind: "unknown", nonNull: true, ...(key ? { key } : {}) };
}

function ordered(op: string, a: Value, b: Value): Value {
    if (a.kind === "null" || b.kind === "null") return NULL;
    if (a.kind === "num" && b.kind === "num") {
        switch (op) {
            case "<": return bool(a.value < b.value);
            case ">": return bool(a.value > b.value);
            case "<=": return bool(a.value <= b.value);
            default: return bool(a.value >= b.value);
        }
    }
    // Text order depends on the collation, except against the empty string.
    const isText = (v: Value): boolean => v.kind === "text" || v.kind === "caller";
    const isEmpty = (v: Value): boolean => v.kind === "text" && v.value === "";
    if (isText(a) && isEmpty(b)) {
        if (op === ">") return bool(!isEmpty(a));
        if (op === ">=") return bool(true);
    }
    if (isEmpty(a) && isText(b)) {
        if (op === "<") return bool(!isEmpty(b));
        if (op === "<=") return bool(true);
    }
    return unknownUnlessNull(a, b);
}

/** `x = ANY (…)` and `x <> ALL (…)`, one element at a time. */
function quantified(op: "=" | "<>", every: boolean, left: Value, list: Value): Value {
    if (list.kind === "null") return NULL;
    if (list.kind !== "array") return UNKNOWN;
    const results = list.items.map((item) => (op === "=" ? equals(left, item) : not(equals(left, item))));
    return every
        ? results.reduce(and, bool(true))
        : results.reduce(or, bool(false));
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

const TEXT_TYPES = new Set(["text", "varchar", "character varying", "name", "bpchar", "character", "citext"]);
const NUMBER_TYPES = new Set([
    "int", "int2", "int4", "int8", "integer", "bigint", "smallint", "numeric", "decimal", "real", "double precision"
]);
const INTEGER_TYPES = new Set(["int", "int2", "int4", "int8", "integer", "bigint", "smallint"]);
const KEEPS_VALUE = new Set([...TEXT_TYPES, "uuid", "boolean", "bool"]);
const UUID = /^[0-9a-f]{8}-?(?:[0-9a-f]{4}-?){3}[0-9a-f]{12}$/i;
const TRUE_WORDS = ["t", "true", "y", "yes", "on", "1"];
const FALSE_WORDS = ["f", "false", "n", "no", "off", "0"];

function cast(v: Value, type: string): Value {
    if (v.kind === "null") return v;
    // The key names a value, so it survives only a cast that keeps the value.
    if (v.kind === "unknown") return KEEPS_VALUE.has(type) ? v : { kind: "unknown", nonNull: v.nonNull };
    if (type.endsWith("[]")) {
        if (v.kind === "array") return v;
        const literal = v.kind === "text" ? /^\{([^"\\{}]*)\}$/.exec(v.value) : null;
        if (!literal) return PRESENT;
        return { kind: "array", items: literal[1] === "" ? [] : literal[1].split(",").map((item) => text(item.trim())) };
    }
    if (type === "json" || type === "jsonb") return v.kind === "json" ? v : PRESENT;
    if (v.kind === "caller") return TEXT_TYPES.has(type) || type === "uuid" ? v : PRESENT;
    if (v.kind === "json" || v.kind === "array") return PRESENT;
    const sized = /^(?:varchar|character varying)\((\d+)\)$/.exec(type);
    if (sized) return text(String(v.value).slice(0, Number(sized[1])));
    if (TEXT_TYPES.has(type)) return text(String(v.value));
    if (type === "boolean" || type === "bool") {
        if (v.kind === "bool") return v;
        const word = String(v.value).trim().toLowerCase();
        return TRUE_WORDS.includes(word) ? bool(true) : FALSE_WORDS.includes(word) ? bool(false) : UNKNOWN;
    }
    if (NUMBER_TYPES.has(type)) {
        const n = v.kind === "bool" ? Number(v.value) : Number(v.value === "" ? NaN : v.value);
        const exact = Number.isFinite(n) && (Number.isInteger(n) || !INTEGER_TYPES.has(type));
        return exact ? { kind: "num", value: n } : UNKNOWN;
    }
    // `'anonymous'::uuid` raises, so the caller gets an error and not a row.
    if (type === "uuid") return v.kind === "text" && UUID.test(v.value) ? text(v.value.toLowerCase()) : UNKNOWN;
    return PRESENT;
}

// ---------------------------------------------------------------------------
// Reading and evaluating, in Postgres's order of precedence
// ---------------------------------------------------------------------------

const COMPARISONS = ["=", "<>", "!=", "<", ">", "<=", ">="];
/** The words a multi-word type name continues with after `::`. */
const TYPE_CONTINUATIONS = new Set(["varying", "precision", "with", "without", "time", "zone"]);
const NEVER_NULL_CALLS = new Set([
    "now", "clock_timestamp", "statement_timestamp", "transaction_timestamp", "gen_random_uuid", "random"
]);
const ROLE_WORDS = new Set(["current_user", "session_user", "current_role", "user"]);
const TIME_WORDS = new Set(["current_date", "current_time", "current_timestamp", "localtime", "localtimestamp"]);

class Evaluator {
    private i = 0;
    sawData = false;

    constructor(
        private readonly tokens: SqlToken[],
        private readonly world: World,
        private readonly rel: DbRelation | undefined
    ) {}

    whole(): Value {
        const value = this.disjunction();
        if (this.i < this.tokens.length) throw new Unreadable();
        return value;
    }

    private at(kind: SqlToken["kind"], value: string, ahead = 0): boolean {
        const t = this.tokens[this.i + ahead];
        return t !== undefined && t.kind === kind && t.value === value && !(kind === "ident" && t.quoted);
    }

    private word(value: string, ahead = 0): boolean {
        return this.at("ident", value, ahead);
    }

    private take(kind: SqlToken["kind"], value: string): boolean {
        if (!this.at(kind, value)) return false;
        this.i++;
        return true;
    }

    private expect(kind: SqlToken["kind"], value: string): void {
        if (!this.take(kind, value)) throw new Unreadable();
    }

    private disjunction(): Value {
        let left = this.conjunction();
        while (this.take("ident", "or")) left = or(left, this.conjunction());
        return left;
    }

    private conjunction(): Value {
        let left = this.negation();
        while (this.take("ident", "and")) left = and(left, this.negation());
        return left;
    }

    private negation(): Value {
        return this.take("ident", "not") ? not(this.negation()) : this.isTest();
    }

    private isTest(): Value {
        let value = this.comparison();
        while (this.take("ident", "is")) {
            const negated = this.take("ident", "not");
            let result: Value;
            if (this.take("ident", "null")) result = isNull(value);
            else if (this.take("ident", "true")) result = isWord(value, true);
            else if (this.take("ident", "false")) result = isWord(value, false);
            else if (this.take("ident", "distinct")) {
                this.expect("ident", "from");
                result = not(sameOrBothNull(value, this.comparison()));
            } else throw new Unreadable();
            value = negated ? not(result) : result;
        }
        return value;
    }

    private comparison(): Value {
        const left = this.operators();
        const op = this.tokens[this.i];

        const negatedIn = this.word("not") && this.word("in", 1);
        if (negatedIn || this.word("in")) {
            this.i += negatedIn ? 2 : 1;
            const list = this.list();
            return negatedIn ? quantified("<>", true, left, list) : quantified("=", false, left, list);
        }
        if (op?.kind !== "op" || !COMPARISONS.includes(op.value)) return left;
        this.i++;

        const every = this.word("all");
        if (every || this.word("any") || this.word("some")) {
            this.i++;
            const list = this.word("select", 1) ? this.setOf() : this.parenthesised();
            if (op.value === "=") return quantified("=", every, left, list);
            if (op.value === "<>" || op.value === "!=") return quantified("<>", every, left, list);
            return UNKNOWN;
        }
        const right = this.operators();
        if (op.value === "=") return equals(left, right);
        if (op.value === "<>" || op.value === "!=") return not(equals(left, right));
        return ordered(op.value, left, right);
    }

    /** `IN (a, b)`, which Postgres stores as `= ANY (ARRAY[…])`; a subquery is unknown. */
    private list(): Value {
        if (this.word("select", 1)) return this.setOf();
        this.expect("punct", "(");
        const items = this.items(")");
        return { kind: "array", items };
    }

    private items(close: string): Value[] {
        const items: Value[] = [];
        if (this.take("punct", close)) return items;
        do items.push(this.disjunction()); while (this.take("punct", ","));
        this.expect("punct", close);
        return items;
    }

    /** Every operator binding tighter than a comparison. */
    private operators(): Value {
        let left = this.postfix();
        for (let op = this.tokens[this.i]; op?.kind === "op" && !COMPARISONS.includes(op.value); op = this.tokens[this.i]) {
            this.i++;
            left = binary(op.value, left, this.postfix());
        }
        return left;
    }

    private postfix(): Value {
        let value = this.atom();
        for (;;) {
            if (this.take("op", "::")) value = cast(value, this.typeName());
            else if (this.take("ident", "collate")) this.i++;
            else return value;
        }
    }

    private typeName(): string {
        const first = this.tokens[this.i++];
        if (first?.kind !== "ident") throw new Unreadable();
        let name = first.value;
        while (this.take("punct", ".")) name = this.tokens[this.i++]?.value ?? "";
        // `varchar(10)`, `numeric(10, 2)`: a size can cut the value, so it stays
        // in the name.
        const size = (): void => {
            if (!this.at("punct", "(")) return;
            const from = this.i;
            this.skipParens();
            name += this.tokens.slice(from, this.i).map((t) => t.value).join("");
        };
        size();
        for (let t = this.tokens[this.i]; t?.kind === "ident" && TYPE_CONTINUATIONS.has(t.value); t = this.tokens[this.i]) {
            name += ` ${t.value}`;
            this.i++;
            size();
        }
        while (this.at("punct", "[") && this.at("punct", "]", 1)) {
            this.i += 2;
            name += "[]";
        }
        return name;
    }

    private skipParens(): Value {
        const close = this.at("punct", "(") ? matchParen(this.tokens, this.i) : -1;
        if (close === -1) throw new Unreadable();
        this.i = close + 1;
        return UNKNOWN;
    }

    /** `IN (SELECT …)`: whatever the table holds. */
    private setOf(): Value {
        this.sawData = true;
        return this.skipParens();
    }

    private parenthesised(): Value {
        this.expect("punct", "(");
        const value = this.disjunction();
        this.expect("punct", ")");
        return value;
    }

    private atom(): Value {
        const t = this.tokens[this.i];
        if (!t) throw new Unreadable();

        if (t.kind === "punct" && t.value === "(") {
            return this.word("select", 1) ? this.subquery(false) : this.parenthesised();
        }
        this.i++;
        if (t.kind === "string") {
            return t.value.startsWith("'") ? text(t.value.slice(1, -1).replace(/''/g, "'")) : PRESENT;
        }
        if (t.kind === "number") return { kind: "num", value: Number(t.value) };
        if (t.kind !== "ident") throw new Unreadable();
        if (!t.quoted) {
            if (t.value === "true" || t.value === "false") return bool(t.value === "true");
            if (t.value === "null") return NULL;
            if (t.value === "case") return this.caseOf();
            if (t.value === "exists") return this.subquery(true);
            if (t.value === "array" && this.take("punct", "[")) return { kind: "array", items: this.items("]") };
            if (ROLE_WORDS.has(t.value) && !this.at("punct", ".")) {
                return this.world.currentUser !== undefined && t.value !== "session_user" ? text(this.world.currentUser) : PRESENT;
            }
            if (TIME_WORDS.has(t.value)) return PRESENT;
        }
        return this.named(t.value);
    }

    /** A column, or a call. */
    private named(first: string): Value {
        const parts = [first];
        while (this.take("punct", ".")) {
            const next = this.tokens[this.i++];
            if (next?.kind !== "ident") throw new Unreadable();
            parts.push(next.value);
        }
        if (this.at("punct", "(")) return this.call(parts.filter((part, i) => i > 0 || part !== "pg_catalog").join("."));

        this.sawData = true;
        const name = parts[parts.length - 1];
        const column = this.rel?.columns.find((c) => c.name === name);
        return { kind: "unknown", nonNull: column?.notNull ?? false, key: `column ${name}` };
    }

    private call(name: string): Value {
        const open = this.i;
        let args: Value[];
        try {
            this.i++;
            args = this.items(")");
        } catch (error) {
            // `extract(epoch FROM x)`, `count(DISTINCT x)`: its own syntax.
            if (!(error instanceof Unreadable)) throw error;
            this.i = open;
            return this.skipParens();
        }
        const [a, b] = args;
        switch (name) {
            case "coalesce": return coalesce(args);
            case "nullif": {
                if (args.length !== 2) return UNKNOWN;
                const same = equals(a, b);
                if (isBool(same, true)) return NULL;
                return isBool(same, false) || same.kind === "null" ? a : UNKNOWN;
            }
            case "lower": case "upper": case "btrim": case "ltrim": case "rtrim":
                if (args.length !== 1) return UNKNOWN;
                if (a.kind !== "text") return a.kind === "caller" || a.kind === "null" ? a : UNKNOWN;
                return text(name === "lower" ? a.value.toLowerCase()
                    : name === "upper" ? a.value.toUpperCase()
                        : name === "btrim" ? a.value.replace(/^ +| +$/g, "")
                            : a.value.replace(name === "ltrim" ? /^ +/ : / +$/, ""));
            case "length": case "char_length": case "character_length":
                // An id is a uuid's 36 characters; what matters is that it is not 0.
                if (a?.kind === "caller") return { kind: "num", value: 36 };
                return a?.kind === "text" ? { kind: "num", value: a.value.length } : a?.kind === "null" ? NULL : UNKNOWN;
            case "string_to_array":
                if (a?.kind !== "text" || b?.kind !== "text" || b.value === "" || args.length !== 2) return UNKNOWN;
                return { kind: "array", items: a.value === "" ? [] : a.value.split(b.value).map(text) };
            case "current_setting":
                return (a?.kind === "text" ? this.world.settings[a.value.toLowerCase()] : undefined) ?? UNKNOWN;
            default:
                if (args.length === 0) {
                    const known = this.world.calls[name];
                    if (known) return known;
                    return { kind: "unknown", nonNull: NEVER_NULL_CALLS.has(name), key: `call ${name}` };
                }
                return UNKNOWN;
        }
    }

    /**
     * `(SELECT <expr>)`, which is how a caller call is written to run once per
     * query, and `EXISTS (SELECT … WHERE <expr>)` with no table in it. With a
     * table, the answer is in the data.
     */
    private subquery(exists: boolean): Value {
        const close = this.at("punct", "(") ? matchParen(this.tokens, this.i) : -1;
        if (close === -1) throw new Unreadable();
        const unknown: Value = exists ? PRESENT : UNKNOWN;
        try {
            this.i++;
            this.expect("ident", "select");
            const value = this.disjunction();
            if (this.take("ident", "as")) this.i++;
            const holds = this.take("ident", "where") ? this.disjunction() : bool(true);
            if (this.i !== close) {
                this.sawData = true;
                return unknown;
            }
            if (isBool(holds, true)) return exists ? bool(true) : value;
            if (isBool(holds, false) || holds.kind === "null") return exists ? bool(false) : NULL;
            return unknown;
        } catch (error) {
            if (!(error instanceof Unreadable)) throw error;
            this.sawData = true;
            return unknown;
        } finally {
            this.i = close + 1;
        }
    }

    private caseOf(): Value {
        const subject = this.word("when") ? undefined : this.disjunction();
        const possible: Value[] = [];
        let settled = false;
        while (this.take("ident", "when")) {
            const test = this.disjunction();
            const holds = subject ? equals(subject, test) : test;
            this.expect("ident", "then");
            const value = this.disjunction();
            if (settled || isBool(holds, false) || holds.kind === "null") continue;
            possible.push(value);
            settled = isBool(holds, true);
        }
        const otherwise = this.take("ident", "else") ? this.disjunction() : NULL;
        this.expect("ident", "end");
        if (!settled) possible.push(otherwise);
        return possible.every((v) => isBool(v, true)) ? bool(true)
            : possible.every((v) => isBool(v, false)) ? bool(false)
                : possible.length === 1 ? possible[0] : UNKNOWN;
    }
}

function coalesce(args: Value[]): Value {
    const present = args.filter((arg) => arg.kind !== "null");
    if (present.length === 0) return NULL;
    if (isPresent(present[0])) return present[0];
    return present.length === 1 ? present[0] : { kind: "unknown", nonNull: present.some(isPresent) };
}

/** `IS TRUE` / `IS FALSE`: never NULL. */
function isWord(v: Value, value: boolean): Value {
    if (v.kind === "bool") return bool(v.value === value);
    if (v.kind === "null") return bool(false);
    return { kind: "unknown", nonNull: true };
}

/** `IS NOT DISTINCT FROM`: equality in which NULL is a value. */
function sameOrBothNull(a: Value, b: Value): Value {
    if (a.kind === "null") return isNull(b);
    if (b.kind === "null") return isNull(a);
    const same = equals(a, b);
    return same.kind === "null" ? UNKNOWN : same.kind === "unknown" ? PRESENT : same;
}

function binary(op: string, a: Value, b: Value): Value {
    if (a.kind === "null" || b.kind === "null") return NULL;
    switch (op) {
        case "||":
            if (a.kind === "text" && b.kind === "text") return text(a.value + b.value);
            return { kind: "unknown", nonNull: isPresent(a) && isPresent(b) };
        case "->": case "->>": case "#>>": {
            if (a.kind !== "json" || b.kind !== "text") return UNKNOWN;
            const path = op === "#>>" ? b.value.replace(/^\{|\}$/g, "").split(",") : [b.value];
            const field = Object.hasOwn(a.fields, path[0]) ? a.fields[path[0]] : a.rest;
            if (path.length > 1) return field.kind === "null" ? NULL : UNKNOWN;
            return op === "->" || field.kind !== "bool" ? field : text(String(field.value));
        }
        case "&&": return overlap(a, b);
        case "@>": return contains(a, b);
        case "<@": return contains(b, a);
        case "~~":
            if (b.kind === "text" && /^%+$/.test(b.value) && isPresent(a)) return bool(true);
            return { kind: "unknown", nonNull: isPresent(a) && isPresent(b) };
        default: return UNKNOWN;
    }
}

const literals = (v: Value): string[] | null =>
    v.kind === "array" && v.items.every((item) => item.kind === "text")
        ? v.items.flatMap((item) => (item.kind === "text" ? [item.value] : []))
        : null;

function overlap(a: Value, b: Value): Value {
    const [left, right] = [literals(a), literals(b)];
    if (left?.length === 0 || right?.length === 0) return isPresent(a) && isPresent(b) ? bool(false) : UNKNOWN;
    if (!left || !right) return UNKNOWN;
    return bool(left.some((item) => right.includes(item)));
}

function contains(outer: Value, inner: Value): Value {
    const [all, wanted] = [literals(outer), literals(inner)];
    if (!all || !wanted) return UNKNOWN;
    return bool(wanted.every((item) => all.includes(item)));
}
