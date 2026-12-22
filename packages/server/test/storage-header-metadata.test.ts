import { describe, expect, it } from "@jest/globals";
import { fromHeaderName, fromHeaderValue, toHeaderName, toHeaderValue } from "../src/storage/header-metadata";

describe("custom metadata in headers", () => {
    it("reads what was stored before values were encoded as it was, `%` included", () => {
        for (const stored of ["", "plain", "100% sure", "50%", "a%20b.pdf", "%", "%zz", "%C3", "caf%c3%a9", "caf%C3%A9", "%E6%97%A5%E6%9C%AC.pdf", "UTF-8''", "UTF-8''plain", "utf-8''caf%C3%A9", "https://x.test/?q=a%2Fb"]) {
            expect(fromHeaderValue(stored)).toBe(stored);
            // And stores it so still.
            expect(toHeaderValue(stored)).toBe(stored);
        }
    });

    it("reads back exactly what was written, however much it looks encoded", () => {
        let value = "café (日本) 🎉\n\t%";
        for (let depth = 0; depth < 4; depth++) {
            const header = toHeaderValue(value);
            expect(header).toMatch(/^[\x20-\x7e]*$/);
            expect(fromHeaderValue(header)).toBe(value);
            // The encoded text, as somebody's own value.
            value = header;
        }
    });

    it("keeps a value or a name a project encoded itself as the project wrote it", () => {
        // What a project does that found out what S3 does with `café`.
        const own = encodeURIComponent("café.pdf");
        expect(fromHeaderValue(own)).toBe(own);
        expect(toHeaderValue(own)).toBe(own);
        expect(fromHeaderName("t%c3%adtulo")).toBe("t%c3%adtulo");
        expect(fromHeaderValue(toHeaderValue("café.pdf"))).toBe("café.pdf");
    });

    it("carries a name through the lower case headers come back in", () => {
        for (const name of ["título (es)", "alt_text", "100%", "my caption", "日本", "t%c3%adtulo", "utf-8''t%c3%adtulo"]) {
            expect(toHeaderName(name)).toMatch(/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/);
            expect(fromHeaderName(toHeaderName(name).toLowerCase())).toBe(name);
        }
    });
});
