import { extractPgError } from "../utils/pg-error-utils";
import { viewRowsName } from "./plan/view-names";

/** The statement of the views block that was running, as Postgres reports it. */
const CREATED_VIEW = /^CREATE (?:MATERIALIZED )?VIEW ("(?:[^"]|"")+")\.("(?:[^"]|"")+")/;

/**
 * What to say when the block that creates the views fails. The block holds
 * every view, so Postgres's own words (`relation "songs" does not exist`) do
 * not say whose query is wrong; the statement it names does.
 */
export function viewFailure(err: unknown): Error {
    const pg = extractPgError(err);
    const statement = pg && "internalQuery" in pg && typeof pg.internalQuery === "string" ? pg.internalQuery : "";
    const match = CREATED_VIEW.exec(statement);
    if (!pg || !match) return err instanceof Error ? err : new Error(String(err));
    const [schema, table] = [match[1], match[2]].map(name => name.slice(1, -1).replace(/""/g, "\""));
    const suffix = viewRowsName("");
    const name = table.endsWith(suffix) ? table.slice(0, -suffix.length) : table;
    return new Error(
        `The view "${schema}.${name}" could not be created: ${pg.message}${pg.hint ? ` (${pg.hint})` : ""}. ` +
        "Correct the `query` of its `defineView` in backend/schema.",
        { cause: err }
    );
}
