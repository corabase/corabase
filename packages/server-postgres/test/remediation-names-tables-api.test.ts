/**
 * The fix a message names has to exist in a `defineTable` project.
 *
 * `cora doctor` and the push's NOT NULL remedy told people to mark a property
 * with `isId` and to write `validation: { required: true }`: the collection
 * vocabulary this runtime stopped reading. In a tables project those are
 * `.primaryKey()` and `.notNull()`.
 */
import fs from "node:fs";
import path from "node:path";

const SRC = path.join(__dirname, "..", "src");
const RETIRED: { pattern: RegExp; instead: string }[] = [
    { pattern: /with \\?`isId/, instead: "`.primaryKey()`" },
    { pattern: /validation: \{ required: true \}/, instead: "`.notNull()`" }
];

function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) return sources(full);
        return /\.ts$/.test(entry.name) && !/\.(test|spec)\.ts$/.test(entry.name) ? [full] : [];
    });
}

it("no message of this package names a retired option as the fix", () => {
    const found: string[] = [];
    for (const file of sources(SRC)) {
        fs.readFileSync(file, "utf8").split("\n").forEach((line, index) => {
            // A comment may tell the history; a string is what someone is told to do.
            if (/^\s*(\/\/|\*|\/\*)/.test(line)) return;
            for (const { pattern, instead } of RETIRED) {
                if (pattern.test(line)) found.push(`${path.relative(SRC, file)}:${index + 1} names ${pattern.source}; write ${instead}`);
            }
        });
    }
    expect(found).toEqual([]);
});
