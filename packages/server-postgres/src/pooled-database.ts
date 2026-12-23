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
 * pins, over the direct URL. It applies to server connections the pooler opens
 * from then on.
 *
 * How a value is spelled (`VALUE_FORMATS`) is left as it is set there: a role's
 * default reaches every program that signs in as that role, and another one
 * would read its dates in another order without a word. Where the setting is
 * not the driver's, each statement outside a transaction carries it, for itself
 * alone (`pooled-value-formats.ts`), and the boot says what that cannot reach.
 *
 * @module
 */
import { Client, type Pool } from "pg";
import { logger } from "@corabase/server";
import { searchPathList, VALUE_FORMATS } from "./connection";
import { setValueFormatsPerStatement } from "./pooled-value-formats";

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

/** The settings the pooler's sessions spell values with that the driver does not read, each with what it is there. */
function foreignFormats(formats: Record<string, string>): [setting: string, value: string][] {
    return VALUE_FORMATS
        .filter(([setting, value]) => {
            const there = formats[setting] ?? value;
            if (setting === "extra_float_digits") return Number(there) < 1;
            return setting === "DateStyle" ? !there.startsWith(value) : there !== value;
        })
        .map(([setting]) => [setting, formats[setting]]);
}

/** The statement that would make `value` the role's default. The order of day and month in a `DateStyle` stays. */
function roleFormatStatement(facts: HandedOut, setting: string, there: string): string {
    const value = VALUE_FORMATS.find(([name]) => name === setting)?.[1] ?? there;
    const order = setting === "DateStyle" ? there.split(",")[1]?.trim() : undefined;
    return `ALTER ROLE ${quoteIdent(facts.role)} IN DATABASE ${quoteIdent(facts.database)} SET ${setting} TO '${order ? `${value}, ${order}` : value}'`;
}

/**
 * Make the role the pooled pool connects as default to `searchPath` in its
 * database, when it does not already. Asked through the pool (what the pooler
 * hands out is what matters), changed through `directUrl`. Where the pooler's
 * sessions spell values another way than the driver reads, `pools` (this one,
 * and the read replica's) carry the driver's with each statement.
 *
 * With `provision: false` — a boot that runs no DDL — nothing is changed and
 * the statement to run is logged. A role that may not change its own
 * defaults is logged the same way; neither stops the boot, because every
 * transaction still sets the path for itself.
 */
export async function ensurePooledRoleDefaults(
    pool: Pick<Pool, "query">,
    directUrl: string,
    options: { provision: boolean; searchPath?: string; pools?: readonly Pool[] }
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
        // Not known to be the driver's own.
        options.pools?.forEach(setValueFormatsPerStatement);
        return;
    }
    if (!facts) return;
    const foreign = foreignFormats(facts.formats ?? {});
    if (foreign.length > 0) {
        const { role, database } = facts;
        options.pools?.forEach(setValueFormatsPerStatement);
        logger.warn(
            `⚠️ [pooler] Role "${role}" in "${database}" has ${foreign.map(([setting, value]) => `${setting} = '${value}'`).join(", ")}, ` +
            "which spells dates and other values as this server does not read them. It sets its own with each statement, so what it serves is right. " +
            "Not reached is some of what your own code sends on the pool outside a transaction: a cursor, a named statement, a COPY, a CALL, " +
            "a text of several statements whose first is neither a read nor a BEGIN, and what follows a COMMIT inside one text. " +
            "There a day and its month may be read the wrong way round, and digits or bytes come in another spelling. " +
            "Send a BEGIN first, and what follows a COMMIT as a query of its own. For a procedure that commits, which runs in no transaction, " +
            `only the role's defaults help. Changing them changes what every other program that signs in as "${role}" reads as well:` + foreign.map(([setting, value]) => `\n    ${roleFormatStatement(facts, setting, value)};`).join("")
        );
    }
    if (searchPathMatches(facts.search_path, wanted)) return;

    const statement = roleSearchPathStatement(facts.role, facts.database, wanted);
    if (!options.provision) {
        logger.warn(
            `⚠️ [pooler] Statements outside a transaction resolve unqualified tables with search_path "${facts.search_path}", ` +
            `not "${wanted}", and this process runs no DDL at boot. Run once:\n    ${statement};`
        );
        return;
    }
    const client = new Client({ connectionString: directUrl, connectionTimeoutMillis: 10_000 });
    client.on("error", () => undefined);
    try {
        await client.connect();
        await client.query(statement);
        logger.info(
            `[pooler] Set the default search_path of role "${facts.role}" in "${facts.database}" to ${wanted} ` +
            "(was " + JSON.stringify(facts.search_path) + "), for statements outside a transaction."
        );
    } catch (error: unknown) {
        logger.warn(
            `⚠️ [pooler] Could not set the default search_path of role "${facts.role}": ` +
            `${error instanceof Error ? error.message : String(error)}. Run once as a role that may:\n    ${statement};`
        );
    } finally {
        await client.end().catch(() => undefined);
    }
}
