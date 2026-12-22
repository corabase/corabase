/**
 * Supabase's row-level security policies as `rls` rules.
 *
 * A Supabase policy is one of three gates. The role the request runs as must
 * hold the table privilege, the policy must name that role in its `TO`, and
 * then its expression decides the row. Corabase has the last gate only: every
 * request runs as `cora_user`, which holds every privilege. So the first two
 * become a condition on who is calling, and a rule never admits a caller one
 * of them kept out. A clause the policy leaves out is read as Postgres reads
 * it, which is not as `true`.
 *
 * A policy that cannot be written down exactly closes its whole table.
 */
import { policy as expr, type PolicyExpression, type SecurityOperation, type SecurityRule, type SecurityRuleBase } from "@corabase/types";
import type { PolicyRow } from "../introspect-db-logic";
import { API_ROLES, COMMANDS, type ApiRole, type Command, type TableGrants } from "./catalogue";
import type { AnalysedSql, Helper, SqlAnalyser } from "./analyse";
import { normalizeSql, quoteName, stripParens } from "./sql-tokens";

/** One policy, translated or not. */
export interface TranslatedPolicy {
    name: string;
    /** `CREATE POLICY …`, as the source has it. */
    original: string;
    /** The rules that stand for it. Empty when `problems` is not, or when it served no API caller. */
    rules: SecurityRule[];
    /** Why it could not be translated. */
    problems: string[];
    /** Something the reader should know about a policy that did translate. */
    note?: string;
    functions: Set<string>;
    relations: Set<string>;
    helpers: Set<Helper>;
    extensions: Set<string>;
    /** Who it can admit, for the commands it covers. */
    callers: ApiRole[];
}

/** Who a permissive policy admits, or whom a restrictive one binds. */
type Callers = "everyone" | "signed-in" | "signed-out" | "nobody";

function callersOf(roles: readonly ApiRole[]): Callers {
    const anon = roles.includes("anon");
    const authenticated = roles.includes("authenticated");
    return anon && authenticated ? "everyone" : authenticated ? "signed-in" : anon ? "signed-out" : "nobody";
}

/** The policy as SQL, for the report. */
export function policySql(schema: string, row: PolicyRow): string {
    return `CREATE POLICY ${quoteName(row.policy_name)} ON ${quoteName(schema)}.${quoteName(row.table_name)}` +
        (row.permissive.toUpperCase() === "RESTRICTIVE" ? " AS RESTRICTIVE" : "") +
        ` FOR ${row.cmd.toUpperCase()} TO ${row.roles.map(role => role === "public" ? role : quoteName(role)).join(", ")}` +
        (row.qual !== null ? ` USING (${row.qual})` : "") +
        (row.with_check !== null ? ` WITH CHECK (${row.with_check})` : "") + ";";
}

const TRUE = "true";
const FALSE = "false";
const CALLER_ID = String.raw`(?:\( select auth \. uid \( \)(?: as uid)? \)|auth \. uid \( \))`;
const CALLER_ROLE = String.raw`(?:\( select auth \. role \( \)(?: as role)? \)|auth \. role \( \))`;
const SIGNED_IN = new RegExp(`^(?:${CALLER_ID} is not null|${CALLER_ROLE} = 'authenticated'(?: : : text)?)$`);
const OWNER = new RegExp(`^(?:${CALLER_ID} = ("?[^\\s.()"]+"?)|("?[^\\s.()"]+"?) = ${CALLER_ID})$`);

/** What a clause says when it is one of the shapes a rule has a name for. */
type Shape = { kind: "true" } | { kind: "false" } | { kind: "signed-in" } | { kind: "owner"; column: string } | { kind: "sql" };

function shapeOf(clause: string): Shape {
    const text = normalizeSql(stripParens(clause));
    if (text === TRUE) return { kind: "true" };
    if (text === FALSE) return { kind: "false" };
    if (SIGNED_IN.test(text)) return { kind: "signed-in" };
    const owner = OWNER.exec(text);
    const column = owner?.[1] ?? owner?.[2];
    return column !== undefined ? { kind: "owner", column } : { kind: "sql" };
}

/** `email()` tested for absence: an unverified caller has one in Supabase and none here. */
const MISSING_EMAIL = /\bcoalesce \( (?:\( select )?(?:supabase|auth) \. email|\. email \( \)(?: as email)?(?: \))*(?: : : text)?(?: \))* is (?:null|not distinct|distinct)|\bdistinct from (?:\( )*(?:select )?(?:supabase|auth) \. email/;

const sameShape = (a: Shape, b: Shape): boolean =>
    a.kind === b.kind && a.kind !== "sql" && (a.kind !== "owner" || (b.kind === "owner" && a.column === b.column));

/** What a table's policies are translated against. */
export interface PolicyContext {
    schema: string;
    analyser: SqlAnalyser;
    grants: TableGrants | undefined;
    roleMembers: ReadonlyMap<string, ApiRole[]>;
    /** The row key of a uuid column, for `ownerField`; `undefined` for any other column. */
    uuidKey: (column: string) => string | undefined;
    /** Whether another permissive policy shows a row to UPDATE. */
    updatable: boolean;
}

/** Translate one policy. */
export function translatePolicy(row: PolicyRow, context: PolicyContext): TranslatedPolicy {
    const problems = new Set<string>();
    const out: TranslatedPolicy = {
        name: row.policy_name,
        original: policySql(context.schema, row),
        rules: [],
        problems: [],
        functions: new Set(),
        relations: new Set(),
        helpers: new Set(),
        extensions: new Set(),
        callers: []
    };
    const restrictive = row.permissive.toUpperCase() === "RESTRICTIVE";

    const named = new Set<ApiRole>();
    for (const role of row.roles) {
        const members = context.roleMembers.get(role);
        if (!members) problems.add(`is for the role "${role}", whose members could not be read`);
        for (const member of members ?? []) named.add(member);
    }

    // Which callers it reaches, per command.
    const cmd = row.cmd.toLowerCase();
    const commands = COMMANDS.filter(command => cmd === "all" || cmd === command);
    if (commands.length === 0) problems.add(`is for "${row.cmd}", which is not a command this reads`);
    const groups = new Map<Callers, Command[]>();
    for (const command of commands) {
        const reached = API_ROLES.filter(role => {
            if (!named.has(role)) return false;
            // A restrictive policy only ever takes away: whether the role also
            // lacks the privilege changes nothing it must refuse.
            if (restrictive) return true;
            const grant = context.grants?.grants[role][command] ?? "none";
            if (grant === "columns") {
                problems.add(`lets "${role}" ${command} only some columns of the table (a column-level GRANT), and a rule covers whole rows`);
            }
            return grant === "table";
        });
        for (const role of reached) if (!out.callers.includes(role)) out.callers.push(role);
        const callers = callersOf(reached);
        groups.set(callers, [...(groups.get(callers) ?? []), command]);
    }

    const using = row.qual;
    const check = row.with_check;
    const analysed = new Map<string, AnalysedSql>();
    for (const clause of [using, check]) {
        if (clause === null) continue;
        const result = context.analyser.analyse(clause, "policy");
        analysed.set(clause, result);
        for (const problem of result.problems) problems.add(problem);
        if (result.helpers.has("email") && MISSING_EMAIL.test(normalizeSql(result.sql))) {
            problems.add("admits a caller who has no email, and here one who has not verified theirs counts as having none");
        }
        for (const fn of result.functions) out.functions.add(fn);
        for (const relation of result.relations) out.relations.add(relation);
        for (const extension of result.extensions) out.extensions.add(extension);
    }

    if (problems.size > 0) {
        out.problems = [...problems];
        return out;
    }
    const live = [...groups].filter(([callers]) => callers !== "nobody");
    if (live.length === 0) {
        const roles = row.roles.map(role => `"${role}"`).join(", ");
        out.note = named.size === 0
            ? `served only ${roles}, which no API request runs as; the server's own code reaches every row`
            : "admitted nobody: its roles hold no privilege on the table";
        return out;
    }

    // A quoted column is matched by its own name.
    const ownerKey = (shape: Shape): string | undefined =>
        shape.kind === "owner" ? context.uuidKey(shape.column.replace(/^"|"$/g, "")) : undefined;
    const usingHelpers = (clause: string): string => {
        const result = analysed.get(clause);
        for (const helper of result?.helpers ?? []) out.helpers.add(helper);
        return result?.sql ?? clause;
    };
    const expression = (clause: string): PolicyExpression => {
        const shape = shapeOf(clause);
        if (shape.kind === "true") return expr.true();
        if (shape.kind === "false") return expr.false();
        if (shape.kind === "signed-in") return expr.authenticated();
        const key = ownerKey(shape);
        if (key !== undefined) return expr.compare(expr.field(key), "eq", expr.authUid());
        return expr.raw(usingHelpers(clause));
    };

    // A clause left out is not a clause that is true. Without a USING, a
    // permissive policy shows no row to SELECT, UPDATE or DELETE and a
    // restrictive one hides none; without either clause it says nothing at all.
    const parts: { callers: Callers; covered: Command[]; main: string; second?: string }[] = [];
    for (const [callers, covered] of live) {
        if (using !== null) {
            const second = check !== null && normalizeSql(using) !== normalizeSql(check) ? check : undefined;
            parts.push({ callers, covered, main: using, ...(second !== undefined ? { second } : {}) });
            continue;
        }
        if (check === null) continue;
        if (covered.includes("insert")) parts.push({ callers, covered: ["insert"], main: check });
        // The new row of an UPDATE is still checked: a restrictive policy binds
        // it, and a permissive one widens what another policy's rows may become.
        if (covered.includes("update") && (restrictive || context.updatable)) {
            parts.push({ callers, covered: ["update"], main: restrictive ? TRUE : FALSE, second: check });
        }
    }
    if (parts.length === 0) {
        out.callers = [];
        out.note = check === null
            ? `${restrictive ? "restricted nothing" : "admitted no row"}: it has neither a USING nor a WITH CHECK clause`
            : `${restrictive ? "restricted nothing" : "admitted no row"}: it has no USING clause`;
        return out;
    }

    for (const { callers, covered, main, second } of parts) {
        const operations: SecurityOperation[] = covered.length === COMMANDS.length ? ["all"] : [...covered];
        const base: SecurityRuleBase = {
            name: parts.length > 1 ? `${row.policy_name} (${covered.join(", ")})` : row.policy_name,
            ...(operations.length === 1 ? { operation: operations[0] } : { operations }),
            ...(restrictive ? { mode: "restrictive" } : {})
        };
        const mainShape = shapeOf(main);
        const plain = second === undefined || sameShape(mainShape, shapeOf(second));

        if (restrictive) {
            const bound = (clause: string): PolicyExpression => expr.or(
                // A restrictive policy compiles TO PUBLIC, so it would bind the
                // server and administrators too; on Supabase service_role skips it.
                expr.serverContext(),
                expr.rolesOverlap(["admin"]),
                ...(callers === "signed-in" ? [expr.not(expr.authenticated())] : callers === "signed-out" ? [expr.authenticated()] : []),
                expression(clause)
            );
            out.rules.push({ ...base, condition: main === TRUE ? expr.true() : bound(main), ...(second !== undefined ? { check: bound(second) } : {}) });
            continue;
        }
        if (callers === "signed-out") {
            const signedOut = (clause: string): PolicyExpression => {
                const own = expression(clause);
                const test = expr.not(expr.authenticated());
                return own.kind === "true" ? test : expr.and(test, own);
            };
            // The server's own context is not a signed-out visitor, but the
            // baseline already gives it every row.
            out.rules.push({ ...base, condition: signedOut(main), ...(second !== undefined ? { check: signedOut(second) } : {}) });
            continue;
        }
        if (plain && (mainShape.kind === "true" || mainShape.kind === "signed-in")) {
            out.rules.push(callers === "signed-in" || mainShape.kind === "signed-in" ? { ...base, access: "authenticated" } : { ...base, access: "public" });
            continue;
        }
        const owner = plain ? ownerKey(mainShape) : undefined;
        if (owner !== undefined) {
            // No uuid equals the id of a signed-out caller: ownership implies signed in.
            out.rules.push({ ...base, ownerField: owner });
            continue;
        }
        const access = callers === "signed-in" ? "authenticated" : "public";
        out.rules.push({ ...base, access, condition: expression(main), ...(second !== undefined ? { check: expression(second) } : {}) });
    }
    return out;
}
