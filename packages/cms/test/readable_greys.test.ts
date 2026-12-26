/**
 * Text is not written in the grey of icons. `text-surface-400`, with
 * `dark:text-surface-500` or `-600` beside it, is what the panel draws icons
 * in: as text it has a contrast of 2.1 to 3.1 to one, under the 4.5 a small
 * letter needs, and the list view wrote its dates and column names in it. The
 * tone for quiet text is `text-text-secondary dark:text-text-secondary-dark`.
 */
import { describe, expect, it } from "@jest/globals";
import fs from "fs";
import path from "path";

const PACKAGES = path.resolve(__dirname, "../..");
const ICON_GREY = /<(?:Typography|span|p|pre|code|label)\b(?![^<>]*\baria-hidden\b)[^<>]*(?<![\w:-])text-surface-400(?![\w/])/g;

const sources = ["cms", "studio"].flatMap(name =>
    fs.readdirSync(path.join(PACKAGES, name, "src"), { recursive: true, encoding: "utf8" })
        .filter(file => file.endsWith(".tsx"))
        .map(file => path.join(name, "src", file)));

describe("quiet text", () => {
    it("is in the text's own secondary tone, not the icons' grey", () => {
        expect(sources.length).toBeGreaterThan(200);
        const found = sources.flatMap(file => {
            const source = fs.readFileSync(path.join(PACKAGES, file), "utf8");
            return [...source.matchAll(ICON_GREY)].map(m => `${file}:${source.slice(0, m.index).split("\n").length}`);
        });
        expect(found).toEqual([]);
    });
});
