/**
 * `cora db push`'s apply: the planned statements and what has to happen around
 * them, in one transaction.
 *
 * Atlas used to apply its own plan. It cannot be handed anything to run beside
 * it, and three things have to commit with the plan or not at all:
 *
 *  - what reads a column the plan drops or retypes gets out of its way and
 *    comes back (`column-dependents-sql.ts`). Before the apply, in a
 *    transaction of its own, a failure in between left a table without its
 *    restrictive policies;
 *  - a key that becomes `identity` or `serial` counts on from the rows there are
 *    (`sequence-alignment.ts`);
 *  - a new table is created with row-level security on. Atlas committed it with
 *    it off, and the request role holds DML on a new table from the moment it
 *    exists (the schema's default privileges), so a push that died before its
 *    next step left the table open to every caller.
 *
 * But for the labels the plan adds to an enum, which are committed first, each
 * by itself: `enum-labels.ts`.
 *
 * The statements are Atlas's, read from the plan the push was gated on, so what
 * runs is what was shown. A plan that could not be read in full never gets here:
 * Atlas applies that one itself, as before.
 *
 * The caller owns the connection; nothing here opens one.
 */
import { extractPlanStatements } from "./destructive-sql";
import { addsLabel } from "./enum-labels";
import { releaseDependentsSql, restoreDependentsSql, type ColumnDependent, type DeclaredPolicy } from "./column-dependents-sql";
import { alignSequencesSql } from "./sequence-alignment";

/** The one call this needs from a connection. */
export interface PlanConnection {
    query(text: string): Promise<{ rows: unknown[] }>;
}

export interface PushTransactionContext {
    /** The policies the schema declares. */
    declared: readonly DeclaredPolicy[];
    /** Every declared table that has row-level security, with the statement that switches it on. */
    protectedTables: readonly { schema: string; table: string; enableRls: string }[];
    /** `views.sql`: puts back the views that went, where the new schema already allows it. */
    viewsSql: string;
}

/** A planned statement Postgres refused, with the statement it was. */
export class PlannedStatementFailed extends Error {
    constructor(readonly statement: string, cause: unknown) {
        super(cause instanceof Error ? cause.message : String(cause), { cause });
        this.name = "PlannedStatementFailed";
    }
}

const CREATE_TABLE_RE = /^CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?"((?:[^"]|"")+)"\."((?:[^"]|"")+)"/i;

/** The `ENABLE ROW LEVEL SECURITY` of every declared table the plan creates. */
export function protectCreatedTables(statements: readonly string[], tables: PushTransactionContext["protectedTables"]): string[] {
    const created = new Set(statements.flatMap(statement => {
        const match = CREATE_TABLE_RE.exec(statement);
        return match ? [`${match[1].replace(/""/g, "\"")}.${match[2].replace(/""/g, "\"")}`] : [];
    }));
    return tables.filter(table => created.has(`${table.schema}.${table.table}`)).map(table => table.enableRls);
}

/**
 * Run `plan` in one transaction, after the enum labels it adds; `labelled` is
 * told each of those once it is committed. Rejects with {@link PlannedStatementFailed}
 * for a statement of the plan, and with Postgres's own error for what surrounds
 * it; the caller rolls back.
 */
export async function runPushTransaction(client: PlanConnection, plan: string, context: PushTransactionContext, labelled: (statement: string) => void = () => undefined): Promise<{ statements: number }> {
    const statements = extractPlanStatements(plan);
    const release = releaseDependentsSql(plan, context.declared);
    const run = async (statement: string): Promise<void> => {
        try {
            await client.query(statement);
        } catch (err) {
            throw new PlannedStatementFailed(statement, err);
        }
    };

    for (const statement of statements.filter(addsLabel)) {
        await run(statement);
        labelled(statement);
    }
    await client.query("BEGIN");
    if (release) await client.query(release);
    for (const statement of statements) if (!addsLabel(statement)) await run(statement);
    for (const statement of protectCreatedTables(statements, context.protectedTables)) await client.query(statement);
    const align = alignSequencesSql(plan);
    if (align) await client.query(align);
    if (release) {
        await client.query(restoreDependentsSql());
        await recreateViews(client, context.viewsSql);
        await client.query("DROP TABLE IF EXISTS pg_temp.cora_dependents");
    }
    await client.query("COMMIT");
    return { statements: statements.length };
}

/**
 * The views that went, back before anyone misses them. One that needs what a
 * later step adds (a search column) fails here and is created by the views
 * step, as every new view is.
 */
async function recreateViews(client: PlanConnection, viewsSql: string): Promise<void> {
    if (!viewsSql) return;
    const { rows } = await client.query("SELECT 1 FROM pg_temp.cora_dependents WHERE kind = 'view' LIMIT 1");
    if (rows.length === 0) return;
    await client.query("SAVEPOINT cora_views");
    try {
        await client.query(viewsSql);
        await client.query("RELEASE SAVEPOINT cora_views");
    } catch {
        await client.query("ROLLBACK TO SAVEPOINT cora_views");
    }
}

/** `public.notes: notes_owner`, or the view's own name. */
const named = (dependent: ColumnDependent): string =>
    dependent.kind === "view" ? `${dependent.schema}.${dependent.relation} (view)` : `${dependent.schema}.${dependent.relation}: ${dependent.policy}`;

/**
 * What a push does with the policies and views that read a column it drops or
 * retypes, in words: for the dry run and before the apply. `refused` is what it
 * will stop on, because Corabase did not write it.
 */
export function describeDependents(dependents: readonly ColumnDependent[]): { lines: string[]; refused: string[] } {
    const theirs = dependents.filter(d => d.lost && !d.ours && !d.table_goes);
    const kept = dependents.filter(d => d.kind === "policy" && !d.lost);
    const rewritten = dependents.filter(d => d.lost && !theirs.includes(d) && !d.table_goes);
    const lines: string[] = [];
    if (kept.length > 0) {
        lines.push("  Read a column this push retypes, so they are dropped and put back as they are, in the same transaction:");
        for (const each of kept) lines.push(`       ${named(each)}`);
    }
    if (rewritten.length > 0) {
        lines.push("  Read a column this push drops or retypes, so they go with it and are written again from backend/schema.");
        lines.push("  Until then, what they allowed is refused:");
        for (const each of rewritten) lines.push(`       ${named(each)}`);
    }
    const refused = theirs.map(each => each.kind === "view"
        ? `The view ${each.schema}.${each.relation} reads a column this push drops or retypes, and Corabase did not create it. Drop it first, and create it again afterwards.`
        : `The policy "${each.policy}" on ${each.schema}.${each.relation} reads a column this push drops, and Corabase did not write it. ` +
          `Rewrite it without the column, or drop it: DROP POLICY ${JSON.stringify(each.policy)} ON ${JSON.stringify(each.schema)}.${JSON.stringify(each.relation)};`);
    return { lines, refused };
}
