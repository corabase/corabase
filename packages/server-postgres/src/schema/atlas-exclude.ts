/**
 * The names `db push` hands Atlas's `--exclude`, spelled so they match.
 *
 * An exclude is the only thing between `atlas schema apply --auto-approve` and
 * an object Corabase does not own: a table no collection backs, a hand-written
 * index, a CHECK constraint, the search and vector columns Corabase applies
 * itself. Atlas reads each one as a line of CSV with `.` for the separator, and
 * each field as a glob; the flag itself is a line of CSV too, separated by
 * commas. So a name is not a pattern as it stands. Measured on 1.4.4:
 *
 *  - a `.` in a name makes one more part, and Atlas refuses the whole command,
 *    `too many parts in pattern` — so every push fails on that database;
 *  - `[`, `]`, `*` and `?` are glob syntax. `[v1]` is a class matching `v` or
 *    `1`, so `idx[v1]` matches `idxv` and not the index called `idx[v1]`:
 *    nothing is excluded, nothing is reported, and Atlas plans the drop. For
 *    an index that drop is not gated, so it applied without a word;
 *  - a `,` makes two patterns of one, of which neither names the object, with
 *    the same silent end; and a `"` where CSV expects none fails the command.
 *
 * So each part is escaped on its own: glob syntax with `\`, and a part holding
 * a `.`, a `"` or a line break is quoted the way CSV quotes. Exact both ways, on
 * each of 1.3.3, 1.3.4, 1.3.10, 1.4.0, 1.4.2 and 1.4.4 (30 awkward names):
 * a pattern that also matched a near-namesake (`?` for a `.`) kept Atlas from a
 * table of the project's, and the push said it had finished. The commas are
 * the flag's business: {@link atlasExcludeFlag}.
 *
 * Code that reads these patterns back — the migration stripper, the generated
 * column ownership check, the index ownership check — reads them with
 * {@link excludePatternParts}, the exact inverse for a pattern built here.
 */

/** `text` as one CSV field, quoted when it holds one of `special`. */
const csvField = (text: string, special: RegExp): string => special.test(text) ? `"${text.replace(/"/g, "\"\"")}"` : text;

/** What on a table is not a column, as Atlas selects it: a UNIQUE or an EXCLUDE is an index there. */
const NOT_A_COLUMN = "[type=index|check|fk|trigger]";

/**
 * One part of an Atlas `--exclude` pattern that matches exactly this name. A
 * carriage return is the one character no CSV carries through, so it is a `?`.
 */
export function atlasExcludeSegment(name: string, selector = ""): string {
    return csvField(name.replace(/[\\*?[\]]/g, ch => `\\${ch}`).replace(/\r/g, "?") + selector, /[".\n]/);
}

/**
 * The pattern that matches exactly the object these names qualify:
 * `(schema, table)` for a table, `(schema, table, object)` for a column, an
 * index or a constraint. Three parts for anything on a table: a two-part
 * pattern reads as a table, matches nothing, and reports no error.
 */
export function atlasExcludePattern(...parts: string[]): string {
    return parts.map(part => atlasExcludeSegment(part)).join(".");
}

/** A pattern as the value of one `--exclude`. */
export function atlasExcludeFlag(pattern: string): string {
    return csvField(pattern, /[",\n]/);
}

/**
 * `patterns` for indexes, constraints and triggers, none of them hiding a
 * column in `columns` (each `[schema, table, column]`). A pattern goes by name
 * alone, so a hand-made index called `total` kept Atlas from ever seeing the
 * new column `total`.
 */
export function sparingColumns(patterns: readonly string[], columns: readonly (readonly [string, string, string])[]): string[] {
    const declared = new Map(columns.map(column => [atlasExcludePattern(...column), column]));
    return patterns.map(pattern => {
        const column = declared.get(pattern);
        if (column === undefined) return pattern;
        const [schema, table, name] = column;
        return `${atlasExcludePattern(schema, table)}.${atlasExcludeSegment(name, NOT_A_COLUMN)}`;
    });
}

/**
 * The names a pattern from {@link atlasExcludePattern} was built from, or
 * `undefined` for one that is not a plain name — a wildcard such as `auth.*`.
 */
export function excludePatternParts(pattern: string): string[] | undefined {
    const parts: string[] = [];
    let name = "";
    let quoted = false;
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === "\"") {
            if (quoted && pattern[i + 1] === "\"") name += pattern[i++];
            else quoted = !quoted;
        } else if (ch === "." && !quoted) {
            parts.push(name);
            name = "";
        } else if (ch === "\\" && i + 1 < pattern.length) {
            name += pattern[++i];
        } else if (ch === "?") {
            name += "\r";
        } else if (ch === "*" || ch === "[" || ch === "]") {
            return undefined;
        } else {
            name += ch;
        }
    }
    return [...parts, name];
}
