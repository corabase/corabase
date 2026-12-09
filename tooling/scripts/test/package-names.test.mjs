/**
 * Tests for `headless-guard/check-package-names.mjs`, run in a throwaway git
 * repository.
 *
 * The check blanks other people's URLs before it looks for a renamed package
 * (`mcp-server` in Sanity's docs URL is theirs) and keeps the project's own.
 * "Own" still said `github.com/rebasepro/` after the repository moved to
 * `github.com/corabase/corabase`, so a README linking
 * `.../corabase/corabase/tree/main/packages/mcp-server/` had the link blanked
 * as foreign and the renamed directory was never reported.
 *
 * Run: node --test tooling/scripts/test/package-names.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync, execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)), "..", "headless-guard", "check-package-names.mjs"
);

/** Run the check in a repository that tracks one README holding `text`. */
function runOn(text) {
    const repo = mkdtempSync(path.join(tmpdir(), "package-names-"));
    try {
        execFileSync("git", ["init", "-q"], { cwd: repo });
        writeFileSync(path.join(repo, "README.md"), text);
        execFileSync("git", ["add", "README.md"], { cwd: repo });
        return spawnSync(process.execPath, [SCRIPT], { cwd: repo, encoding: "utf8" });
    } finally {
        rmSync(repo, { recursive: true, force: true });
    }
}

test("a link into this repository at its current home naming a renamed package fails", () => {
    const run = runOn("See https://github.com/corabase/corabase/tree/main/packages/mcp-server/ for the server.\n");
    assert.equal(run.status, 1, run.stdout + run.stderr);
    assert.match(run.stderr, /README\.md:1/);
    assert.match(run.stderr, /mcp-server\s+->\s+mcp/);
});

test("a link into the pre-rename repository naming one still fails", () => {
    const run = runOn("See https://github.com/rebasepro/rebase/tree/main/packages/server-core/.\n");
    assert.equal(run.status, 1, run.stdout + run.stderr);
});

test("someone else's URL that happens to contain the old name passes", () => {
    const run = runOn("Sanity documents theirs at https://www.sanity.io/docs/ai/mcp-server.\n");
    assert.equal(run.status, 0, run.stdout + run.stderr);
    assert.match(run.stdout, /No references to renamed packages/);
});
