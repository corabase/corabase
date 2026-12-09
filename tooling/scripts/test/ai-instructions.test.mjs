/**
 * Tests for the MCP block `docs-verify/check-ai-instructions.mjs` holds the
 * scaffold's `.mcp.json` to.
 *
 * The scaffold starts the project's own `@corabase/mcp` — a devDependency
 * pinned with the CLI — by its binary, `pnpm exec rebase-mcp` (or
 * `npx --no rebase-mcp` in an npm project). The check only knew the package
 * name, so it reported the correct block as "does not run @corabase/mcp". It
 * must still refuse a runner that can fetch `rebase-mcp` from npm, where the
 * name belongs to somebody else.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { checkAiInstructions, mcpLaunchKind } from "../docs-verify/check-ai-instructions.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const BINS = ["rebase-mcp"];

test("pnpm exec runs the project's own binary", () => {
    assert.equal(mcpLaunchKind({ command: "pnpm", args: ["exec", "rebase-mcp"] }, BINS), "bin");
    assert.equal(
        mcpLaunchKind({ command: "pnpm", args: ["--dir", "/abs/project", "exec", "rebase-mcp"] }, BINS),
        "bin"
    );
});

test("npx --no and npx --no-install run the project's own binary", () => {
    assert.equal(mcpLaunchKind({ command: "npx", args: ["--no", "rebase-mcp"] }, BINS), "bin");
    assert.equal(mcpLaunchKind({ command: "npx", args: ["--no-install", "rebase-mcp"] }, BINS), "bin");
});

test("a runner that can fetch the binary's name from npm is refused", () => {
    assert.equal(mcpLaunchKind({ command: "npx", args: ["rebase-mcp"] }, BINS), null);
    assert.equal(mcpLaunchKind({ command: "npx", args: ["-y", "rebase-mcp"] }, BINS), null);
    assert.equal(mcpLaunchKind({ command: "npm", args: ["i", "rebase-mcp"] }, BINS), null);
    assert.equal(mcpLaunchKind({ command: "pnpm", args: ["dlx", "rebase-mcp"] }, BINS), null);
});

test("the package name is still accepted, and anything else is not", () => {
    assert.equal(mcpLaunchKind({ command: "npx", args: ["-y", "@corabase/mcp"] }, BINS), "package");
    assert.equal(mcpLaunchKind({ command: "pnpm", args: ["exec", "some-other-bin"] }, BINS), null);
    assert.equal(mcpLaunchKind(undefined, BINS), null);
});

test("the scaffold's MCP block passes, and declares the package it starts", () => {
    const findings = checkAiInstructions(ROOT).findings
        .filter(f => f.file.endsWith("/.mcp.json") || f.file.endsWith("/package.json"));
    assert.deepEqual(findings, []);
});

/**
 * The accessor check, in the spelling the instruction files are written in.
 *
 * The server singleton was `rebase` and is `corabase` since the rename to
 * Corabase. The check matched only `rebase.<name>`, and the files it reads now
 * say `corabase.dataAsAdmin`, `corabase.sql`, `corabase.storage`: it was
 * testing nothing, and `corabase.data.posts` — the accessor this check was
 * written to keep out, which `CorabaseServerClient` omits on purpose — would
 * have shipped in every new project's CLAUDE.md.
 *
 * The fixture is a root whose `packages` and `node_modules` are the real ones
 * (so the client's members resolve) and whose docs page is written here.
 */
function fixtureRoot(page) {
    const root = mkdtempSync(path.join(tmpdir(), "ai-instructions-"));
    symlinkSync(path.join(ROOT, "packages"), path.join(root, "packages"));
    symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
    const rel = "website/src/content/docs/en/ai/instruction-files.md";
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
    writeFileSync(path.join(root, rel), page);
    return { root, rel };
}

function accessorFindings(page) {
    const { root, rel } = fixtureRoot(page);
    try {
        return checkAiInstructions(root).findings.filter(f => f.file === rel);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("an accessor the server client does not have fails, in today's spelling", () => {
    const findings = accessorFindings("Read rows with `corabase.data.posts.find()`.\n");
    assert.equal(findings.length, 1, JSON.stringify(findings));
    assert.match(findings[0].message, /`corabase\.data`/);
});

test("the pre-rename spelling is still read", () => {
    const findings = accessorFindings("Read rows with `rebase.data.posts.find()`.\n");
    assert.equal(findings.length, 1, JSON.stringify(findings));
    assert.match(findings[0].message, /`rebase\.data`/);
});

test("real accessors, the domain, and file names are not accessors to check", () => {
    const findings = accessorFindings(
        "Use `corabase.dataAsAdmin`, `corabase.sql` and `corabase.storage`.\n" +
        "Docs at `corabase.dev`; config in `corabase.json` and `corabase.resources.json`.\n"
    );
    assert.deepEqual(findings, []);
});
