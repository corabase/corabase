import { CORABASE_SCHEMA } from "@corabase/types";
import { logger } from "@corabase/server";
import type { RawSqlRunner } from "../security/rls-enforcement";
import { ident, inTransaction, literal, underLock } from "./legacy-schema";

/**
 * TEMPORARY: delete this file, and its call in `cora-schema-boot.ts`, after
 * the release that follows 0.41.
 *
 * Builds of `main` between 2026-12-02 and 2026-12-06 kept the framework's
 * tables in a second schema, `corabase`, beside the SQL helper functions in
 * `cora`, with a view `cora.<table>` over each table. No release ever did:
 * 0.40 and 0.41 keep everything in `cora`, and so does every release after
 * them. Everything Corabase puts in a database is named `cora`.
 *
 * A database one of those builds booted (a development database, never a
 * released one) is brought back here, in place: the `cora.<table>` views
 * dropped, every table, sequence and type moved with `ALTER … SET SCHEMA`
 * (by OID, so policies, triggers, foreign keys, defaults and indexes follow),
 * the function bodies that name them as `corabase.<name>` rewritten, the auth
 * stamp lowered from 4 to 3 and the `corabase` schema dropped. The result is
 * the layout of 0.41.
 */

/** Where the tables belong, and where every release keeps them. */
const CORA_SCHEMA = CORABASE_SCHEMA;

/** The schema those builds kept the tables in. Not a name Corabase uses. */
export const ABANDONED_TABLE_SCHEMA = "corabase";

/** What the comment on a `cora.<table>` view of those builds starts with. */
const VIEW_MARKER = "corabase:compat-table";

/** The `schema_meta` key under which those builds listed the views. */
const VIEWS_KEY = "table_compat_views";

/** The auth schema stamp of 0.41, which the moved-back database carries again. */
const CORA_STAMP = 3;

/** How long the move waits for one table's lock before it gives up and changes nothing. */
const LOCK_TIMEOUT = "15s";

/** A provisioning process is needed, and this one is not. */
export class TablesInAbandonedSchemaError extends Error {
    constructor() {
        super(
            `This database's tables are in the "${ABANDONED_TABLE_SCHEMA}" schema, where an unreleased build put them, and ` +
            `this process does not provision the schema, so they were not moved back to "${CORA_SCHEMA}". Let a ` +
            "provisioning process do it: a boot with provisioning on, `cora db push` or `cora db migrate`."
        );
        this.name = "TablesInAbandonedSchemaError";
    }
}

/** The connection may not move what has to move. */
export class TablesBackOwnerRequiredError extends Error {
    constructor(readonly objects: string[], readonly statements: string[]) {
        super(
            `This database's tables are in the "${ABANDONED_TABLE_SCHEMA}" schema, where an unreleased build put them, and ` +
            `this connection may not move them back to "${CORA_SCHEMA}": it does not own ${objects.join(", ")}. ` +
            "Nothing was changed. Connect as their owner, or have the owner run:\n\n" +
            statements.map((statement) => `  ${statement};`).join("\n")
        );
        this.name = "TablesBackOwnerRequiredError";
    }
}

interface Movable {
    kind: "TABLE" | "FOREIGN TABLE" | "VIEW" | "MATERIALIZED VIEW" | "SEQUENCE" | "TYPE" | "DOMAIN";
    name: string;
    mine: boolean;
}

/**
 * Whether one of those builds left this database's tables in `corabase`: the
 * schema holds a `schema_meta` table, and either `cora` has a view marked as
 * one of theirs or the auth stamp is theirs (4). A schema of your own that
 * happens to be named `corabase` has neither, and is left alone. Read from the
 * catalogue, so a role without USAGE on that schema can ask.
 */
export async function tablesAreInAbandonedSchema(run: RawSqlRunner): Promise<boolean> {
    const [row] = await run(`
        SELECT EXISTS (SELECT 1 FROM pg_class c
                       WHERE c.relnamespace = to_regnamespace('${ABANDONED_TABLE_SCHEMA}')
                         AND c.relname = 'schema_meta' AND c.relkind = 'r') AS meta,
               EXISTS (${markedViews("1")}) AS views
    `);
    if (row?.meta !== true) return false;
    if (row.views === true) return true;
    try {
        const [stamp] = await run(`SELECT value FROM ${ABANDONED_TABLE_SCHEMA}.schema_meta WHERE key = 'auth_schema_version'`);
        return Number(stamp?.value) > CORA_STAMP;
    } catch {
        // Not readable by this role: without a marked view there is nothing to say it is theirs.
        return false;
    }
}

/**
 * Move the tables back from `corabase` to `cora`. One transaction under the
 * schema-rename lock: a refusal changes nothing, and a database that is not in
 * that state is left as it is.
 *
 * @param session a runner bound to a single connection (not a pool).
 */
export async function moveTablesBackToCora(session: RawSqlRunner): Promise<{ moved: string[] }> {
    return underLock(session, () => inTransaction(session, async () => {
        // Read again under the lock: another process may have just done it.
        if (!(await tablesAreInAbandonedSchema(session))) return { moved: [] };
        await session(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);

        const views = (await session(`${markedViews("v.relname AS name, pg_has_role(current_user, v.relowner, 'USAGE') AS mine")} ORDER BY 1`))
            .map((row) => ({ name: String(row.name),
mine: row.mine === true }));
        const movable = await readMovable(session);
        const [schema] = await session(`
            SELECT pg_has_role(current_user, n.nspowner, 'USAGE') AS mine,
                   has_schema_privilege(current_user, '${CORA_SCHEMA}', 'CREATE') AS target
            FROM pg_namespace n WHERE n.nspname = '${ABANDONED_TABLE_SCHEMA}'
        `);

        const statements = [
            ...views.map((view) => `DROP VIEW ${CORA_SCHEMA}.${ident(view.name)} RESTRICT`),
            ...movable.map((object) => `ALTER ${object.kind} ${ABANDONED_TABLE_SCHEMA}.${ident(object.name)} SET SCHEMA ${CORA_SCHEMA}`),
            `UPDATE ${CORA_SCHEMA}.schema_meta SET value = '${CORA_STAMP}', updated_at = NOW() ` +
                `WHERE key = 'auth_schema_version' AND value ~ '^[0-9]+$' AND value::int > ${CORA_STAMP}`,
            `DELETE FROM ${CORA_SCHEMA}.schema_meta WHERE key = '${VIEWS_KEY}'`,
            `DROP SCHEMA ${ABANDONED_TABLE_SCHEMA} RESTRICT`
        ];

        const notMine = [
            ...views.filter((view) => !view.mine).map((view) => `${CORA_SCHEMA}.${view.name}`),
            ...movable.filter((object) => !object.mine).map((object) => `${ABANDONED_TABLE_SCHEMA}.${object.name}`),
            ...(schema?.mine === true ? [] : [`the "${ABANDONED_TABLE_SCHEMA}" schema`]),
            ...(schema?.target === true ? [] : [`CREATE on the "${CORA_SCHEMA}" schema`])
        ];
        if (notMine.length > 0) throw new TablesBackOwnerRequiredError(notMine, statements);

        // The views first: they hold the names the tables come back to.
        for (const view of views) await session(`DROP VIEW ${CORA_SCHEMA}.${ident(view.name)} RESTRICT`);

        const taken = await takenNames(session, movable);
        if (taken.length > 0) {
            throw new Error(
                `"${CORA_SCHEMA}" already holds ${taken.map((name) => `"${name}"`).join(", ")}, which would come back from ` +
                `"${ABANDONED_TABLE_SCHEMA}". Move or drop ${taken.length === 1 ? "it" : "them"} first. Nothing was changed.`
            );
        }

        const names = new Set(movable.map((object) => object.name));
        const rewrites = await planFunctionRewrites(session, names);
        for (const object of movable) {
            await session(`ALTER ${object.kind} ${ABANDONED_TABLE_SCHEMA}.${ident(object.name)} SET SCHEMA ${CORA_SCHEMA}`);
        }
        const skipped: string[] = [];
        for (const rewrite of rewrites) {
            if (rewrite.mine) await session(rewrite.definition);
            else skipped.push(rewrite.signature);
        }

        // `schema_meta` is one of the tables that just came back.
        await session(`UPDATE ${CORA_SCHEMA}.schema_meta SET value = '${CORA_STAMP}', updated_at = NOW()
            WHERE key = 'auth_schema_version' AND value ~ '^[0-9]+$' AND value::int > ${CORA_STAMP}`);
        await session(`DELETE FROM ${CORA_SCHEMA}.schema_meta WHERE key = '${VIEWS_KEY}'`);
        await session(`DROP SCHEMA ${ABANDONED_TABLE_SCHEMA} RESTRICT`);

        logger.info(
            `Moved ${movable.length} object(s) back from the "${ABANDONED_TABLE_SCHEMA}" schema to "${CORA_SCHEMA}", ` +
            "where every release keeps them, and dropped the schema."
        );
        if (skipped.length > 0) {
            logger.warn(
                `${skipped.length} function(s) this role does not own still name a table as "${ABANDONED_TABLE_SCHEMA}.<name>" ` +
                `and will fail until their owner writes "${CORA_SCHEMA}.<name>": ${skipped.join(", ")}`
            );
        }
        return { moved: movable.map((object) => object.name) };
    }));
}

/** SQL selecting `columns` of the views in `cora` (alias `v`) that carry those builds' marker. */
function markedViews(columns: string): string {
    return `SELECT ${columns} FROM pg_class v
        WHERE v.relnamespace = to_regnamespace('${CORA_SCHEMA}') AND v.relkind = 'v'
          AND starts_with(COALESCE(obj_description(v.oid, 'pg_class'), ''), '${VIEW_MARKER}')`;
}

/**
 * What `corabase` holds that moves: relations (a sequence only when no column
 * of a table there owns it, since those go with their table), and enum,
 * domain, range and standalone composite types. An extension's objects stay.
 */
async function readMovable(session: RawSqlRunner): Promise<Movable[]> {
    const relations = await session(`
        SELECT c.relname AS name, c.relkind AS kind, pg_has_role(current_user, c.relowner, 'USAGE') AS mine
        FROM pg_class c
        WHERE c.relnamespace = to_regnamespace('${ABANDONED_TABLE_SCHEMA}')
          AND c.relkind IN ('r', 'p', 'f', 'v', 'm', 'S')
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.deptype = 'e')
          AND NOT (c.relkind = 'S' AND EXISTS (
                SELECT 1 FROM pg_depend d JOIN pg_class t ON t.oid = d.refobjid
                WHERE d.classid = 'pg_class'::regclass AND d.objid = c.oid AND d.refclassid = 'pg_class'::regclass
                  AND d.deptype IN ('a', 'i') AND t.relnamespace = c.relnamespace))
        ORDER BY c.relname
    `);
    const types = await session(`
        SELECT t.typname AS name, t.typtype AS kind, pg_has_role(current_user, t.typowner, 'USAGE') AS mine
        FROM pg_type t
        WHERE t.typnamespace = to_regnamespace('${ABANDONED_TABLE_SCHEMA}')
          AND (t.typtype IN ('e', 'd', 'r')
               OR (t.typtype = 'c' AND (SELECT r.relkind FROM pg_class r WHERE r.oid = t.typrelid) = 'c'))
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_type'::regclass AND d.objid = t.oid AND d.deptype = 'e')
        ORDER BY t.typname
    `);
    const relationKind: Record<string, Movable["kind"]> = {
        r: "TABLE",
p: "TABLE",
f: "FOREIGN TABLE",
v: "VIEW",
m: "MATERIALIZED VIEW",
S: "SEQUENCE"
    };
    return [
        ...relations.map((row): Movable => ({
            kind: relationKind[String(row.kind)] ?? "TABLE",
name: String(row.name),
mine: row.mine === true
        })),
        ...types.map((row): Movable => ({
            kind: row.kind === "d" ? "DOMAIN" : "TYPE",
name: String(row.name),
mine: row.mine === true
        }))
    ];
}

/** The names among `movable` that `cora` already holds, as a relation or a type. */
async function takenNames(session: RawSqlRunner, movable: Movable[]): Promise<string[]> {
    if (movable.length === 0) return [];
    const names = movable.map((object) => literal(object.name)).join(", ");
    const taken = await session(`
        SELECT relname AS name FROM pg_class WHERE relnamespace = to_regnamespace('${CORA_SCHEMA}') AND relname IN (${names})
        UNION
        SELECT typname FROM pg_type WHERE typnamespace = to_regnamespace('${CORA_SCHEMA}') AND typname IN (${names})
        ORDER BY 1
    `);
    return taken.map((row) => String(row.name));
}

interface FunctionRewrite {
    signature: string;
    definition: string;
    mine: boolean;
}

/**
 * Every SQL or plpgsql function or procedure, in any schema of the database,
 * whose body names one of `names` as `corabase.<name>`, with its definition
 * requalified to `cora.<name>`. A body written `BEGIN ATOMIC` is stored parsed
 * and follows by OID, so it is not here; neither is an extension's function.
 */
async function planFunctionRewrites(session: RawSqlRunner, names: ReadonlySet<string>): Promise<FunctionRewrite[]> {
    if (names.size === 0) return [];
    const functions = await session(`
        SELECT p.oid::regprocedure::text AS signature, pg_get_functiondef(p.oid) AS def,
               pg_has_role(current_user, p.proowner, 'USAGE') AS mine
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE p.prokind IN ('f', 'p')
          AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
          AND p.prolang IN (SELECT l.oid FROM pg_language l WHERE l.lanname IN ('sql', 'plpgsql'))
          AND p.prosrc ~* ${literal(`(^|[^a-z0-9_$."])"?${ABANDONED_TABLE_SCHEMA}"?\\s*\\.`)}
          AND NOT EXISTS (SELECT 1 FROM pg_depend d
                          WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
        ORDER BY 1
    `);
    const rewrites: FunctionRewrite[] = [];
    for (const fn of functions) {
        const def = String(fn.def ?? "");
        const definition = requalify(def, names);
        if (definition !== def) rewrites.push({ signature: String(fn.signature),
definition,
mine: fn.mine === true });
    }
    return rewrites;
}

/**
 * `sql` with every `corabase.<name>` whose name is in `names` written
 * `cora.<name>`: bare or quoted, with or without spaces around the dot. A
 * longer identifier that merely ends in `corabase`, and a name that is not one
 * of the moved objects, are left as they are.
 */
export function requalify(sql: string, names: ReadonlySet<string>): string {
    const pattern = new RegExp(
        `(^|[^A-Za-z0-9_$."])(?:"${ABANDONED_TABLE_SCHEMA}"|${ABANDONED_TABLE_SCHEMA})(\\s*\\.\\s*)` +
        "(?:\"((?:[^\"]|\"\")+)\"|([A-Za-z_][A-Za-z0-9_$]*))",
        "g"
    );
    return sql.replace(pattern, (match: string, before: string, dot: string, quoted: string | undefined, bare: string | undefined) => {
        const name = quoted !== undefined ? quoted.replace(/""/g, "\"") : (bare ?? "").toLowerCase();
        if (!names.has(name)) return match;
        return `${before}${CORA_SCHEMA}${dot}${quoted !== undefined ? `"${quoted}"` : bare}`;
    });
}
