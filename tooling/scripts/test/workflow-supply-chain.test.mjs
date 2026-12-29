/**
 * What a workflow runs is fixed to what was read when it was added.
 *
 * `uses: owner/action@v4` is a tag its owner can move, and so is a tag somebody
 * takes over: the release jobs hold the token that pushes to this repository and
 * the identity that publishes to npm, and would run whatever it names that day.
 * A commit cannot be moved. The version stays beside it, as a comment, which is
 * what Dependabot reads and updates.
 *
 * And the release smoke, which installs a scaffold's whole dependency tree from
 * npm, runs in a job that holds neither.
 *
 * Run: node --test tooling/scripts/test/workflow-supply-chain.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const WORKFLOWS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..", ".github", "workflows");
const files = readdirSync(WORKFLOWS).filter(name => /\.ya?ml$/.test(name));

/** The `uses:` of other repositories that are not a full commit followed by its version. */
export function unpinned(text) {
    return [...text.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)(.*)$/gm)]
        .filter(([, target]) => !target.startsWith("./"))
        .filter(([, target, rest]) => !/@[0-9a-f]{40}$/.test(target) || !/^\s+#\s*v?\d/.test(rest))
        .map(([, target]) => target);
}

/** One job's text, from its key to the next job's. */
function job(text, name) {
    const start = text.indexOf(`\n  ${name}:\n`);
    assert.notEqual(start, -1, `no job "${name}"`);
    const rest = text.slice(start + 1);
    const end = rest.slice(1).search(/^ {2}[\w-]+:\s*$/m);
    return end === -1 ? rest : rest.slice(0, end + 1);
}

test("it sees a tag, a branch, a short hash and a commit with no version", () => {
    const commit = "a".repeat(40);
    assert.deepEqual(unpinned([
        "      - uses: a/tag@v4", "        uses: a/branch@main", "      - uses: a/short@abc1234 # v1", `      - uses: a/bare@${commit}`,
        `      - uses: a/fine@${commit} # v4.1.0`, "    uses: ./.github/workflows/verify.yml"
    ].join("\n")), ["a/tag@v4", "a/branch@main", "a/short@abc1234", `a/bare@${commit}`]);
});

for (const name of files) {
    test(`${name} runs every action at a commit`, () => {
        assert.deepEqual(unpinned(readFileSync(path.join(WORKFLOWS, name), "utf8")), []);
    });
}

test("the packages just published are installed in a job with no credentials", () => {
    const text = readFileSync(path.join(WORKFLOWS, "publish.yml"), "utf8");
    const smoke = job(text, "smoke-stable");
    assert.match(smoke, /npx --yes "@corabase\/cli@/);
    assert.match(smoke, /permissions:\n {6}contents: read\n {4}\S/);
    assert.match(smoke, /persist-credentials: false/);
    assert.doesNotMatch(smoke, /secrets\.|id-token|: write/);
    assert.doesNotMatch(job(text, "publish-stable"), /npx --yes "@corabase\/cli@|\bnpm install\b(?! -g)/);
});
