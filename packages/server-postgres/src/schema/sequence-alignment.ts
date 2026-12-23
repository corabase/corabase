/**
 * Moving a new sequence past the keys a table already holds.
 *
 * Making an existing integer key `identity` or `serial` gives it a sequence
 * that starts at 1, over a table whose rows hold 1, 2, 3 …: the next insert
 * takes 1 and fails on the primary key, and so does each one after it until the
 * sequence has walked past every row. Nothing in the plan says so, and Postgres
 * does not look.
 *
 * Side-effect free; `test/sequence-alignment-pglite.test.ts` runs it.
 */
import { withoutSpans } from "../utils/sql-lexer";
import { extractPlanStatements, fromAlterTable } from "./destructive-sql";

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const ALTER_TABLE_RE = new RegExp(String.raw`^ALTER\s+TABLE\s+(?:IF\s+EXISTS\s+)?(?:ONLY\s+)?(${IDENT}(?:\.${IDENT})?)\s`, "i");
const GAINS_SEQUENCE_RE = new RegExp(
    String.raw`\bALTER\s+(?:COLUMN\s+)?(${IDENT})\s+(?:ADD\s+GENERATED\s+(?:ALWAYS|BY\s+DEFAULT)\s+AS\s+IDENTITY\b|SET\s+DEFAULT\s+nextval\s*\()`, "gi"
);

const literal = (text: string): string => `'${text.replace(/'/g, "''")}'`;
const unquote = (ident: string): string => ident.startsWith("\"") ? ident.slice(1, -1).replace(/""/g, "\"") : ident.toLowerCase();

/** A column of an existing table that a plan gives a sequence. */
export interface SequencedColumn {
    /** The table as the plan names it, quoted. */
    table: string;
    column: string;
}

/** The columns of existing tables `sql` turns into `identity` or `serial`. */
export function columnsGainingSequence(sql: string): SequencedColumn[] {
    return extractPlanStatements(sql).flatMap(raw => {
        const statement = withoutSpans(fromAlterTable(raw), ["string"]);
        const table = ALTER_TABLE_RE.exec(statement)?.[1];
        if (!table) return [];
        return [...statement.matchAll(GAINS_SEQUENCE_RE)].map(match => ({ table, column: unquote(match[1]) }));
    });
}

/**
 * Set each column's sequence to the highest value the column holds, so the next
 * one is free. Never backwards, and nothing on an empty table. Reads as the
 * owner: a table with `FORCE ROW LEVEL SECURITY` would show it only the rows
 * its policies admit, so that is lifted for the read and put back.
 *
 * Empty when `sql` gives no existing column a sequence.
 */
export function alignSequencesSql(sql: string): string {
    return columnsGainingSequence(sql).map(({ table, column }) => `DO $cora_sequence$
DECLARE
    seq text := pg_get_serial_sequence(${literal(table)}, ${literal(column)});
    forced boolean := (SELECT relforcerowsecurity FROM pg_class WHERE oid = to_regclass(${literal(table)}));
    highest bigint;
    reached bigint;
BEGIN
    IF seq IS NULL THEN RETURN; END IF;
    IF forced THEN ALTER TABLE ${table} NO FORCE ROW LEVEL SECURITY; END IF;
    EXECUTE format('SELECT max(%I)::bigint FROM ${table.replace(/'/g, "''").replace(/%/g, "%%")}', ${literal(column)}) INTO highest;
    IF forced THEN ALTER TABLE ${table} FORCE ROW LEVEL SECURITY; END IF;
    EXECUTE 'SELECT last_value FROM ' || seq INTO reached;
    IF highest >= reached THEN PERFORM setval(seq, highest); END IF;
END
$cora_sequence$;`).join("\n");
}
