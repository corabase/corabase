import { isPrototypePollutingKey } from "@corabase/utils";
import { unescapeCsvFormula } from "../../data_export/export/export";
import { inEnglish, type Translate } from "../../util/in_english";

/**
 * Delimiters sniffed from the header row, most common first.
 *
 * A spreadsheet saved as "CSV" in a locale that uses the comma as a decimal
 * separator is semicolon-delimited, and a tab-separated file saved as `.csv`
 * happens often enough to be worth reading.
 */
const CANDIDATE_DELIMITERS = [",", ";", "\t"];

/**
 * Split CSV text into rows of raw cells, RFC 4180 style.
 *
 * Quoted fields may contain the delimiter, newlines and doubled quotes; this is
 * the exact inverse of the quoting the export's `entryToCSVRow` writes, and
 * `parseCsvToObjects` undoes its formula escape, so a file this admin produced
 * reads back into the cells it was built from.
 */
export function parseCsvRows(text: string, delimiter = ","): string[][] {
    return readCsv(text, delimiter).rows;
}

/** The rows, the line of the file each starts on, and the line of a quote that is never closed (0: none). */
function readCsv(text: string, delimiter: string): { rows: string[][]; lines: number[]; openQuote: number } {
    const rows: string[][] = [];
    const lines: number[] = [];
    let line = 1;
    let startedAt = 1;
    let quoteAt = 0;
    let row: string[] = [];
    let field = "";
    let quoted = false;
    let inQuotes = false;
    let i = 0;

    const endField = () => {
        row.push(field);
        field = "";
        quoted = false;
    };

    while (i < text.length) {
        const char = text[i];

        if (inQuotes) {
            if (char === "\"") {
                // A doubled quote is a literal one; a single quote closes the field.
                if (text[i + 1] === "\"") {
                    field += "\"";
                    i += 2;
                    continue;
                }
                inQuotes = false;
                i++;
                continue;
            }
            if (char === "\n") line++;
            field += char;
            i++;
            continue;
        }

        if (char === "\"" && field === "") {
            inQuotes = true;
            quoteAt = line;
            quoted = true;
            i++;
            continue;
        }
        if (char === delimiter) {
            endField();
            i++;
            continue;
        }
        if (char === "\r") {
            // CRLF: the line ends on the \n. A lone CR outside quotes is dropped.
            i++;
            continue;
        }
        if (char === "\n") {
            endField();
            rows.push(row);
            lines.push(startedAt);
            startedAt = ++line;
            row = [];
            i++;
            continue;
        }
        field += char;
        i++;
    }

    // A file that does not end in a newline still has a last row.
    if (field !== "" || quoted || row.length > 0) {
        endField();
        rows.push(row);
        lines.push(startedAt);
    }

    return { rows, lines, openQuote: inQuotes ? quoteAt : 0 };
}

/**
 * Pick the delimiter that splits the header row into the most cells. A
 * single-column file matches nothing and stays on the comma.
 */
export function detectCsvDelimiter(text: string): string {
    const sample = text.slice(0, 64 * 1024);
    let best = CANDIDATE_DELIMITERS[0];
    let bestCount = 1;
    for (const candidate of CANDIDATE_DELIMITERS) {
        const count = parseCsvRows(sample, candidate)[0]?.length ?? 0;
        if (count > bestCount) {
            best = candidate;
            bestCount = count;
        }
    }
    return best;
}

export interface ParsedCsv {
    headers: string[];
    data: Record<string, string>[];
}

/**
 * Parse CSV text into one object per row, keyed by the header row.
 *
 * The picker accepts `.csv` and the dialog promises "Upload a CSV, Excel or JSON
 * file", but every non-JSON file used to be handed to ExcelJS'
 * `workbook.xlsx.load`, which is a zip reader — so every CSV failed with
 * "Can't find end of central directory : is this a zip file ?". The export
 * writes CSV by default, so the round trip could not close.
 *
 * A blank header keeps its column rather than collapsing it, so the cells to its
 * right stay under their own names.
 *
 * A line that cannot be read whole is refused, by its number and in the words
 * of `t`: a quote never closed takes the rest of the file as one value, and a
 * cell past the header has no column to go to.
 */
export function parseCsvToObjects(text: string, t: Translate = inEnglish): ParsedCsv {
    // A BOM is one character of the first header, and Excel writes one.
    const cleaned = text.charCodeAt(0) === 0xFEFF ? text.slice(1) : text;
    const delimiter = detectCsvDelimiter(cleaned);
    const read = readCsv(cleaned, delimiter);
    if (read.openQuote > 0) throw new Error(t("import_csv_unclosed_quote", { line: read.openQuote }));
    const rows: string[][] = [];
    read.rows.forEach((row, index) => {
        if (!row.some(cell => cell.trim() !== "")) return;
        const columns = rows[0]?.length ?? row.length;
        if (row.slice(columns).some(cell => cell.trim() !== "")) {
            throw new Error(t("import_csv_extra_cells", { line: read.lines[index], cells: row.length, columns }));
        }
        rows.push(row);
    });

    if (rows.length === 0) {
        return { headers: [],
            data: [] };
    }

    // The export writes every cell, headers included, through its formula
    // escape; reading one back undoes it.
    // Two columns with one header are two columns: `x,x` used to keep only the
    // second, as each row wrote its cells under the same name. A repeated
    // header gets `_2`, `_3`, … — and so does a real header a blank one's
    // `ColumnN` would otherwise meet.
    const taken = new Set<string>();
    const headers = rows[0].map((header, index) => {
        const base = unescapeCsvFormula(header).trim() || `Column${index + 1}`;
        let name = base;
        for (let n = 2; taken.has(name); n++) name = `${base}_${n}`;
        taken.add(name);
        return name;
    });

    const data = rows.slice(1).map((cells) => {
        const obj: Record<string, string> = {};
        headers.forEach((header, index) => {
            // The header row is uploaded data: `obj["__proto__"] = …` is the
            // prototype setter, not a column. Refused, as elsewhere in import.
            if (isPrototypePollutingKey(header)) return;
            const cell = cells[index];
            if (cell === undefined) return;
            obj[header] = unescapeCsvFormula(cell);
        });
        return obj;
    });

    // A refused column is not a column of the file's order either: kept there,
    // the mapping step listed a header no row holds.
    return { headers: headers.filter(header => !isPrototypePollutingKey(header)),
        data };
}
