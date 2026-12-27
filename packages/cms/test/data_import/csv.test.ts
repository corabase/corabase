import { describe, expect, test } from "@jest/globals";
import { detectCsvDelimiter, parseCsvRows, parseCsvToObjects } from "../../src/data_import/utils/csv";
import { convertFileToJson } from "../../src/data_import/utils/file_to_json";
import { buildHeadersMappingFromData } from "../../src/data_import/utils/import_columns";
import { entryToCSVRow } from "../../src/data_export/export/export";

describe("parseCsvRows", () => {

    test("reads quoted cells containing the delimiter, quotes and newlines", () => {
        const csv = "id,note\r\n1,\"a, b\"\r\n2,\"say \"\"hi\"\"\"\r\n3,\"line\nbreak\"\r\n";

        expect(parseCsvRows(csv)).toEqual([
            ["id", "note"],
            ["1", "a, b"],
            ["2", "say \"hi\""],
            ["3", "line\nbreak"]
        ]);
    });

    test("keeps the last row of a file that does not end in a newline", () => {
        expect(parseCsvRows("a,b\n1,2")).toEqual([["a", "b"], ["1", "2"]]);
    });

    test("keeps an empty trailing cell", () => {
        expect(parseCsvRows("a,b\n1,\n")).toEqual([["a", "b"], ["1", ""]]);
    });
});

describe("detectCsvDelimiter", () => {

    test.each([
        [",", "id,name\n1,Alice\n"],
        [";", "id;name\n1;Alice\n"],
        ["\t", "id\tname\n1\tAlice\n"]
    ])("detects %j", (delimiter, csv) => {
        expect(detectCsvDelimiter(csv)).toEqual(delimiter);
    });

    test("a single-column file stays on the comma", () => {
        expect(detectCsvDelimiter("id\n1\n")).toEqual(",");
    });
});

describe("parseCsvToObjects", () => {

    test("keys each row by the header row", () => {
        expect(parseCsvToObjects("id,name\n1,Alice\n2,Bob\n").data).toEqual([
            { id: "1",
                name: "Alice" },
            { id: "2",
                name: "Bob" }
        ]);
    });

    test("strips a BOM from the first header", () => {
        const { headers } = parseCsvToObjects("﻿id,name\n1,Alice\n");
        expect(headers).toEqual(["id", "name"]);
    });

    test("a blank header keeps its column, so later columns keep their names", () => {
        // Compacting the header row shifted every column right of the gap: the
        // blank column's data was written under the next column's name and the
        // last column was dropped.
        const { headers, data } = parseCsvToObjects("id,,name\n1,spacer,Alice\n");

        expect(headers).toEqual(["id", "Column2", "name"]);
        expect(data).toEqual([{ id: "1",
            Column2: "spacer",
            name: "Alice" }]);
    });
});

/**
 * The export prefixes a cell a spreadsheet would evaluate — one starting with
 * `=`, `+`, `-`, `@`, a tab or a carriage return — with an apostrophe. A
 * spreadsheet consumes it; the import has to as well, or `@john` comes back as
 * `'@john`.
 */
describe("the export's formula escape reads back", () => {

    const values = ["@john", "+1 555 0100", "-- draft", "=SUM(A1)", "-1+1", "\tindented", "\rreturn"];

    test("an escaped cell reads back as the value that was exported", () => {
        const csv = entryToCSVRow(values.map((_, i) => `c${i}`)) + entryToCSVRow(values);
        const { data } = parseCsvToObjects(csv);

        expect(data).toEqual([Object.fromEntries(values.map((v, i) => [`c${i}`, v]))]);
    });

    test("through the whole file reader too", async () => {
        const csv = entryToCSVRow(["handle", "phone", "note"]) + entryToCSVRow(["@john", "+1 555 0100", "-- draft"]);
        const { data } = await convertFileToJson(new File([csv], "people.csv", { type: "text/csv" }));

        expect(data).toEqual([{ handle: "@john", phone: "+1 555 0100", note: "-- draft" }]);
    });

    test("an apostrophe that is not an escape is kept", () => {
        const { data } = parseCsvToObjects("a,b,c\n'quoted',it's,''=x\n");

        expect(data).toEqual([{ a: "'quoted'", b: "it's", c: "''=x" }]);
    });
});

/**
 * A quote never closed took the rest of the file as one value, and a line with
 * a cell too many lost it: both were offered for import as if they were whole.
 */
describe("a line that cannot be read whole", () => {

    test("is refused where its quote opens, the lines inside quotes counted", () => {
        expect(() => parseCsvToObjects("id,note\r\n1,\"a\nb\"\r\n2,\"two\r\n3,three\r\n"))
            .toThrow("Line 4 opens a quote that is never closed");
    });

    test("is refused where it has more cells than the header", () => {
        expect(() => parseCsvToObjects("id,note\n1,\"a\nb\"\n\n2,Hello, world\n"))
            .toThrow("Line 5 has 3 cells and the header 2");
    });

    test("is still read when the cells past the header are empty, as a spreadsheet writes them", () => {
        expect(parseCsvToObjects("id,note\n1,one,,\n").data).toEqual([{ id: "1", note: "one" }]);
    });

    test("is refused in the panel's language", async () => {
        const german = (key: string, vars?: Record<string, string | number>) => `de:${key}:${JSON.stringify(vars)}`;
        const file = new File(["id,note\n1,\"one\n"], "notes.csv", { type: "text/csv" });
        await expect(convertFileToJson(file, german)).rejects.toThrow("de:import_csv_unclosed_quote:{\"line\":2}");
    });
});

describe("convertFileToJson", () => {

    test("reads a real CSV file", async () => {
        // `workbook.xlsx.load` is a zip reader: every `.csv` used to fail with
        // "Can't find end of central directory : is this a zip file ?" — and CSV
        // is the format this admin exports by default, so the round trip could
        // not close.
        const file = new File(["id,name\r\n1,Alice\r\n2,Bob\r\n"], "orders.csv", { type: "text/csv" });

        const { data, propertiesOrder } = await convertFileToJson(file);

        expect(propertiesOrder).toEqual(["id", "name"]);
        expect(data).toEqual([
            { id: 1,
                name: "Alice" },
            { id: 2,
                name: "Bob" }
        ]);
    });

    test("reads a CSV whose MIME type the browser did not set", async () => {
        const file = new File(["id,name\n1,Alice\n"], "orders.csv", { type: "" });

        const { data } = await convertFileToJson(file);

        expect(data).toEqual([{ id: 1,
            name: "Alice" }]);
    });

    test("reassembles dotted headers into nested values", async () => {
        const file = new File(["id,address.street\n1,Main St\n"], "orders.csv", { type: "text/csv" });

        const { data } = await convertFileToJson(file);

        expect(data).toEqual([{ id: 1,
            address: { street: "Main St" } }]);
    });

    test("rejects an empty CSV instead of importing nothing in silence", async () => {
        const file = new File([""], "orders.csv", { type: "text/csv" });

        await expect(convertFileToJson(file)).rejects.toThrow(/empty/i);
    });
});

describe("the encoding of a CSV file", () => {

    async function read(bytes: number[]): Promise<object[]> {
        const file = new File([new Uint8Array(bytes)], "people.csv", { type: "text/csv" });
        return (await convertFileToJson(file)).data;
    }

    const bytesOf = (text: string) => [...new TextEncoder().encode(text)];

    test("a file Excel saved in Windows-1252 keeps its accents and its euro sign", async () => {
        // "name;due\nJürgen Weiß;5 €", one byte a letter.
        const ansi = [...bytesOf("name;due\nJ"), 0xFC, ...bytesOf("rgen Wei"), 0xDF, ...bytesOf(";5 "), 0x80];
        expect(await read(ansi)).toEqual([{ name: "Jürgen Weiß",
            due: "5 €" }]);
    });

    test("a UTF-8 file is read as UTF-8, with and without a BOM", async () => {
        const text = bytesOf("name;city\nJürgen;東京");
        const rows = [{ name: "Jürgen",
            city: "東京" }];
        expect(await read(text)).toEqual(rows);
        expect(await read([0xEF, 0xBB, 0xBF, ...text])).toEqual(rows);
    });

    test("one letter cut in the middle does not garble the rest of a UTF-8 file", async () => {
        // "Zoë" cut after the first byte of its last letter.
        const text = [...bytesOf("name;city\nJürgen;München\nZo"), 0xC3, ...bytesOf(";Köln")];
        const rows = [{ name: "Jürgen",
            city: "München" }, { name: "Zo\uFFFD",
            city: "Köln" }];
        expect(await read(text)).toEqual(rows);
        expect(await read([0xEF, 0xBB, 0xBF, ...text])).toEqual(rows);
        // With the BOM it is UTF-8 however little of it can be read.
        expect(await read([0xEF, 0xBB, 0xBF, ...bytesOf("name\nZo"), 0xC3])).toEqual([{ name: "Zo\uFFFD" }]);
    });

    test("a valid UTF-8 file that already holds replacement characters is read as it is", async () => {
        expect(await read(bytesOf("name;city\nJ\uFFFDrgen;M\uFFFDnchen\nZoë;Bonn"))).toEqual([
            { name: "J\uFFFDrgen", city: "M\uFFFDnchen" },
            { name: "Zoë", city: "Bonn" }
        ]);
    });

    test("Excel's Unicode text is read as UTF-16", async () => {
        const utf16 = [...new Uint8Array(Uint16Array.from([..."name\tcity\nJürgen\t東京"].map(c => c.charCodeAt(0))).buffer)];
        expect(await read([0xFF, 0xFE, ...utf16])).toEqual([{ name: "Jürgen",
            city: "東京" }]);
    });
});

describe("a header with a dot in its words", () => {

    test.each(["Tel.", "Order No.", "No. of items", "Art. Nr."])("%s is one column, not a map", async (header) => {
        const file = new File([`name;${header}\nAda;7`], "people.csv", { type: "text/csv" });
        const { data } = await convertFileToJson(file);
        expect(data).toEqual([{ name: "Ada",
            [header]: 7 }]);
        expect(Object.keys(buildHeadersMappingFromData(data))).toEqual(["name", header]);
    });

    test("finds the field it reads as", async () => {
        const file = new File(["Order No.;address.street\n7;Main"], "orders.csv", { type: "text/csv" });
        const { data } = await convertFileToJson(file);
        expect(data).toEqual([{ "Order No.": 7,
            address: { street: "Main" } }]);
        expect(buildHeadersMappingFromData(data, { order_no: { type: "string",
            name: "Order" } })["Order No."]).toBe("order_no");
    });
});
