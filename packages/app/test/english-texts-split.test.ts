/**
 * The first load carries the English texts it can show, and Studio's tools
 * bring theirs.
 *
 * More than half of the English catalogue (1,500 lines of 2,700) is the words
 * of Studio's tools, each of which loads when it is opened. All of it came with
 * the sign-in page, and every text written for a tool made that page heavier.
 *
 * Two files, so two ways to get it wrong: a text the first load can show in
 * Studio's file would be on screen as its key, and a tool's text in the first
 * file is weight nobody sees. Both are read from source here.
 */
import fs from "node:fs";
import path from "node:path";
import { en } from "../src/locales/en";
import { enStart } from "../src/locales/en_start";
import { enStudio } from "../src/locales/en_studio";

const PACKAGES = path.resolve(__dirname, "../..");
const STUDIO = path.join(PACKAGES, "studio/src");

function sourceFiles(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return /^(node_modules|dist|test|__tests__|locales)$/.test(entry.name) ? [] : sourceFiles(full);
        return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [full] : [];
    });
}

/** Studio's modules the package entry reaches without an `import()`. */
function studioAtStart(): string[] {
    const seen = new Set<string>();
    const queue = [path.join(STUDIO, "index.ts")];
    for (const file of queue) {
        if (seen.has(file)) continue;
        seen.add(file);
        const source = fs.readFileSync(file, "utf8");
        for (const [, clause, spec] of source.matchAll(/^(?:import|export)\s+([^;"]*?\sfrom\s+)?"(\.[^"]+)"/gm)) {
            if (clause?.startsWith("type ")) continue;
            const base = path.resolve(path.dirname(file), spec);
            const hit = [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts"), path.join(base, "index.tsx")].find(candidate => fs.existsSync(candidate));
            if (!hit) throw new Error(`${file} imports ${spec}, which is no file`);
            queue.push(hit);
        }
    }
    return [...seen];
}

/** The `studio_…` keys `files` name: whole, or as the start of a template (`` `studio_tool_${slug}` ``). */
function keysNamedIn(files: string[]): (key: string) => boolean {
    const whole = new Set<string>();
    const prefixes = new Set<string>();
    for (const file of files) {
        const source = fs.readFileSync(file, "utf8");
        for (const [, key] of source.matchAll(/["'`](studio_[a-z0-9_]+)["'`]/g)) whole.add(key);
        for (const [, prefix] of source.matchAll(/["'`](studio_[a-z0-9_]*)(?:\$\{|["'`]\s*\+)/g)) prefixes.add(prefix);
    }
    // `t("studio_x", { count })` reads `studio_x_one` and `studio_x_other`.
    return key => whole.has(key) || whole.has(key.replace(/_(zero|one|two|few|many|other)$/, "")) ||
        [...prefixes].some(prefix => key.startsWith(prefix));
}

const atStart = studioAtStart();
const outsideStudiosTools = keysNamedIn([
    ...fs.readdirSync(PACKAGES)
        .filter(name => name !== "studio" && fs.existsSync(path.join(PACKAGES, name, "src")) && fs.existsSync(path.join(PACKAGES, name, "package.json")))
        .filter(name => /"react"/.test(fs.readFileSync(path.join(PACKAGES, name, "package.json"), "utf8")))
        .flatMap(name => sourceFiles(path.join(PACKAGES, name, "src"))),
    ...atStart
]);

describe("the English texts, in two files", () => {
    it("reads the modules it is about", () => {
        expect(atStart.map(file => path.basename(file))).toEqual(expect.arrayContaining(["CorabaseStudio.tsx", "StudioHomePage.tsx"]));
        expect(atStart.length).toBeLessThan(20);
        expect(Object.keys(enStudio).length).toBeGreaterThan(1000);
    });

    it("keeps every text the first load can show in the first load", () => {
        expect({ moveToEnStart: Object.keys(enStudio).filter(outsideStudiosTools) }).toEqual({ moveToEnStart: [] });
    });

    it("keeps what only Studio's tools show out of it", () => {
        const toolsOnly = Object.keys(enStart).filter(key => key.startsWith("studio_") && !outsideStudiosTools(key));
        expect({ moveToEnStudio: toolsOnly }).toEqual({ moveToEnStudio: [] });
        expect(Object.keys(enStudio).filter(key => !key.startsWith("studio_"))).toEqual([]);
    });

    it("is not joined again by an import: only `en` holds both, and only the package's `en` export reads it", () => {
        const importing = (file: string) => sourceFiles(path.join(PACKAGES, "app/src"))
            .concat(path.join(PACKAGES, "app/src/locales/en.ts"))
            .filter(source => new RegExp(`from "[^"]*/${file}"`).test(fs.readFileSync(source, "utf8")))
            .map(source => path.relative(PACKAGES, source));
        expect(importing("en_studio")).toEqual(["app/src/locales/en.ts"]);
        expect(importing("en")).toEqual(["app/src/index.ts"]);
    });

    it("has each text once, and all of them in `en`", () => {
        expect(Object.keys(enStart).filter(key => key in enStudio)).toEqual([]);
        expect(en).toEqual({ ...enStart, ...enStudio });
    });
});
