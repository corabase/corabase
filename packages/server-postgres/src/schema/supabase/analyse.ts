/**
 * What a piece of Supabase SQL depends on, and the same SQL spelled for a
 * Corabase database — or the reasons it cannot be.
 *
 * The rule throughout: a name this file does not positively recognise as
 * available on a Corabase database is a problem, and a problem keeps the
 * object out (a policy's table closed, a function in the draft file). It never
 * guesses, because a policy that means something else is worse than one that
 * is missing.
 */
import type { SourceFunction, SupabaseCatalogue } from "./catalogue";
import { MANAGED_SCHEMAS } from "./catalogue";
import { rewriteNames, sqlReferences } from "./sql-tokens";

/**
 * The project-owned schema that holds {@link SUPABASE_HELPERS}. Written to
 * `backend/sql` when something the migration carries calls one.
 */
export const HELPER_SCHEMA = "supabase";

/** Supabase's caller functions, as this project keeps them. */
export type Helper = "uid" | "role" | "email" | "is_anonymous";

/** Extensions a Corabase database can always enable, the managed development database included. */
const AVAILABLE_EXTENSIONS: ReadonlySet<string> = new Set(["vector", "pg_trgm", "unaccent"]);

/** Extension functions Postgres has a built-in for. */
const RANDOM_UUID: ReadonlySet<string> = new Set(["uuid_generate_v4", "gen_random_uuid"]);

/** Session settings a function may read or set without depending on how Supabase identifies a caller. */
const NEUTRAL_SETTINGS = /^'(?:search_path|statement_timeout|lock_timeout|timezone|work_mem|TimeZone)'$/i;

const SECRET = /eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]*|\bsb_secret_[\w-]+|\bsbp_[0-9a-f]{20,}|\bsk_(?:live|test)_\w+|\bwhsec_\w+/g;

/** The SQL with anything that looks like a key replaced, so no file or report carries one. */
export function redactSecrets(sql: string): string {
    return sql.replace(SECRET, "<secret removed>");
}

/** Whether the SQL holds what looks like a key. */
export function holdsSecret(sql: string): boolean {
    return new RegExp(SECRET.source).test(sql);
}

/** `schema.name(args)`: one function among its overloads. */
export const functionKey = (fn: Pick<SourceFunction, "schema" | "name" | "args">): string => `${fn.schema}.${fn.name}(${fn.args})`;

/** What {@link SqlAnalyser.analyse} answers. */
export interface AnalysedSql {
    /** The SQL for a Corabase database. Only to be used when `problems` is empty. */
    sql: string;
    /** Why it cannot run there, each a clause that reads after "it": "reads auth.users". */
    problems: string[];
    /** The project's functions it calls ({@link functionKey}), every overload of a name. */
    functions: Set<string>;
    /** The project's tables and views it names, `schema.name`. */
    relations: Set<string>;
    helpers: Set<Helper>;
    /** Available extensions it needs. */
    extensions: Set<string>;
}

/** The token claims Corabase also knows, by what reads them now. */
const CLAIMS: Readonly<Record<string, { sql: string; helper: Helper }>> = {
    sub: { sql: `(${HELPER_SCHEMA}.uid())::text`, helper: "uid" },
    role: { sql: `${HELPER_SCHEMA}.role()`, helper: "role" },
    email: { sql: `${HELPER_SCHEMA}.email()`, helper: "email" },
    is_anonymous: { sql: `(${HELPER_SCHEMA}.is_anonymous())::text`, helper: "is_anonymous" }
};

const CLAIM = String.raw`auth\.jwt\(\)`;
const CLAIM_READ = new RegExp(
    String.raw`(?:\(\s*SELECT\s+${CLAIM}(?:\s+AS\s+\w+)?\s*\)|${CLAIM})\s*->>\s*'(sub|role|email|is_anonymous)'(?:::text)?`, "gi");

/** Reads SQL against one source database's catalogue. */
export class SqlAnalyser {
    private readonly schemas: Set<string>;
    private readonly functionsByName = new Map<string, SourceFunction[]>();
    private readonly relationsByName = new Map<string, string[]>();
    private readonly extensionFunctions = new Map<string, { extension: string; builtin: boolean }>();
    private readonly extensionTypes = new Map<string, string>();
    private readonly extensionSchemas: Set<string>;
    private readonly customTypes = new Map<string, string>();
    private readonly installed: string[];

    constructor(catalogue: SupabaseCatalogue) {
        this.schemas = new Set(catalogue.schemas.map(schema => schema.schema));
        this.installed = catalogue.extensions.map(extension => extension.name);
        this.extensionSchemas = new Set(["extensions", "public", ...catalogue.extensions.map(extension => extension.schema)]);
        for (const fn of catalogue.functions) this.functionsByName.set(fn.name, [...(this.functionsByName.get(fn.name) ?? []), fn]);
        const relation = (schema: string, name: string): void => {
            this.relationsByName.set(name, [...(this.relationsByName.get(name) ?? []), `${schema}.${name}`]);
        };
        for (const schema of catalogue.schemas) for (const table of schema.tables) relation(schema.schema, table.table_name);
        for (const view of catalogue.views) relation(view.schema, view.name);
        for (const object of catalogue.extensionObjects) {
            if (object.kind === "function") this.extensionFunctions.set(object.name, { extension: object.extension, builtin: object.builtin });
            else this.extensionTypes.set(object.name, object.extension);
        }
        for (const type of catalogue.types) if (type.kind !== "enum") this.customTypes.set(type.name, type.kind);
    }

    /**
     * Read `sql`. A `"policy"` is an expression evaluated for each request, so
     * no session setting is accepted in one; a `"function"` is a whole
     * definition.
     */
    analyse(sql: string, kind: "policy" | "function"): AnalysedSql {
        const problems = new Set<string>();
        const functions = new Set<string>();
        const relations = new Set<string>();
        const helpers = new Set<Helper>();
        const extensions = new Set<string>();

        const claimed = sql.replace(CLAIM_READ, (_match, claim: string) => {
            const known = CLAIMS[claim.toLowerCase()];
            helpers.add(known.helper);
            return known.sql;
        });

        const { references, strings } = sqlReferences(claimed);
        if (/\boperator\s*\(\s*"?extensions"?\s*\./i.test(claimed)) {
            const operators = this.installed.filter(extension => AVAILABLE_EXTENSIONS.has(extension));
            for (const extension of operators) extensions.add(extension);
            if (operators.length === 0) problems.add("uses an operator from an extension");
        }
        for (const reference of references) {
            const { schema, name, call } = reference;
            if (schema === HELPER_SCHEMA) continue;
            const mine = call && (schema === undefined || this.schemas.has(schema))
                ? (this.functionsByName.get(name) ?? []).filter(fn => schema === undefined || fn.schema === schema) : [];
            for (const fn of mine) functions.add(functionKey(fn));
            if (schema === undefined || this.schemas.has(schema)) {
                for (const relation of this.relationsByName.get(name) ?? []) {
                    if (schema === undefined || relation === `${schema}.${name}`) relations.add(relation);
                }
                const type = !call && !reference.qualifies ? this.customTypes.get(name) : undefined;
                if (type) problems.add(`uses the ${type} type "${name}", which is not carried over`);
            }
            if (mine.length > 0) continue;

            // An extension's function or type, wherever the extension lives.
            if (schema === undefined || this.extensionSchemas.has(schema)) {
                const fn = call ? this.extensionFunctions.get(name) : undefined;
                const extension = fn?.extension ?? this.extensionTypes.get(name);
                const inCatalogue = fn?.builtin === true && schema === undefined;
                if (extension !== undefined && !inCatalogue && !(call && RANDOM_UUID.has(name))) {
                    if (AVAILABLE_EXTENSIONS.has(extension)) extensions.add(extension);
                    else problems.add(`uses "${name}" from the ${extension} extension`);
                    continue;
                }
                if (call && RANDOM_UUID.has(name)) continue;
            }
            if (schema !== undefined && MANAGED_SCHEMAS.has(schema) && schema !== "pg_catalog" && schema !== "information_schema") {
                if (schema === "auth" && call && (name === "uid" || name === "role" || name === "email")) helpers.add(name);
                else if (schema === "auth" && name === "jwt") problems.add("reads a claim of the access token with auth.jwt() that a Corabase token does not carry");
                else problems.add(`uses ${schema}.${name}, which Supabase owns`);
                continue;
            }
            if (schema === undefined && !reference.qualifies && (name === "current_user" || name === "session_user" || name === "current_role")) {
                problems.add(`tests the database role (${name}); every Corabase request runs as cora_user, not anon or authenticated`);
            }
            if (schema === undefined && call && (name === "current_setting" || name === "set_config")) {
                const settings = strings.filter(text => /^'[a-z_]+(?:\.[\w.]+)?'$/i.test(text));
                if (kind === "policy" || settings.length === 0 || !settings.every(text => NEUTRAL_SETTINGS.test(text))) {
                    problems.add(`reads or writes a session setting with ${name}()`);
                }
            }
        }

        if (/\bset\s+(?:local\s+|session\s+)?role\s+(?!=|:=|to\s)/i.test(claimed)) problems.add("switches the database role with SET ROLE");
        const dynamic = kind === "function" && /\bexecute\s+(?!function\b|procedure\b)/i.test(claimed);
        for (const text of kind === "function" ? strings : []) {
            const managed = /\b(auth|storage|extensions|net|vault|cron|realtime|supabase_functions|pgmq|graphql)\.[a-z_"]/i.exec(text);
            if (managed) problems.add(`names Supabase's "${managed[1].toLowerCase()}" schema inside a text value`);
            // SQL built at run time names its tables and functions in here.
            if (dynamic && /\s/.test(text.trim())) {
                for (const { schema, name, call } of sqlReferences(text.slice(1, -1).replace(/''/g, "'")).references) {
                    if (schema !== undefined && !this.schemas.has(schema)) continue;
                    for (const relation of this.relationsByName.get(name) ?? []) {
                        if (schema === undefined || relation === `${schema}.${name}`) relations.add(relation);
                    }
                    for (const fn of call ? this.functionsByName.get(name) ?? [] : []) {
                        if (schema === undefined || fn.schema === schema) functions.add(functionKey(fn));
                    }
                }
            }
            if (dynamic && /\b(?:anon|authenticated|service_role)\b/.test(text)) problems.add("builds SQL that names Supabase's database roles");
        }
        if (holdsSecret(sql)) problems.add("has a secret written into it (removed from the files this command writes)");

        return {
            sql: rewriteNames(claimed.replace(/\b(operator\s*\(\s*)"?extensions"?(\s*\.)/gi, "$1public$2"), (schema, name, call) => this.rename(schema, name, call)),
            problems: [...problems],
            functions,
            relations,
            helpers,
            extensions
        };
    }

    /** The Corabase spelling of a Supabase name, or `undefined` for one that stays. */
    private rename(schema: string | undefined, name: string, call: boolean): string | undefined {
        if (schema === "auth" && call && (name === "uid" || name === "role" || name === "email")) return `${HELPER_SCHEMA}.${name}`;
        const own = (this.functionsByName.get(name) ?? []).some(fn => schema === undefined || fn.schema === schema);
        if (own) return undefined;
        if (call && RANDOM_UUID.has(name) && (schema === undefined || this.extensionSchemas.has(schema))) return "gen_random_uuid";
        if (schema !== undefined && this.extensionSchemas.has(schema)) {
            const extension = this.extensionFunctions.get(name)?.extension ?? this.extensionTypes.get(name);
            if (extension !== undefined && AVAILABLE_EXTENSIONS.has(extension)) return `public.${name}`;
        }
        return undefined;
    }
}

/**
 * `backend/sql` for the helpers in `used`: Supabase's `auth.uid()`,
 * `auth.role()` and `auth.email()` with the results Supabase gives, over
 * Corabase's caller. `uid()` is `NULL` for a signed-out caller, as it is
 * there — `cora.uid()` is `'anonymous'` — so `IS NOT NULL` keeps meaning
 * "signed in". `email()` answers a verified address only: anybody can register
 * with an address that is not theirs.
 */
export function helperSql(used: ReadonlySet<Helper>, accountsTable: string): string {
    const needed = new Set<Helper>(used);
    if (needed.size > 0) needed.add("uid");
    const parts = [
        `CREATE SCHEMA IF NOT EXISTS ${HELPER_SCHEMA};`,
        `GRANT USAGE ON SCHEMA ${HELPER_SCHEMA} TO PUBLIC;`,
        [
            "-- The caller's id, NULL when signed out (cora.uid() is 'anonymous' then).",
            `CREATE OR REPLACE FUNCTION ${HELPER_SCHEMA}.uid() RETURNS uuid LANGUAGE sql STABLE PARALLEL SAFE AS $$`,
            "    SELECT CASE WHEN cora.uid() ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN cora.uid()::uuid END",
            "$$;"
        ].join("\n")
    ];
    if (needed.has("role")) {
        parts.push([
            "-- 'service_role' for the server's own code, 'authenticated' for a signed-in caller, 'anon' for the rest.",
            `CREATE OR REPLACE FUNCTION ${HELPER_SCHEMA}.role() RETURNS text LANGUAGE sql STABLE PARALLEL SAFE AS $$`,
            "    SELECT CASE WHEN cora.uid() IS NULL THEN 'service_role'",
            "                WHEN cora.uid() IN ('anonymous', 'anon') THEN 'anon' ELSE 'authenticated' END",
            "$$;"
        ].join("\n"));
    }
    if (needed.has("email")) {
        parts.push([
            "-- The caller's own email, once they have proved it is theirs; NULL before, and for a guest.",
            "-- SECURITY DEFINER: a caller may not read the accounts table.",
            `CREATE OR REPLACE FUNCTION ${HELPER_SCHEMA}.email() RETURNS text LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $$`,
            `    SELECT u.email FROM ${accountsTable} u WHERE u.id = ${HELPER_SCHEMA}.uid() AND u.email_verified AND NOT u.is_anonymous`,
            "$$;"
        ].join("\n"));
    }
    if (needed.has("is_anonymous")) {
        parts.push([
            "-- Whether the caller is a guest; NULL when signed out.",
            `CREATE OR REPLACE FUNCTION ${HELPER_SCHEMA}.is_anonymous() RETURNS boolean LANGUAGE sql STABLE PARALLEL SAFE AS $$`,
            `    SELECT CASE WHEN ${HELPER_SCHEMA}.uid() IS NOT NULL THEN cora.is_anonymous() END`,
            "$$;"
        ].join("\n"));
    }
    return `${parts.join("\n\n")}\n`;
}
