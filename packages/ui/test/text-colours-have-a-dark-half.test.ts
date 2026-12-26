import fs from "node:fs";
import path from "node:path";
import { expect, it } from "@jest/globals";

/**
 * A text colour is a pair: `text-text-secondary` is the light theme's and
 * `dark:text-text-secondary-dark` the dark one's. Written alone, the first
 * stays on in dark mode: grey on near-black at 3.2:1, and the primary one is
 * near-black on near-black.
 */
const packages = path.resolve(__dirname, "../..");

function sources(dir: string): string[] {
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) return entry.name === "debug" ? [] : sources(file);
        return /\.tsx?$/.test(entry.name) ? [file] : [];
    });
}

it("every text colour of the light theme comes with the dark theme's", () => {
    const alone = ["ui", "app", "cms", "studio"].flatMap((name) => sources(path.join(packages, name, "src")).flatMap((file) =>
        fs.readFileSync(file, "utf8").split("\n").flatMap((line, index) => {
            if (/^\s*(\/\/|\/?\*|\{\/\*)/.test(line)) return [];
            return (line.match(/"[^"]*"|`[^`]*`/g) ?? [])
                .filter((text) => /(^|[\s"`])text-text-(primary|secondary|disabled)(?=[\s"`])/.test(text) && !/(^|[\s"`])dark:text-/.test(text))
                .map(() => `${path.relative(packages, file)}:${index + 1}`);
        })));
    expect(alone).toEqual([]);
});
