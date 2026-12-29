import fs from "fs";
import path from "path";

/**
 * A project declares its databases, buckets, queues and topics in
 * `backend/resources.ts`. Until 0.31 that was `config/resources.ts`, which
 * nothing reads any more: a message that names it as the remedy has its reader
 * create a file with no effect. This reads the packages' sources, the scaffolds
 * and the current docs for the old path.
 */
const ROOT = path.resolve(__dirname, "../../..");

/** Where the old path is meant: the migration away from it. */
const ABOUT_THE_OLD_LAYOUT = [
    "packages/cli/src/codemod/",
    "packages/server/src/schema/load-schema.ts",
    "website/src/content/docs/docs/CHANGELOG.md",
    "website/src/content/docs/docs/upgrading/"
];

function* filesIn(dir: string): Generator<string> {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (entry.name === "node_modules" || entry.name === "dist") continue;
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) yield* filesIn(full);
        else if (/\.(?:tsx?|mdx?)$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) yield full;
    }
}

it("nothing sends a project to config/resources.ts, which no boot reads", () => {
    const packages = fs.readdirSync(path.join(ROOT, "packages")).map(name => `packages/${name}/src`);
    const found: string[] = [];
    for (const dir of [...packages, "packages/cli/templates", "website/src/content/docs/docs", "tooling/corabase-agent-skills"]) {
        if (!fs.existsSync(path.join(ROOT, dir))) continue;
        for (const file of filesIn(path.join(ROOT, dir))) {
            const relative = path.relative(ROOT, file);
            if (ABOUT_THE_OLD_LAYOUT.some(prefix => relative.startsWith(prefix))) continue;
            fs.readFileSync(file, "utf-8").split("\n").forEach((line, i) => {
                if (/config\/resources\b/.test(line)) found.push(`${relative}:${i + 1}`);
            });
        }
    }
    expect(found).toEqual([]);
});
