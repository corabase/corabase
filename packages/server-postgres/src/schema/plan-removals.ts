/**
 * What a push's plan takes off a column or a table without destroying a row,
 * in words: a DEFAULT, a NOT NULL, a collation, a comment, a domain.
 *
 * A push makes the table match `backend/schema`, so what somebody set by hand
 * goes. The plan showed that as `ALTER COLUMN "note" TYPE text` for a column
 * that is text already, or not at all when the push had nothing to confirm.
 *
 * Side-effect free, so it is unit-tested without Atlas or a database.
 */
import { extractPlanStatements, fromAlterTable, splitClauses } from "./destructive-sql";

/** A column as the database holds it now. */
export interface LiveColumnSetting {
    schema: string;
    table: string;
    column: string;
    default: string | null;
    /** The column's own collation, `null` when it is its type's. */
    collation: string | null;
    /** The domain it is of, as its type is spelled, `null` for a plain type. */
    domain?: string | null;
}

/** Every column with a DEFAULT or a collation of its own, outside the system schemas. */
export const COLUMN_SETTINGS_SQL = `
    SELECT n.nspname AS "schema", c.relname AS "table", a.attname AS "column",
           pg_get_expr(d.adbin, d.adrelid) AS "default",
           CASE WHEN a.attcollation <> t.typcollation THEN (SELECT quote_ident(co.collname) FROM pg_collation co WHERE co.oid = a.attcollation) END AS "collation",
           CASE WHEN t.typtype = 'd' THEN format_type(t.oid, NULL) END AS "domain"
    FROM pg_attribute a
    JOIN pg_class c ON c.oid = a.attrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_type t ON t.oid = a.atttypid
    LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
    WHERE c.relkind IN ('r', 'p') AND a.attnum > 0 AND NOT a.attisdropped
      AND (d.oid IS NOT NULL OR t.typtype = 'd' OR (a.attcollation <> 0 AND a.attcollation <> t.typcollation))
      AND n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg\\_%'
`;

const NAME = String.raw`"((?:[^"]|"")+)"`;
const TABLE_RE = new RegExp(String.raw`^ALTER\s+TABLE\s+${NAME}\.${NAME}\s+([\s\S]*)$`, "i");
const DROPPED_RE = new RegExp(String.raw`^ALTER\s+COLUMN\s+${NAME}\s+DROP\s+(DEFAULT|NOT\s+NULL)$`, "i");
const TYPED_RE = new RegExp(String.raw`^ALTER\s+COLUMN\s+${NAME}\s+TYPE\s+([\s\S]+)$`, "i");
const COMMENT_RE = new RegExp(String.raw`^COMMENT\s+ON\s+(TABLE|COLUMN)\s+${NAME}\.${NAME}(?:\.${NAME})?\s+IS\s+(?:NULL|'')$`, "i");
const unquote = (name: string): string => name.replace(/""/g, "\"");

/** `public.email` and `"email"` name one type: compared by the last part. */
const sameType = (a: string, b: string): boolean => {
    const last = (type: string): string => type.trim().replace(/^.*\./, "").replace(/"/g, "").toLowerCase();
    return last(a) === last(b);
};

/** One line for each thing `plan` removes, or none. */
export function describePlanRemovals(plan: string, live: readonly LiveColumnSetting[]): string[] {
    const lines: string[] = [];
    for (const raw of extractPlanStatements(plan)) {
        const comment = COMMENT_RE.exec(raw);
        if (comment) {
            const [, , schema, table, column] = comment;
            lines.push(`${unquote(schema)}.${unquote(table)}${column ? `.${unquote(column)}` : ""} loses its COMMENT: a description in backend/schema is not written to the database`);
            continue;
        }
        const alter = TABLE_RE.exec(fromAlterTable(raw));
        if (!alter) continue;
        const [schema, table] = [unquote(alter[1]), unquote(alter[2])];
        for (const clause of splitClauses(alter[3]).map(each => each.trim())) {
            const settingOf = (column: string) => live.find(each => each.schema === schema && each.table === table && each.column === column);
            const dropped = DROPPED_RE.exec(clause);
            if (dropped) {
                const column = unquote(dropped[1]);
                const value = settingOf(column)?.default;
                lines.push(/^DEFAULT$/i.test(dropped[2])
                    ? `${schema}.${table}.${column} loses its DEFAULT${value ? ` ${value}` : ""}: backend/schema declares none (\`.dbDefault()\` keeps the database's)`
                    : `${schema}.${table}.${column} loses its NOT NULL: backend/schema does not say \`.notNull()\``);
                continue;
            }
            const typed = TYPED_RE.exec(clause);
            const domain = typed ? settingOf(unquote(typed[1]))?.domain : undefined;
            if (typed && domain && !sameType(domain, typed[2])) {
                lines.push(`${schema}.${table}.${unquote(typed[1])} stops being of the domain ${domain}, and its rules no longer hold for it (\`col.custom({ dataType: "${domain}" })\` keeps it)`);
            }
            const collation = typed ? settingOf(unquote(typed[1]))?.collation : undefined;
            if (typed && collation && !/\bCOLLATE\b/i.test(typed[2])) {
                lines.push(`${schema}.${table}.${unquote(typed[1])} loses its COLLATE ${collation}: its order, and what compares equal, become the database's own`);
            }
        }
    }
    return lines;
}
