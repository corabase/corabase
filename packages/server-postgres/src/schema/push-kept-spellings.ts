/**
 * What an adopted database states in a way of its own, and `db push` keeps.
 *
 * `schema.sql` can spell a column, a key or a constraint in one way only. A
 * database made by Rails, Django, Prisma or by hand holds the same thing under
 * another: a foreign key called `fk_rails_1a2b`, a primary key called
 * `pk_orders`, `character varying` with no length for text, a domain over the
 * declared type, `DEFAULT 0.00` for 0, a `VIRTUAL` generated column, a
 * `COLLATE`, a `COMMENT`. Atlas reads each as a difference, so the first push
 * of what `cora schema introspect` had just written dropped and added every
 * foreign key, rewrote columns, and was refused as destructive over changes
 * nobody made.
 *
 * As with a DEFAULT the database owns (`push-kept-defaults.ts`), the desired
 * state is made to agree with the database before Atlas plans. Only a spelling
 * is kept, never a difference the definition can state: a column declared
 * `varchar(50)` over a `text` one is still changed, and so is a foreign key
 * whose `onDelete` is another.
 */
import { isDeepStrictEqual } from "node:util";
import type { Queryable } from "./ensure-tables";
import { normalizeFormatType } from "./column-type-drift";
import { sameDecimal } from "./introspect-tables";
import type { ColumnPlan, ForeignKeyPlan, SchemaPlan, TablePlan } from "./plan/types";
import { renderColumnDefinition, renderPgType, renderPrimaryKeyConstraint } from "./plan/render-ddl";
import { isAutomaticUniqueName } from "./undeclarable-constraints";

/** A column as the database holds it. */
export interface LiveColumnSpelling {
    schema: string;
    table: string;
    column: string;
    /** `format_type`, every schema named: `character varying`, `public.email`. */
    type: string;
    /** For a column of a domain, the type the domain is over. */
    base: string | null;
    /** Its own collation, quoted and with its schema; `null` when it is the type's. */
    collation: string | null;
    /** How an identity column takes a value the statement gives. */
    identity: "ALWAYS" | "BY DEFAULT" | null;
    /** What an identity column counts from and by, where that is not 1 and 1. */
    counts: string | null;
    /** A generated column that is computed when read (PostgreSQL 18). */
    virtual: boolean;
    default: string | null;
    notNull: boolean;
    comment: string | null;
}

/** A key as the database holds it: a constraint, or a unique index with none. */
export interface LiveKeySpelling {
    schema: string;
    table: string;
    name: string;
    kind: "primary key" | "foreign key" | "unique" | "unique index";
    columns: string[];
    /** The table a foreign key points at, as `schema.table`, and its columns. */
    target: string | null;
    targetColumns: string[] | null;
    /** What a foreign key does with its row, as `ON DELETE` and `ON UPDATE` spell it. */
    onDelete: string | null;
    onUpdate: string | null;
    deferrable: boolean;
    deferred: boolean;
    /** A UNIQUE exactly as `.unique()` writes it. */
    plain: boolean;
}

export interface LiveSpellings {
    columns: LiveColumnSpelling[];
    keys: LiveKeySpelling[];
    /** The tables whose rows are not written to the log (`UNLOGGED`). */
    unlogged: { schema: string; table: string }[];
    /** The COMMENT of each table that has one. */
    comments: { schema: string; table: string; comment: string }[];
}

const APPLICATION_SCHEMAS = "n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'";

const LIVE_COLUMNS_SQL = `
    SELECT n.nspname AS "schema", c.relname AS "table", a.attname AS "column",
           format_type(a.atttypid, a.atttypmod) AS "type",
           CASE WHEN t.typtype = 'd' THEN format_type(t.typbasetype, t.typtypmod) END AS "base",
           CASE WHEN a.attcollation <> 0 AND a.attcollation <> t.typcollation
                THEN (SELECT format('%I.%I', cn.nspname, co.collname) FROM pg_collation co JOIN pg_namespace cn ON cn.oid = co.collnamespace WHERE co.oid = a.attcollation)
           END AS "collation",
           CASE a.attidentity WHEN 'a' THEN 'ALWAYS' WHEN 'd' THEN 'BY DEFAULT' END AS "identity",
           CASE WHEN a.attidentity <> '' THEN (SELECT format('START WITH %s INCREMENT BY %s', s.seqstart, s.seqincrement) FROM pg_sequence s
               WHERE s.seqrelid = pg_get_serial_sequence(format('%I.%I', n.nspname, c.relname), a.attname)::regclass AND (s.seqstart <> 1 OR s.seqincrement <> 1)) END AS "counts",
           a.attgenerated = 'v' AS "virtual",
           CASE WHEN a.attgenerated = '' THEN pg_get_expr(d.adbin, d.adrelid) END AS "default",
           a.attnotnull AS "notNull",
           col_description(c.oid, a.attnum) AS "comment"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = c.oid AND d.adnum = a.attnum
    WHERE c.relkind = 'r' AND a.attnum > 0 AND NOT a.attisdropped AND ${APPLICATION_SCHEMAS}
    ORDER BY n.nspname, c.relname, a.attnum
`;

const COLUMN_NAMES = (relation: string, numbers: string): string =>
    `(SELECT json_agg(a.attname ORDER BY k.ord) FROM unnest(${numbers}) WITH ORDINALITY AS k(attnum, ord) JOIN pg_attribute a ON a.attrelid = ${relation} AND a.attnum = k.attnum)`;

const RULE = (column: string): string =>
    `CASE ${column} WHEN 'c' THEN 'CASCADE' WHEN 'n' THEN 'SET NULL' WHEN 'd' THEN 'SET DEFAULT' WHEN 'r' THEN 'RESTRICT' WHEN 'a' THEN 'NO ACTION' END`;

const LIVE_KEYS_SQL = `
    SELECT n.nspname AS "schema", c.relname AS "table", con.conname AS "name",
           CASE con.contype WHEN 'p' THEN 'primary key' WHEN 'f' THEN 'foreign key' ELSE 'unique' END AS "kind",
           ${COLUMN_NAMES("c.oid", "con.conkey")} AS "columns",
           CASE WHEN con.contype = 'f' THEN (SELECT tn.nspname || '.' || tc.relname FROM pg_class tc JOIN pg_namespace tn ON tn.oid = tc.relnamespace WHERE tc.oid = con.confrelid) END AS "target",
           CASE WHEN con.contype = 'f' THEN ${COLUMN_NAMES("con.confrelid", "con.confkey")} END AS "targetColumns",
           ${RULE("con.confdeltype")} AS "onDelete", ${RULE("con.confupdtype")} AS "onUpdate",
           con.condeferrable AS "deferrable", con.condeferred AS "deferred",
           con.contype <> 'u' OR pg_get_constraintdef(con.oid) !~ '(NULLS NOT DISTINCT|INCLUDE|DEFERRABLE|WITHOUT OVERLAPS)' AS "plain"
    FROM pg_constraint con
    JOIN pg_class c ON c.oid = con.conrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE con.contype IN ('p', 'f', 'u') AND c.relkind = 'r' AND ${APPLICATION_SCHEMAS}
    UNION ALL
    SELECT n.nspname, c.relname, ic.relname, 'unique index',
           ${COLUMN_NAMES("c.oid", "i.indkey::int2[]")}, NULL, NULL, NULL, NULL, false, false, true
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indrelid
    JOIN pg_class ic ON ic.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE i.indisunique AND NOT i.indisprimary AND i.indisvalid AND i.indpred IS NULL AND i.indexprs IS NULL AND i.indnatts = i.indnkeyatts
      AND c.relkind = 'r' AND ${APPLICATION_SCHEMAS}
      AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid AND con.contype IN ('u', 'x'))
    ORDER BY 1, 2, 3
`;

const LIVE_COMMENTS_SQL = `
    SELECT n.nspname AS "schema", c.relname AS "table", d.description AS "comment"
    FROM pg_description d
    JOIN pg_class c ON c.oid = d.objoid AND d.classoid = 'pg_class'::regclass AND d.objsubid = 0
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND ${APPLICATION_SCHEMAS}
`;

const UNLOGGED_SQL = `
    SELECT n.nspname AS "schema", c.relname AS "table" FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE c.relkind = 'r' AND c.relpersistence = 'u' AND ${APPLICATION_SCHEMAS}
`;

/**
 * How the database spells the tables' columns and keys. In a transaction of
 * its own with only `pg_catalog` on the search path, so a name outside it
 * comes back with its schema and reads the same wherever it is loaded.
 */
export async function readLiveSpellings(client: Queryable): Promise<LiveSpellings> {
    await client.query("BEGIN READ ONLY");
    try {
        await client.query("SET LOCAL search_path TO pg_catalog");
        return {
            columns: (await client.query<LiveColumnSpelling>(LIVE_COLUMNS_SQL)).rows,
            keys: (await client.query<LiveKeySpelling>(LIVE_KEYS_SQL)).rows,
            unlogged: (await client.query<LiveSpellings["unlogged"][number]>(UNLOGGED_SQL)).rows,
            comments: (await client.query<LiveSpellings["comments"][number]>(LIVE_COMMENTS_SQL)).rows
        };
    } finally {
        await client.query("ROLLBACK");
    }
}

const ident = (name: string): string => `"${name.replace(/"/g, "\"\"")}"`;
const literal = (value: string): string => `'${value.replace(/'/g, "''")}'`;
const same = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((each, at) => each === b[at]);

/** `character varying` without a length holds what `text` does. */
const unbounded = (type: string): string => normalizeFormatType(type).replace(/^character varying(?!\()/, "text");

/** `now()` under either of its names. */
const NOW = /^\s*(?:now\(\)|current_timestamp)\s*$/i;
/** A number, bare, in parentheses or cast from a string. */
const NUMBER = /^\(?'?(-?\d+(?:\.\d+)?)'?\)?(?:::[\w\s."(),]+)?$/;

/** Whether the declared DEFAULT is the live one, written another way. */
function sameDefault(column: ColumnPlan, live: string): boolean {
    const declared = column.default;
    if (declared?.kind === "sql") return NOW.test(declared.expression) && NOW.test(live);
    if (declared?.kind !== "literal") return false;
    if (typeof declared.value === "object" && declared.value !== null) {
        const stored = /^'((?:[^']|'')*)'::jsonb?$/.exec(live)?.[1].replace(/''/g, "'");
        try {
            return stored !== undefined && isDeepStrictEqual(JSON.parse(stored), declared.value);
        } catch {
            return false;
        }
    }
    if (typeof declared.value !== "number") return false;
    const number = NUMBER.exec(live)?.[1];
    return number !== undefined && sameDecimal(number, String(declared.value));
}

/** What a serial column is, beside its sequence. */
const BASE_OF_SERIAL: Partial<Record<ColumnPlan["type"]["kind"], string>> = { serial: "integer", bigserial: "bigint", smallserial: "smallint" };

/**
 * Whether the column counts from the sequence `serial` makes with it. One
 * adopted with a sequence made by hand, or whose table was renamed since,
 * counts from another, and a `serial` would start again from 1 beside it.
 */
function hasOwnSequence(live: LiveColumnSpelling): boolean {
    const name = `${live.table}_${live.column}_seq`;
    return /^[\w$]+$/.test(name) && live.default?.replace(/"/g, "") === `nextval('${live.schema}.${name}'::regclass)`;
}

/** The column's definition with the database's spelling of what the two agree on. */
function columnDefinition(column: ColumnPlan, live: LiveColumnSpelling): string {
    const spelled: ColumnPlan = { ...column };
    const type = renderPgType(column.type);
    const agrees = unbounded(type) === unbounded(live.base ?? live.type);
    // Bare in `public`, as Atlas reads it: qualified, it is another type to it.
    const stored = live.base !== null || normalizeFormatType(type) !== normalizeFormatType(live.type) ? live.type.replace(/^public\./, "") : type;
    if (agrees && (stored !== type || live.collation !== null)) {
        spelled.type = { kind: "custom", sqlType: `${stored}${live.collation !== null ? ` COLLATE ${live.collation}` : ""}` };
    }
    const counted = BASE_OF_SERIAL[column.type.kind];
    if (counted && live.default?.startsWith("nextval(") && !hasOwnSequence(live)) {
        spelled.type = { kind: "custom", sqlType: counted };
        spelled.default = { kind: "sql", expression: live.default };
        spelled.nullable = !live.notNull;
    }
    if (live.default !== null && sameDefault(column, live.default)) spelled.default = { kind: "sql", expression: live.default };
    let definition = renderColumnDefinition(spelled);
    if (live.identity === "ALWAYS") definition = definition.replace(" GENERATED BY DEFAULT AS IDENTITY", " GENERATED ALWAYS AS IDENTITY");
    if (live.counts !== null) definition = definition.replace(" AS IDENTITY", ` AS IDENTITY (${live.counts})`);
    if (live.virtual && column.generated) definition = definition.replace(`(${column.generated.expression}) STORED`, `(${column.generated.expression}) VIRTUAL`);
    return definition;
}

/** The foreign key's statement under the name and the deferral the database has. */
function foreignKeySql(fk: ForeignKeyPlan, live: LiveKeySpelling): string {
    const deferral = live.deferrable ? ` DEFERRABLE${live.deferred ? " INITIALLY DEFERRED" : ""}` : "";
    return `${fk.sql.replace(`ADD CONSTRAINT "${fk.constraintName}"`, () => `ADD CONSTRAINT ${ident(live.name)}`)}${deferral}`;
}

/** The type a whole-number column with a sequence behind it is declared with. */
const SERIALS: Record<string, string> = { integer: "SERIAL", bigint: "BIGSERIAL", smallint: "SMALLSERIAL" };

/**
 * The lines of a junction as the database has it. `rel.manyToMany` states two
 * columns and a key over them; a join table may have a key of its own, more
 * columns than the two, or a unique pair and no key at all (Prisma's), and
 * nothing in the definition says so. `undefined` when it lacks a planned
 * column, or nothing keeps a pair from being there twice: the plan is then the
 * definition's.
 */
function junctionLines(table: TablePlan, columns: ReadonlyMap<string, LiveColumnSpelling>, keys: readonly LiveKeySpelling[]): string[] | undefined {
    const planned = new Map(table.columns.map(column => [column.column, column]));
    if ([...planned.keys()].some(column => !columns.has(column))) return undefined;
    const pair = [...table.primaryKey].sort();
    const primary = keys.find(each => each.kind === "primary key");
    const isPair = (each: LiveKeySpelling): boolean => each.kind !== "foreign key" && same([...each.columns].sort(), pair);
    if (!keys.some(isPair)) return undefined;
    const lines = [...columns.values()].map(live => {
        const column = planned.get(live.column);
        // A pivot column the definition gives another type or a DEFAULT is the
        // definition's; one it only names keeps what fills it in the database.
        const stated = column && (column.foreignKey || column.default || unbounded(renderPgType(column.type)) !== unbounded(live.base ?? live.type));
        if (stated) return `${ident(live.column)} ${columnDefinition(column, live)}`;
        const type = normalizeFormatType(live.type);
        const counted = hasOwnSequence(live) ? SERIALS[type] : undefined;
        return [
            ident(live.column), counted ?? live.type,
            live.collation !== null ? `COLLATE ${live.collation}` : "",
            live.identity ? `GENERATED ${live.identity} AS IDENTITY${live.counts !== null ? ` (${live.counts})` : ""}` : "",
            live.default !== null && !counted ? `DEFAULT ${live.default}` : "",
            live.notNull ? "NOT NULL" : ""
        ].filter(Boolean).join(" ");
    });
    if (primary) lines.push(`CONSTRAINT ${ident(primary.name)} PRIMARY KEY (${primary.columns.map(ident).join(", ")})`);
    return lines;
}

/**
 * `schema.sql` with every table the database already has spelled as the
 * database spells it, and one line for each kind of thing that was.
 */
export function withLiveSpellings(desiredSql: string, plan: SchemaPlan, live: LiveSpellings): string {
    const of = <T extends { schema: string; table: string }>(rows: readonly T[], table: TablePlan): T[] =>
        rows.filter(row => row.schema === table.schema && row.table === table.table);
    const comments: string[] = [];
    let sql = desiredSql;
    for (const table of plan.tables) {
        const columns = new Map(of(live.columns, table).map(column => [column.column, column]));
        if (columns.size === 0) continue;
        const keys = of(live.keys, table);
        const head = `CREATE TABLE "${table.schema}"."${table.table}" (\n`;
        const start = sql.indexOf(head);
        const end = sql.indexOf("\n);\n", start);
        if (start === -1 || end === -1) continue;
        let body = `\n${sql.slice(start + head.length, end)}\n`;
        const replace = (line: string, by: string): void => {
            const tail = [",\n", "\n"].find(each => body.includes(`\n  ${line}${each}`));
            if (tail) body = body.replace(`\n  ${line}${tail}`, () => `\n  ${by}${tail}`);
        };

        const key = keys.find(each => each.kind === "primary key");
        const keyName = key && same(key.columns, table.primaryKey) && key.name !== `${table.table}_pkey` ? `CONSTRAINT ${ident(key.name)} ` : "";
        const target = `${ident(table.schema)}.${ident(table.table)}`;
        for (const column of table.columns) {
            const found = columns.get(column.column);
            if (!found || column.columnOwnedByProperty || column.sqlDefinition) continue;
            let definition = columnDefinition(column, found);
            if (column.primaryKey) definition = definition.replace(" PRIMARY KEY", () => ` ${keyName}PRIMARY KEY`);
            if (column.unique) definition = definition.replace(" UNIQUE", () => uniqueClause(table.table, column.column, keys));
            replace(`"${column.column}" ${renderColumnDefinition(column)}`, `"${column.column}" ${definition}`);
        }
        for (const { column, comment } of columns.values()) {
            // Of the columns this file makes: `search.sql` and `vector.sql` make the others, after it.
            if (comment !== null && (table.kind === "junction" || body.includes(`\n  ${ident(column)} `))) {
                comments.push(`COMMENT ON COLUMN ${target}.${ident(column)} IS ${literal(comment)};`);
            }
        }
        if (table.primaryKey.length > 1) {
            const clause = renderPrimaryKeyConstraint(table);
            replace(clause, `${keyName}${clause}`);
        }
        const own = table.kind === "junction" ? junctionLines(table, columns, keys) : undefined;
        if (own) body = `\n${own.map(line => `  ${line}`).join(",\n")}\n`;
        // Before any foreign key points at it: Postgres refuses the change after.
        const unlogged = of(live.unlogged, table).length > 0 ? `\n);\n\nALTER TABLE ${target} SET UNLOGGED;\n${sql.slice(end + "\n);\n".length)}` : undefined;
        sql = sql.slice(0, start) + head + body.slice(1, -1) + (unlogged ?? sql.slice(end));

        const planned = new Set(table.columns.flatMap(column => column.foreignKey ? [column.foreignKey.constraintName] : []));
        const used = new Set<string>();
        for (const { foreignKey: fk } of table.columns) {
            if (!fk) continue;
            const matching = keys.filter(each => each.kind === "foreign key" && same(each.columns, [fk.column])
                && each.target === `${fk.targetSchema}.${fk.targetTable}` && same(each.targetColumns ?? [], [fk.targetColumn]));
            const kept = matching.find(each => each.name === fk.constraintName)
                ?? matching.find(each => !planned.has(each.name) && !used.has(each.name));
            if (!kept) continue;
            used.add(kept.name);
            const onUpdate = own && !fk.onUpdate && kept.onUpdate !== "NO ACTION" ? ` ON UPDATE ${kept.onUpdate}` : "";
            sql = sql.replace(`${fk.sql};\n`, () => `${foreignKeySql({ ...fk, sql: fk.sql + onUpdate }, kept)};\n`);
        }
        const comment = of(live.comments, table)[0]?.comment;
        if (comment !== undefined) comments.push(`COMMENT ON TABLE ${target} IS ${literal(comment)};`);
    }
    if (comments.length === 0) return sql;
    return `${sql.replace(/\s*$/, "\n")}\n-- Comments the database holds, read before planning so the push leaves them as they are.\n${comments.join("\n")}\n`;
}

/**
 * What a column declared `.unique()` says about it: the constraint under the
 * database's name, or nothing where a unique index, or a UNIQUE that says more
 * (deferrable, NULLS NOT DISTINCT), does it already. Those stay out of the plan.
 */
function uniqueClause(table: string, column: string, keys: readonly LiveKeySpelling[]): string {
    const over = keys.filter(key => same(key.columns, [column]));
    const constraints = over.filter(key => key.kind === "unique");
    if (constraints.some(key => key.plain && isAutomaticUniqueName(key.name, table, column))) return " UNIQUE";
    const named = constraints.find(key => key.plain);
    if (named) return ` CONSTRAINT ${ident(named.name)} UNIQUE`;
    return constraints.length > 0 || over.some(key => key.kind === "unique index") ? "" : " UNIQUE";
}
