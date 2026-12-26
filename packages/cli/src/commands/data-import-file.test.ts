import { describe, expect, it } from "vitest";

import { parseCsv, readImportRows } from "./data";

/**
 * `cora data import` reads the whole file before it writes, so a line it cannot
 * read has to stop it there. A quote never closed took the rest of the file as
 * one value, and a line with a cell too many lost it: both were imported, and
 * reported as a success.
 */
describe("a CSV with a broken line", () => {
    it("is refused at the line whose quote is never closed", () => {
        const text = "id,title\n1,one\n2,\"two\n3,three\n4,four\n";
        expect(() => readImportRows(text, "csv")).toThrow(/Line 3 opens a quote that is never closed/);
    });

    it("is refused at a line with more cells than the header, counting the lines inside quotes", () => {
        expect(() => parseCsv("id,title\n1,\"a\nb\"\n2,Hello, world\n")).toThrow(/Line 4 has 3 cells and the header 2/);
    });

    it("leaves the columns a short line does not reach out of the row, rather than writing them empty", () => {
        expect(parseCsv("id,title,body\n1,one\n2,two,\n")).toEqual([{ id: "1", title: "one" }, { id: "2", title: "two", body: "" }]);
    });

    it("reads a quote inside an unquoted cell as part of it", () => {
        expect(parseCsv("id,size\n1,5\" pipe\n2,\"6\"\" pipe\"\n3,\"\"\n"))
            .toEqual([{ id: "1", size: "5\" pipe" }, { id: "2", size: "6\" pipe" }, { id: "3", size: "" }]);
    });
});

describe("a file saved with a byte-order mark, as Excel does", () => {
    it.each([
        ["csv", "\uFEFFid,title\n1,one\n", [{ id: "1", title: "one" }]],
        ["ndjson", "\uFEFF{\"id\":1}\n", [{ id: 1 }]],
        ["json", "\uFEFF[{\"id\":1}]", [{ id: 1 }]]
    ])("reads as %s without it", (format, text, rows) => {
        expect(readImportRows(text, format)).toEqual(rows);
    });
});

describe("an NDJSON file with a broken line", () => {
    it("names the line of the file, blank ones counted", () => {
        expect(() => readImportRows("{\"id\":1}\n\n{\"id\":2}\n{\"id\":\n{\"id\":4}\n", "ndjson")).toThrow(/^Line 4 is not a JSON object/);
    });
});
