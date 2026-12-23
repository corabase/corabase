/**
 * A label a plan adds to an enum, kept apart from what uses it.
 *
 * PostgreSQL refuses a label in the transaction that added it ("unsafe use of
 * new value", 55P04): as a default, in a policy, in a CHECK. A push and a
 * migration are one transaction each, so a new label made the default at once
 * failed on every try. A label is only ever added, and one too many refuses
 * nothing, so it can be committed before the rest is known to work.
 */
import path from "path";
import { splitSqlStatements } from "./destructive-sql";

const IDENT = String.raw`(?:"(?:[^"]|"")+"|[A-Za-z_][A-Za-z0-9_$]*)`;
const ADD_LABEL_RE = new RegExp(String.raw`^ALTER\s+TYPE\s+${IDENT}(?:\.${IDENT})?\s+ADD\s+VALUE\s+(?:IF\s+NOT\s+EXISTS\s+)?('(?:[^']|'')*')`, "i");

/** Whether `statement` adds a label to an enum. */
export const addsLabel = (statement: string): boolean => ADD_LABEL_RE.test(statement);

/** A migration as the two it has to be: the labels, then what uses them. */
export interface SplitMigration {
    labels: { file: string; sql: string };
    rest: { file: string; sql: string };
}

/**
 * The migration `file` in two, or `undefined` when nothing in it names a label
 * it adds. The labels take its version and the rest the second after, so both
 * come after every migration there was.
 */
export function splitOffLabels(file: string, sql: string): SplitMigration | undefined {
    const added = splitSqlStatements(sql).filter(addsLabel);
    let rest = sql;
    for (const statement of added) {
        const at = rest.indexOf(`${statement};`);
        if (at === -1) return undefined;
        // With the line Atlas writes above it.
        const before = rest.slice(0, at).replace(/--[^\n]*\n[ \t]*$/, "");
        rest = before + rest.slice(at + statement.length + 1).replace(/^\s*\n/, "");
    }
    if (!added.some(statement => rest.includes(ADD_LABEL_RE.exec(statement)?.[1] ?? ""))) return undefined;
    const name = /^(\d{4})(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(.*)\.sql$/.exec(path.basename(file));
    if (!name) return undefined;
    const [year, month, day, hour, minute, second] = name.slice(1, 7).map(Number);
    const next = new Date(Date.UTC(year, month - 1, day, hour, minute, second + 1)).toISOString().replace(/\D/g, "").slice(0, 14);
    return {
        labels: {
            file: path.join(path.dirname(file), `${name.slice(1, 7).join("")}${name[7]}_enum_labels.sql`),
            sql: [
                "-- Corabase: PostgreSQL refuses a label in the transaction that adds it, and the",
                "-- next migration uses one of these.",
                ...added.map(statement => `${statement};`),
                ""
            ].join("\n")
        },
        rest: { file: path.join(path.dirname(file), `${next}${name[7]}.sql`), sql: rest }
    };
}
