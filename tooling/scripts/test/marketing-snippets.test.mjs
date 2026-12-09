/**
 * Tests for the denylist in `docs-verify/check-marketing-snippets.mjs`.
 *
 * `rebase.init({ projectId })` shipped on a landing page once: a
 * Firebase-shaped call the product never had. Since the rename to Corabase the
 * same mistake is written `corabase.init(...)`, and the denylist named only the
 * old spelling, so it passed.
 *
 * The fixture is a root whose `packages` and `node_modules` are the real ones
 * and whose marketing page is written here.
 *
 * Run: node --test tooling/scripts/test/marketing-snippets.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

import { checkMarketingSnippets } from "../docs-verify/check-marketing-snippets.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

function findingsFor(page) {
    const root = mkdtempSync(path.join(tmpdir(), "marketing-snippets-"));
    try {
        symlinkSync(path.join(ROOT, "packages"), path.join(root, "packages"));
        symlinkSync(path.join(ROOT, "node_modules"), path.join(root, "node_modules"));
        const rel = "website/src/pages/fixture.astro";
        mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
        writeFileSync(path.join(root, rel), page);
        return checkMarketingSnippets(root).findings.filter(f => f.file === rel);
    } finally {
        rmSync(root, { recursive: true, force: true });
    }
}

test("`corabase.init(...)` on a marketing page fails", () => {
    const findings = findingsFor('<pre><span class="k">corabase</span>.init({ projectId: "demo" })</pre>\n');
    assert.equal(findings.length, 1, JSON.stringify(findings));
    assert.match(findings[0].message, /init\(\)/);
});

test("the pre-rename `rebase.init(...)` still fails", () => {
    const findings = findingsFor('const code = `rebase.init({ projectId: "demo" })`;\n');
    assert.equal(findings.length, 1, JSON.stringify(findings));
});

test("the factory that exists passes", () => {
    const findings = findingsFor('const code = `const client = createCorabaseClient({ baseUrl })`;\n');
    assert.deepEqual(findings, []);
});
