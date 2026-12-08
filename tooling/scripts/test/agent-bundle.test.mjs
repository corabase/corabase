/**
 * Tests for `docs-verify/check-agent-bundle.mjs`, against a fixture bundle.
 *
 * The MCP tools were `rebase_*` and are `corabase_*` since the rename to
 * Corabase (some CLI-facing names are `cora_*`). The tool-name check matched
 * only `` `rebase_*` ``, so of the 39 names the bundle writes it read two, and
 * a skill could tell an agent to call `` `corabase_nope` `` with the gate
 * green. Its repository-URL check globbed past `.claude-plugin/plugin.json`,
 * the one manifest with a `repository`, and judged "first party" by distance
 * from today's owner only, so a stale `github.com/rebasepro/…` link read as
 * someone else's and was skipped.
 *
 * Run: node --test tooling/scripts/test/agent-bundle.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkAgentBundle } from "../docs-verify/check-agent-bundle.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** A root holding the real MCP tool list and a bundle made of `files`. */
function fixture(files) {
    const root = mkdtempSync(path.join(tmpdir(), "agent-bundle-"));
    const put = (rel, text) => {
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), text);
    };
    mkdirSync(path.join(root, "packages/mcp/src"), { recursive: true });
    copyFileSync(path.join(ROOT, "packages/mcp/src/index.ts"), path.join(root, "packages/mcp/src/index.ts"));
    put("packages/mcp/package.json", JSON.stringify({ name: "@corabase/mcp" }));
    put("tooling/corabase-agent-skills/package.json", JSON.stringify({
        name: "@corabase/agent-skills",
        repository: { type: "git", url: "https://github.com/corabase/corabase.git" }
    }));
    for (const [rel, text] of Object.entries(files)) put(`tooling/corabase-agent-skills/${rel}`, text);
    return root;
}

function findingsFor(files) {
    const root = fixture(files);
    try {
        return checkAgentBundle(root).findings;
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("a skill naming a tool that does not exist, in today's spelling, fails", () => {
    const findings = findingsFor({ "skills/deploy/SKILL.md": "Call `corabase_nope` to deploy.\n" });
    assert.ok(
        findings.some(f => f.file.endsWith("SKILL.md:1") && f.message.includes("`corabase_nope`")),
        JSON.stringify(findings)
    );
});

test("an invented `cora_*` name fails too", () => {
    const findings = findingsFor({ "skills/deploy/SKILL.md": "Call `cora_nope`.\n" });
    assert.ok(findings.some(f => f.message.includes("`cora_nope`")), JSON.stringify(findings));
});

test("a real tool, in either spelling the server answers to, passes", () => {
    const findings = findingsFor({
        "skills/deploy/SKILL.md": "Call `corabase_project_switch`, then `corabase_project_use_cloud`.\n"
    });
    assert.deepEqual(findings, []);
});

test("the plugin manifest naming the pre-rename repository fails", () => {
    const findings = findingsFor({
        ".claude-plugin/plugin.json": JSON.stringify({
            name: "corabase",
            repository: "https://github.com/rebasepro/rebase"
        }, null, 2)
    });
    assert.ok(
        findings.some(f => f.file.includes(".claude-plugin/plugin.json") && f.message.includes("rebasepro/rebase")),
        JSON.stringify(findings)
    );
});

test("a typo of the pre-rename owner in a skill fails", () => {
    const findings = findingsFor({ "skills/x/SKILL.md": "See https://github.com/rebaseco/rebase for more.\n" });
    assert.ok(findings.some(f => f.message.includes("rebaseco/rebase")), JSON.stringify(findings));
});

test("the declared repository and an unrelated project pass", () => {
    const findings = findingsFor({
        ".claude-plugin/plugin.json": JSON.stringify({ repository: "https://github.com/corabase/corabase" }),
        "skills/x/SKILL.md": "Install nvm from https://github.com/nvm-sh/nvm first.\n"
    });
    assert.deepEqual(findings, []);
});

test("the real bundle passes", () => {
    assert.deepEqual(checkAgentBundle(ROOT).findings, []);
});
