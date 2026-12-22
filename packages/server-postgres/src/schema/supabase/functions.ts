/**
 * Which of the project's functions and triggers a Corabase database can run,
 * and their SQL made safe to apply on every push.
 */
import type { SourceFunction, SourceTrigger, SupabaseCatalogue } from "./catalogue";
import { functionKey, type AnalysedSql, type SqlAnalyser } from "./analyse";
import { quoteName } from "./sql-tokens";

/** A function or trigger, read. */
export interface TranslatedObject<S> {
    source: S;
    analysed: AnalysedSql;
    /** Why it is held back. Empty for one that is carried. */
    problems: string[];
}

export interface TranslatedFunctions {
    functions: Map<string, TranslatedObject<SourceFunction>>;
    triggers: TranslatedObject<SourceTrigger>[];
    /**
     * What a call to a function does with its caller's own rights: the
     * functions that call has to be allowed to execute, and the relations they
     * read. A SECURITY DEFINER function is called, and nothing past it.
     */
    asCaller: (key: string) => { functions: Set<string>; relations: Set<string> };
}

const triggerFunctionName = (trigger: SourceTrigger): string => `${trigger.functionSchema}.${trigger.functionName}`;

/**
 * Translate every function and trigger.
 *
 * @param available Whether a relation (`schema.name`) exists after the migration.
 */
export function translateFunctions(catalogue: SupabaseCatalogue, analyser: SqlAnalyser, available: (relation: string) => boolean): TranslatedFunctions {
    const functions = new Map<string, TranslatedObject<SourceFunction>>();
    for (const source of catalogue.functions) {
        const analysed = analyser.analyse(source.definition ?? "", "function");
        const problems = [...analysed.problems];
        if (source.definition === null) problems.push(`is a ${source.kind}, whose definition Postgres does not print`);
        if (!["sql", "plpgsql"].includes(source.language)) problems.push(`is written in ${source.language}`);
        if (source.securityDefiner && !source.ownerBypassesRls) {
            problems.push("runs as an owner that row-level security applied to (SECURITY DEFINER); here its owner skips it");
        }
        // Its own name is in its definition: not a call it makes.
        analysed.functions.delete(functionKey(source));
        for (const relation of analysed.relations) if (!available(relation)) problems.push(`uses ${relation}, which is not carried over`);
        functions.set(functionKey(source), { source, analysed, problems });
    }
    // A function that calls a held one would fail when it runs.
    for (let changed = true; changed;) {
        changed = false;
        for (const fn of functions.values()) {
            if (fn.problems.length > 0) continue;
            const held = [...fn.analysed.functions].find(key => (functions.get(key)?.problems.length ?? 0) > 0);
            if (held === undefined) continue;
            fn.problems.push(`calls ${held}, which is held back`);
            changed = true;
        }
    }

    const triggers = catalogue.triggers.map((source): TranslatedObject<SourceTrigger> => {
        const analysed = analyser.analyse(source.definition, "function");
        const own = functions.get(`${triggerFunctionName(source)}()`);
        const problems: string[] = [];
        if (source.schema === "auth" || source.schema === "storage") {
            problems.push(`fires on ${source.schema}.${source.table}, which Supabase owns`);
        } else {
            problems.push(...analysed.problems);
            if (!available(`${source.schema}.${source.table}`)) problems.push(`is on ${source.schema}.${source.table}, which is not carried over`);
        }
        if (own && own.problems.length > 0) problems.push(`runs ${triggerFunctionName(source)}(), which ${own.problems.join("; it ")}`);
        return { source, analysed, problems };
    });

    const asCaller = (key: string): { functions: Set<string>; relations: Set<string> } => {
        const relations = new Set<string>();
        const called = new Set<string>();
        const visit = (name: string): void => {
            if (called.has(name)) return;
            called.add(name);
            const fn = functions.get(name);
            if (!fn || fn.source.securityDefiner) return;
            for (const relation of fn.analysed.relations) relations.add(relation);
            for (const next of fn.analysed.functions) visit(next);
        };
        visit(key);
        return { functions: called, relations };
    };
    return { functions, triggers, asCaller };
}

/** A function's definition as this project keeps it; one no API role could call stays that way. */
export function functionSql(fn: TranslatedObject<SourceFunction>): string {
    const { source, analysed } = fn;
    const lines = [`${analysed.sql.trim().replace(/;$/, "")};`];
    if (source.callableBy.length === 0) {
        const kind = source.kind === "procedure" ? "PROCEDURE" : "FUNCTION";
        lines.push(`REVOKE EXECUTE ON ${kind} ${quoteName(source.schema)}.${quoteName(source.name)}(${source.args}) FROM PUBLIC;`);
    }
    return lines.join("\n");
}

/** A trigger's definition, safe to run again. */
export function triggerSql(trigger: TranslatedObject<SourceTrigger>): string {
    const { source, analysed } = trigger;
    const table = `${quoteName(source.schema)}.${quoteName(source.table)}`;
    return `DROP TRIGGER IF EXISTS ${quoteName(source.name)} ON ${table};\n${analysed.sql.trim().replace(/;$/, "")};` +
        (source.enabled === "always" ? `\nALTER TABLE ${table} ENABLE ALWAYS TRIGGER ${quoteName(source.name)};` : "");
}

/** Whether it fires on an ordinary write. */
export const firesOnWrites = (trigger: SourceTrigger): boolean => trigger.enabled === "origin" || trigger.enabled === "always";

/** The SQL that turns a carried trigger off while rows are loaded, and back on as it was. */
export function triggerSwitchSql({ source }: TranslatedObject<SourceTrigger>, on: boolean): string {
    return `ALTER TABLE ${quoteName(source.schema)}.${quoteName(source.table)} ${on ? source.enabled === "always" ? "ENABLE ALWAYS" : "ENABLE" : "DISABLE"} TRIGGER ${quoteName(source.name)};`;
}
