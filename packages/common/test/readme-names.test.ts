/**
 * The READMEs name the files and the command as they are now.
 *
 * The project files moved from `.rebase…` to `.corabase…` and the command from
 * `corabase` to `cora`; the old file names are still read, so nothing failed
 * when a README kept one, and three of them did.
 */
import { execFileSync } from "child_process";
import * as fs from "fs";
import * as path from "path";
import { PROJECT_FILES } from "../src";

const ROOT = path.resolve(__dirname, "../../..");
const tracked = execFileSync("git", ["ls-files", "--", ":(glob)README.md", ":(glob)packages/*/README.md", ":(glob)examples/**/*.md", ":(glob)examples/**/.env.example",
    ":(glob)packages/cli/templates/**/*.md"], { cwd: ROOT, encoding: "utf-8" }).split("\n").filter(Boolean);

it("no README names a project file or the command by its old name", () => {
    expect(tracked.length).toBeGreaterThan(20);
    const oldNames = [
        ...Object.values(PROJECT_FILES).map(({ legacyName }) => legacyName),
        "`corabase dev`", "`corabase db", "`corabase init"
    ];
    const found = tracked.flatMap(file => {
        const text = fs.readFileSync(path.join(ROOT, file), "utf-8");
        return oldNames.filter(name => text.includes(name)).map(name => `${file}: ${name}`);
    });
    expect(found).toEqual([]);
});
