/**
 * The SQL that lets a plan drop or retype a column (or drop a table) which a
 * policy or a view of Corabase's reads, in `db push` and in a generated
 * migration alike.
 *
 * PostgreSQL refuses both while a dependant exists:
 *
 *     cannot drop column owner of table items because other objects depend on it
 *     cannot alter type of a column used in a policy definition
 *
 * Atlas has no model of a policy or a view, so it plans the change regardless.
 * A push then failed on every run, and a migration was worse: `db generate`
 * replays the directory from scratch, so one file that cannot apply stopped
 * every later `generate` too.
 *
 * Three blocks, each one string to run as it is:
 *
 *  - {@link releaseDependentsSql}, before the plan's statements: takes the
 *    dependants out of the way;
 *  - {@link restoreDependentsSql}, straight after them: puts back exactly
 *    (roles, command, mode, expressions, comment) every policy that reads only
 *    retyped columns;
 *  - {@link finishDependentsSql}, after the declared policies were written: a
 *    migration's last word on what the first block left closed.
 *
 * The table is never more open in between than it was. A permissive policy that
 * goes narrows access. A restrictive one would widen it, so it is replaced,
 * under its own name, by one that refuses everybody: the declared rule rewrites
 * it, or the orphan cleanup drops it, and a run that dies before either leaves a
 * table that answers no signed-in request until the next push or boot.
 *
 * What stands in the way is read from the catalogue when the block runs, not
 * when it is written: a migration runs later, against a database nobody can
 * inspect from here. A view, or a policy on a dropped column, that Corabase did
 * not write is not dropped: nobody has its replacement, so the block stops and
 * names it.
 *
 * Side-effect free; `test/column-dependents-pglite.test.ts` runs the blocks.
 */
import { ADMIN_REQUEST_POLICY_SUFFIX } from "@corabase/utils";
import { isGeneratedPolicyName, POLICY_STAMP_PREFIX, type PolicyRef } from "../security/policy-drift";
import { parseColumnMutations, parseTableDrops } from "./generated-column-conflicts";
import { COMPAT_SCHEMA_MARKER } from "./legacy-schema";
import { VIEW_ROWS_COMMENT_PREFIX } from "./plan/view-names";

const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;

/** A policy the schema declares, as `parseExpectedPolicies` reads it. */
export type DeclaredPolicy = Pick<PolicyRef, "schema" | "table" | "name">;

/** Whether `sql` drops or retypes anything another object could be reading. */
export const changesWhatOthersRead = (sql: string): boolean => parseColumnMutations(sql).length > 0 || parseTableDrops(sql).length > 0;

/** A policy or a view that reads what a plan changes, as {@link dependentsQuery} lists it. */
export interface ColumnDependent {
    kind: "policy" | "view";
    schema: string;
    /** The policy's table, or the view itself. */
    relation: string;
    /** The policy's name; `null` for a view. */
    policy: string | null;
    /** Corabase wrote it, so its replacement is about to be written. */
    ours: boolean;
    /** It reads something that is dropped, not only retyped. */
    lost: boolean;
    permissive: boolean | null;
    /** Its own table is dropped, and it with it. */
    table_goes: boolean;
}

/**
 * Every dependant of what `sql` drops or retypes, or `undefined` when it does
 * neither. A plain read: `db push --dry-run` lists it, and the block below runs
 * on the same rows. The compatibility views over the tables that moved to
 * `cora` are left out: `withCompatViewsLifted` takes them away around the
 * change and puts them back.
 *
 * `ours` for a policy is the test `isWrittenByCorabase` makes, plus a name the
 * schema declares, and only on a table the schema declares or the plan drops:
 * another project's table in the same database keeps its rules, whoever wrote
 * them. For a view it is the comment `views.sql` leaves on its own.
 */
export function dependentsQuery(sql: string, declared: readonly DeclaredPolicy[]): string | undefined {
    if (!changesWhatOthersRead(sql)) return undefined;
    const changes = [
        ...parseColumnMutations(sql).map(m => [m.schema ?? null, m.table, m.column, m.kind]),
        ...parseTableDrops(sql).map(t => [t.schema ?? null, t.table, null, "drop"])
    ];
    // Each table once, and by name only the policies nothing else tells apart:
    // this is written into migrations, and a project has a policy per rule.
    const tables = new Map(declared.map(p => [`${p.schema}.${p.table}`, [p.schema, p.table, null]]));
    const policies = [
        ...tables.values(),
        ...declared.filter(p => !isGeneratedPolicyName(p.name, p.table) && !p.name.startsWith(`${p.table}_default_`)).map(p => [p.schema, p.table, p.name])
    ];
    return `WITH RECURSIVE declared(nsp, tbl, pol) AS (
        SELECT x->>0, x->>1, x->>2 FROM jsonb_array_elements(${literal(JSON.stringify(policies))}::jsonb) AS e(x)
    ), changed(rel, att, lost) AS (
        SELECT c.oid, a.attnum, x->>3 = 'drop'
        FROM jsonb_array_elements(${literal(JSON.stringify(changes))}::jsonb) AS e(x)
        JOIN pg_class c ON c.relname = x->>1 AND c.relkind IN ('r', 'p')
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = coalesce(x->>0, n.nspname)
        LEFT JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = x->>2 AND NOT a.attisdropped
        WHERE x->>2 IS NULL OR a.attnum IS NOT NULL
    ), reads(view) AS (
        SELECT w.ev_class FROM changed g
        JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = g.rel AND d.classid = 'pg_rewrite'::regclass AND (g.att IS NULL OR d.refobjsubid = g.att)
        JOIN pg_rewrite w ON w.oid = d.objid AND w.ev_class <> g.rel
        UNION
        SELECT w.ev_class FROM reads
        JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = reads.view AND d.classid = 'pg_rewrite'::regclass
        JOIN pg_rewrite w ON w.oid = d.objid AND w.ev_class <> reads.view
    ), gone(rel, att, lost) AS (
        SELECT rel, att, lost FROM changed UNION ALL SELECT view, NULL, true FROM reads
    )
    SELECT 'view' AS kind, n.nspname::text AS schema, c.relname::text AS relation, NULL::text AS policy,
           coalesce(obj_description(c.oid, 'pg_class'), '') ~ '^(rebase:view:|${VIEW_ROWS_COMMENT_PREFIX})' AS ours,
           true AS lost, NULL::boolean AS permissive, false AS table_goes, c.oid AS id,
           CASE c.relkind WHEN 'm' THEN 'MATERIALIZED VIEW' ELSE 'VIEW' END AS head, NULL::text AS clauses, NULL::text AS nobody, NULL::text AS note
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE c.oid IN (SELECT view FROM reads)
        AND coalesce(obj_description(n.oid, 'pg_namespace'), '') NOT LIKE '${COMPAT_SCHEMA_MARKER}%'
    UNION ALL
    SELECT 'policy', n.nspname, c.relname, p.polname,
           (EXISTS (SELECT 1 FROM declared WHERE nsp = n.nspname AND tbl = c.relname) OR goes.it)
               AND (coalesce(obj_description(p.oid, 'pg_policy'), '') ~ '^${POLICY_STAMP_PREFIX}[0-9a-f]{64}$'
                    OR p.polname ~ ${literal(ADMIN_REQUEST_POLICY_SUFFIX.source)}
                    OR EXISTS (SELECT 1 FROM declared WHERE nsp = n.nspname AND tbl = c.relname AND pol = p.polname)
                    OR (left(p.polname, length(c.relname) + 1) = c.relname || '_'
                        AND (octet_length(p.polname) = 63
                             OR substr(p.polname, length(c.relname) + 2) ~ '^((select|insert|update|delete|all)_[0-9a-f]{7}(_[0-9]+)?|default_(edge|admin|self)_.*)$'))),
           q.lost, p.polpermissive, goes.it, p.oid,
           format('CREATE POLICY %I ON %I.%I AS %s FOR %s TO %s', p.polname, n.nspname, c.relname,
               CASE WHEN p.polpermissive THEN 'PERMISSIVE' ELSE 'RESTRICTIVE' END,
               CASE p.polcmd WHEN 'r' THEN 'SELECT' WHEN 'a' THEN 'INSERT' WHEN 'w' THEN 'UPDATE' WHEN 'd' THEN 'DELETE' ELSE 'ALL' END,
               (SELECT string_agg(CASE WHEN o = 0 THEN 'PUBLIC' ELSE quote_ident(pg_get_userbyid(o)) END, ', ') FROM unnest(p.polroles) AS o)),
           coalesce(' USING (' || pg_get_expr(p.polqual, p.polrelid) || ')', '') || coalesce(' WITH CHECK (' || pg_get_expr(p.polwithcheck, p.polrelid) || ')', ''),
           CASE WHEN p.polcmd = 'a' THEN '' ELSE ' USING (false)' END || CASE WHEN p.polcmd IN ('a', 'w', '*') THEN ' WITH CHECK (false)' ELSE '' END,
           obj_description(p.oid, 'pg_policy')
    FROM (SELECT d.objid, bool_or(g.lost) AS lost FROM gone g
          JOIN pg_depend d ON d.classid = 'pg_policy'::regclass AND d.refclassid = 'pg_class'::regclass AND d.refobjid = g.rel AND (g.att IS NULL OR d.refobjsubid = g.att)
          GROUP BY d.objid) q
    JOIN pg_policy p ON p.oid = q.objid JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM changed WHERE rel = c.oid AND att IS NULL) AS it) goes`;
}

/**
 * Take every dependant of the columns `sql` drops or retypes, and of the
 * tables it drops, out of the way. Empty when it does neither.
 */
export function releaseDependentsSql(sql: string, declared: readonly DeclaredPolicy[]): string {
    const dependents = dependentsQuery(sql, declared);
    if (!dependents) return "";
    return `DO $cora_release$
DECLARE
    r record;
BEGIN
    DROP TABLE IF EXISTS pg_temp.cora_dependents;
    CREATE TEMP TABLE cora_dependents AS
    ${dependents};
    FOR r IN SELECT * FROM pg_temp.cora_dependents WHERE NOT ours AND lost AND NOT table_goes ORDER BY kind, policy LOOP
        IF r.kind = 'view' THEN
            RAISE EXCEPTION 'The view %.% reads a column this change drops or retypes, and Corabase did not create it: drop it first, and create it again afterwards.', quote_ident(r.schema), quote_ident(r.relation)
                USING ERRCODE = 'dependent_objects_still_exist';
        END IF;
        RAISE EXCEPTION 'The policy % on %.% reads a column this change drops, and Corabase did not write it: rewrite it without the column, or drop it, first.', quote_ident(r.policy), quote_ident(r.schema), quote_ident(r.relation)
            USING ERRCODE = 'dependent_objects_still_exist';
    END LOOP;
    FOR r IN SELECT * FROM pg_temp.cora_dependents WHERE kind = 'policy' LOOP
        EXECUTE format('DROP POLICY %I ON %I.%I', r.policy, r.schema, r.relation);
        -- Without a restrictive policy the table would answer more than it did.
        IF NOT r.permissive THEN
            EXECUTE r.head || r.nobody;
            UPDATE pg_temp.cora_dependents SET id = (SELECT p.oid FROM pg_policy p WHERE p.polname = r.policy AND p.polrelid = format('%I.%I', r.schema, r.relation)::regclass)
            WHERE id = r.id AND kind = 'policy';
            IF r.note IS NOT NULL THEN EXECUTE format('COMMENT ON POLICY %I ON %I.%I IS %L', r.policy, r.schema, r.relation, r.note); END IF;
        END IF;
    END LOOP;
    -- Last created first, so a view goes before the ones it reads.
    FOR r IN SELECT * FROM pg_temp.cora_dependents WHERE kind = 'view' ORDER BY id DESC LOOP
        EXECUTE format('DROP %s %I.%I', r.head, r.schema, r.relation);
    END LOOP;
END
$cora_release$;`;
}

/**
 * Put back every policy that read only retyped columns. One Corabase wrote
 * whose expression no longer fits the new type stays out of the way instead,
 * closed when it was restrictive: its declared rule is about to be written
 * again. One it did not write stops the change.
 */
export function restoreDependentsSql(): string {
    return `DO $cora_restore$
DECLARE
    r record;
BEGIN
    FOR r IN SELECT * FROM pg_temp.cora_dependents WHERE kind = 'policy' AND NOT lost LOOP
        BEGIN
            EXECUTE format('DROP POLICY IF EXISTS %I ON %I.%I', r.policy, r.schema, r.relation);
            EXECUTE r.head || r.clauses;
            IF r.note IS NOT NULL THEN EXECUTE format('COMMENT ON POLICY %I ON %I.%I IS %L', r.policy, r.schema, r.relation, r.note); END IF;
        EXCEPTION WHEN OTHERS THEN
            IF NOT r.ours THEN
                RAISE EXCEPTION 'The policy % on %.% cannot be put back after its column changed type: %', quote_ident(r.policy), quote_ident(r.schema), quote_ident(r.relation), SQLERRM
                    USING HINT = 'Corabase did not write it. Rewrite it for the new type, or drop it, and run this again.';
            END IF;
            UPDATE pg_temp.cora_dependents SET lost = true WHERE id = r.id AND kind = 'policy';
        END;
    END LOOP;
END
$cora_restore$;`;
}

/**
 * Drop the policies {@link releaseDependentsSql} closed and nothing declares
 * any more, and the notes the blocks kept. A push leaves this to its orphan
 * cleanup; a migration may run where there is none.
 */
export function finishDependentsSql(): string {
    return `DO $cora_finish$
DECLARE
    r record;
BEGIN
    FOR r IN SELECT h.* FROM pg_temp.cora_dependents h
             -- By oid: a declared rule written over it since may refuse everybody too.
             JOIN pg_policy p ON p.oid = h.id
             WHERE h.kind = 'policy' AND h.lost AND NOT h.permissive
    LOOP
        EXECUTE format('DROP POLICY %I ON %I.%I', r.policy, r.schema, r.relation);
    END LOOP;
    DROP TABLE pg_temp.cora_dependents;
END
$cora_finish$;`;
}
