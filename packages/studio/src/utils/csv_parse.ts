/**
 * RFC 4180 CSV, read back: quoted fields may hold commas, line breaks and
 * doubled quotes; a record ends at CRLF or LF. An empty unquoted field is
 * `null` (the export writes NULL as nothing), an empty quoted one `""`.
 */
export function parseCsv(text: string): (string | null)[][] {
    return readCsv(text).records;
}

/** The records, the line of the file each starts on, and the line of a quote that is never closed (0: none). */
function readCsv(text: string): { records: (string | null)[][]; lines: number[]; openQuote: number } {
    const lines: number[] = [];
    let line = 1;
    let startedAt = 1;
    let quoteAt = 0;
    const records: (string | null)[][] = [];
    let record: (string | null)[] = [];
    let field = "";
    let quoted = false;
    let wasQuoted = false;
    let i = 0;
    const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;

    const endField = () => {
        record.push(field === "" && !wasQuoted ? null : field);
        field = "";
        wasQuoted = false;
    };
    const endRecord = () => {
        endField();
        // A trailing line break leaves one empty record behind: not a row.
        if (!(record.length === 1 && record[0] === null)) {
            records.push(record);
            lines.push(startedAt);
        }
        record = [];
        startedAt = ++line;
    };

    while (i < source.length) {
        const ch = source[i];
        if (quoted) {
            if (ch === "\"") {
                if (source[i + 1] === "\"") {
                    field += "\"";
                    i += 2;
                    continue;
                }
                quoted = false;
                i++;
                continue;
            }
            if (ch === "\n") line++;
            field += ch;
            i++;
            continue;
        }
        if (ch === "\"" && field === "") {
            quoted = true;
            quoteAt = line;
            wasQuoted = true;
            i++;
        } else if (ch === ",") {
            endField();
            i++;
        } else if (ch === "\r" && source[i + 1] === "\n") {
            endRecord();
            i += 2;
        } else if (ch === "\n") {
            endRecord();
            i++;
        } else {
            field += ch;
            i++;
        }
    }
    if (field !== "" || wasQuoted || record.length > 0) endRecord();
    return { records, lines, openQuote: quoted ? quoteAt : 0 };
}

/** Why a file cannot be read whole: a line of the catalogue, and what it names. */
export type CsvProblem =
    | { key: "import_csv_unclosed_quote"; vars: { line: number } }
    | { key: "import_csv_extra_cells"; vars: { line: number; cells: number; columns: number } };

/**
 * The first record as column names, the rest as rows keyed by them. With a
 * `problem`, a line could not be read whole and the rows are not to be used: a
 * quote never closed takes the rest of the file as one value, and a cell past
 * the header has no column to go to.
 */
export function parseCsvWithHeader(text: string): { columns: string[]; rows: Record<string, string | null>[]; problem?: CsvProblem } {
    const { records: [header, ...body], lines, openQuote } = readCsv(text);
    if (openQuote > 0) return { columns: [], rows: [], problem: { key: "import_csv_unclosed_quote", vars: { line: openQuote } } };
    const long = body.findIndex(record => record.slice(header.length).some(cell => cell !== null));
    if (long >= 0) {
        return { columns: [], rows: [], problem: { key: "import_csv_extra_cells", vars: { line: lines[long + 1], cells: body[long].length, columns: header.length } } };
    }
    const columns = (header ?? []).map(name => (name ?? "").trim());
    const rows = body.map(record => {
        const row: Record<string, string | null> = {};
        columns.forEach((column, index) => {
            if (column) row[column] = record[index] ?? null;
        });
        return row;
    });
    return { columns, rows };
}
