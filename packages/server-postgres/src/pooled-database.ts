/**
 * Running behind a transaction-mode pooler (PgBouncer, `DATABASE_POOLED=true`).
 *
 * The pool sends no session settings at connect behind one — the pooler would
 * refuse or drop them — and a transaction sets its own (`SET LOCAL`, see
 * `pooledTransactionSettings`). What that leaves is a statement outside any
 * transaction: it runs with the role's defaults, and the default
 * `search_path` is `"$user", public`. A role named like a schema — `rebase`,
 * the role and the schema of projects created before 0.40 — resolves an
 * unqualified table to `rebase.<name>` before `public.<name>`: the hazard
 * `pinSearchPath` exists for, which a pooled pool cannot pin.
 *
 * So the boot gives the role a default `search_path` of `public` in this
 * database, the same value every direct connection of this framework already
 * pins, over the direct URL. The same for the settings that decide how a value
 * is spelled (`VALUE_FORMATS`), where the database's differ. It applies to
 * server connections the pooler opens from then on.
 *
 * @module
 */
import { Client, type Pool } from "pg";
import { logger } from "@corabase/server";
import { searchPathList, VALUE_FORMATS } from "./connection";

function quoteIdent(name: string): string {
    return `"${name.replace(/"/g, "\"\"")}"`;
}

/** The statement that gives `role` a default `search_path` in `database`. */
export function roleSearchPathStatement(role: string, database: string, searchPath: string): string {
    return `ALTER ROLE ${quoteIdent(role)} IN DATABASE ${quoteIdent(database)} SET search_path TO ${searchPathList(searchPath)}`;
}

/** Whether a reported `search_path` already is `wanted`, spelling aside. */
export function searchPathMatches(reported: string, wanted: string): boolean {
    const normalise = (value: string) => value.split(",").map(part => part.trim().replace(/^"(.*)"$/, "$1")).filter(Boolean).join(",");
    return normalise(reported) === normalise(wanted);
}

/** What the pooler hands out, as {@link ensurePooledRoleDefaults} asks for it. */
type HandedOut = { search_path: string; role: string; database: string; formats?: Record<string, string> };

/**
 * The role defaults that make its sessions spell values as `VALUE_FORMATS`,
 * for the settings that do not. The order of day and month in a `DateStyle`
 * stays: a role's default replaces the database's whole.
 */
function valueFormatStatements(facts: HandedOut): string[] {
    const { formats } = facts;
    if (!formats) return [];
    const wanted = VALUE_FORMATS.map(([setting, value]): [string, string] =>
        setting === "DateStyle" ? [setting, [value, formats[setting].split(",")[1]?.trim()].filter(Boolean).join(", ")] : [setting, value]);
    return wanted.filter(([setting, value]) => setting === "extra_float_digits" ? Number(formats[setting]) < 1 : formats[setting] !== value)
        .map(([setting, value]) => `ALTER ROLE ${quoteIdent(facts.role)} IN DATABASE ${quoteIdent(facts.database)} SET ${setting} TO '${value}'`);
}

/**
 * Make the role the pooled pool connects as default to `searchPath` in its
 * database, when it does not already, and to the spelling of values the
 * driver reads. Asked through the pool (what the pooler
 * hands out is what matters), changed through `directUrl`.
 *
 * With `provision: false` — a boot that runs no DDL — nothing is changed and
 * the statement to run is logged. A role that may not change its own
 * defaults is logged the same way; neither stops the boot, because every
 * transaction still sets the path for itself.
 */
export async function ensurePooledRoleDefaults(
    pool: Pick<Pool, "query">,
    directUrl: string,
    options: { provision: boolean; searchPath?: string }
): Promise<void> {
    const wanted = options.searchPath ?? "public";
    let facts: HandedOut | undefined;
    try {
        const result = await pool.query<HandedOut>(
            "SELECT current_setting('search_path') AS search_path, current_user AS role, current_database() AS database, " +
            `json_build_object(${VALUE_FORMATS.map(([setting]) => `'${setting}', current_setting('${setting}')`).join(", ")}) AS formats`
        );
        facts = result.rows[0];
    } catch (error: unknown) {
        logger.warn("[pooler] Could not read the search_path the pooler hands out", {
            error: error instanceof Error ? error.message : String(error)
        });
        return;
    }
    if (!facts) return;
    const pathDiffers = !searchPathMatches(facts.search_path, wanted);
    const formats = valueFormatStatements(facts);
    const statements = [...(pathDiffers ? [roleSearchPathStatement(facts.role, facts.database, wanted)] : []), ...formats];
    if (statements.length === 0) return;

    const toRun = statements.map(statement => `\n    ${statement};`).join("");
    if (!options.provision) {
        const differs = [
            ...(pathDiffers ? [`resolve unqualified tables with search_path "${facts.search_path}", not "${wanted}"`] : []),
            ...(formats.length > 0 ? ["spell dates and other values as the database is set to, which the server misreads"] : [])
        ].join(", and ");
        logger.warn(`⚠️ [pooler] Statements outside a transaction ${differs}, and this process runs no DDL at boot. Run once:${toRun}`);
        return;
    }
    const client = new Client({ connectionString: directUrl, connectionTimeoutMillis: 10_000 });
    client.on("error", () => undefined);
    try {
        await client.connect();
        for (const statement of statements) await client.query(statement);
        if (pathDiffers) logger.info(
            `[pooler] Set the default search_path of role "${facts.role}" in "${facts.database}" to ${wanted} ` +
            "(was " + JSON.stringify(facts.search_path) + "), for statements outside a transaction."
        );
        if (formats.length > 0) logger.info(
            `[pooler] Set how role "${facts.role}" in "${facts.database}" spells dates and other values, for statements outside a transaction:` +
            formats.map(statement => `\n    ${statement};`).join("")
        );
    } catch (error: unknown) {
        logger.warn(
            `⚠️ [pooler] Could not set the defaults of role "${facts.role}": ` +
            `${error instanceof Error ? error.message : String(error)}. Run once as a role that may:${toRun}`
        );
    } finally {
        await client.end().catch(() => undefined);
    }
}
