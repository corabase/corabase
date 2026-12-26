import { extractPgError } from "../utils/pg-error-utils";
import { viewRowsName } from "./plan/view-names";

/** The statement of the views block that was running, as Postgres reports it. */
function runningStatement(pg: object): string {
    // Beside the message when it points at a place in the statement, and in the
    // context when it does not: a failure of the query as it ran.
    if ("internalQuery" in pg && typeof pg.internalQuery === "string") return pg.internalQuery;
    const where = "where" in pg && typeof pg.where === "string" ? pg.where : "";
    return where.startsWith(IN_CONTEXT) ? where.slice(IN_CONTEXT.length) : "";
}
const IN_CONTEXT = "SQL statement \"";
const CREATED_VIEW = /^CREATE (?:MATERIALIZED )?VIEW ("(?:[^"]|"")+")\.("(?:[^"]|"")+")/;

/**
 * What to say when the block that creates the views fails. The block holds
 * every view, so Postgres's own words (`relation "songs" does not exist`) do
 * not say whose query is wrong; the statement it names does.
 */
export function viewFailure(err: unknown): Error {
    const pg = extractPgError(err);
    const match = pg && CREATED_VIEW.exec(runningStatement(pg));
    if (!pg || !match) return err instanceof Error ? err : new Error(String(err));
    const [schema, table] = [match[1], match[2]].map(name => name.slice(1, -1).replace(/""/g, "\""));
    const suffix = viewRowsName("");
    const name = table.endsWith(suffix) ? table.slice(0, -suffix.length) : table;
    // What is wrong with a query (42) or with the data it meets (2x). Not a
    // privilege, a lock or a time limit, which no change to it settles.
    const queryIsWrong = /^(42(?!501)|2)/.test(pg.code ?? "");
    return new Error(
        `The view "${schema}.${name}" could not be created: ${pg.message}${pg.hint ? ` (${pg.hint})` : ""}.` +
        (queryIsWrong ? " Correct the `query` of its `defineView` in backend/schema." : ""),
        { cause: err }
    );
}
