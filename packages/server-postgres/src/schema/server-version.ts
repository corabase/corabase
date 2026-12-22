/**
 * What a schema needs of the PostgreSQL server, checked before anything is
 * applied. Left to the statement that needs it, a view on PostgreSQL 14 failed
 * after the tables were changed, with `unrecognized parameter
 * "security_invoker"`.
 */
import type { Queryable } from "./ensure-tables";
import type { ViewPlan } from "./plan/types";

/** `security_invoker` views, as `server_version_num` spells the version. */
export const SECURITY_INVOKER_SINCE = 150000;

const VIEWS_NEED_15 = "`defineView` needs PostgreSQL 15 or later: a view runs as its caller, so that the policies of the tables it reads " +
    "apply, and earlier versions have no such view. Upgrade the server, or declare the view `materialized: true`, which works before 15: " +
    "its rows are stored, and its own `roles` decide who reads them.";

/** Throws when `views` holds one this server cannot create. */
export async function assertViewsSupported(client: Pick<Queryable, "query">, views: readonly Pick<ViewPlan, "qualified" | "materialized">[]): Promise<void> {
    const plain = views.filter(view => !view.materialized).map(view => view.qualified);
    if (plain.length === 0) return;
    const { rows: [server] } = await client.query<{ number: number; version: string }>(
        "SELECT current_setting('server_version_num')::int AS number, current_setting('server_version') AS version"
    );
    if (server && server.number < SECURITY_INVOKER_SINCE) {
        throw new Error(`${VIEWS_NEED_15} This server is ${server.version}, and the tables declare ${plain.join(", ")}.`);
    }
}

/** The same, for a migration such a server refused: `text` is what Atlas said. */
export const explainRefusedView = (text: string): string | undefined =>
    /unrecognized parameter "security_invoker"/.test(text) ? `  ${VIEWS_NEED_15}` : undefined;
