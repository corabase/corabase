/**
 * What the CMS says where no translator was handed over is the English
 * catalogue's text, and only the lines it needs are kept for it.
 *
 * `inEnglish` looked its keys up in the catalogue itself. `@corabase/app` ships
 * as one file, which an admin loads at start, so the one lookup from the form's
 * lazy chunk kept all 159 kB of it in what `CorabaseShell` downloads up front.
 */
import fs from "node:fs";
import path from "node:path";

import { en } from "@corabase/app";

import { IN_ENGLISH, inEnglish } from "../../src/util/in_english";

const PACKAGES = path.resolve(__dirname, "../../..");
const SRC = path.join(PACKAGES, "cms/src");
const catalogue = new Map(Object.entries(en));

const sources = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) return sources(file);
    return /\.tsx?$/.test(entry.name) && !/\.test\./.test(entry.name) ? [file] : [];
});

test("it has every line that the modules falling back to it can say, as the catalogue has it", () => {
    const users = sources(SRC).filter(file => /from "[./]*util\/in_english"/.test(fs.readFileSync(file, "utf8")));
    expect(users.length).toBeGreaterThan(0);
    const said = new Set(users.flatMap(file =>
        [...fs.readFileSync(file, "utf8").matchAll(/\b(?:t\(|message\(t, )"(\w+)"/g)].map(match => match[1])));
    expect(said.size).toBeGreaterThan(20);
    expect(Object.keys(IN_ENGLISH).sort()).toEqual([...said].sort());
    for (const key of said) expect([key, inEnglish(key)]).toEqual([key, catalogue.get(key)]);
});

test("it fills in what the line has a place for", () => {
    expect(inEnglish("validation_min", { field: "Price",
min: 3 })).toBe("Price must be higher or equal to 3");
});

test("no other package reads the English catalogue as a value", () => {
    const readers = fs.readdirSync(PACKAGES)
        .filter(name => name !== "app" && fs.existsSync(path.join(PACKAGES, name, "src")))
        .flatMap(name => sources(path.join(PACKAGES, name, "src")))
        .filter(file => [...fs.readFileSync(file, "utf8").matchAll(/^import \{([^}]*)\} from "@corabase\/app"/gm)]
            .some(([, names]) => names.split(",").some(one => /^en(\s+as\s|$)/.test(one.trim()))));
    expect(readers.map(file => path.relative(PACKAGES, file))).toEqual([]);
});
