/**
 * `docs/compatibility.md` against the surface baselines, and tests that the
 * comparison sees each kind of drift.
 *
 * Run: node --test tooling/scripts/test/compatibility.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { checkCompatibility, checkCompatibilityOf, covers } from "../docs-verify/check-compatibility.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

/** The checkout, with one file edited. The edit has to change something. */
function edited(file, from, to) {
    return name => {
        const text = readFileSync(path.join(ROOT, name), "utf8");
        if (name !== file) return text;
        assert.ok(text.includes(from), `${file} no longer has ${JSON.stringify(from)}`);
        return text.replace(from, to);
    };
}

test("the page and the baselines name the same things", () => {
    assert.deepEqual(checkCompatibilityOf(ROOT), []);
});

test("a path pattern covers itself and what is below it, and no neighbour", () => {
    assert.ok(covers("/api/auth/keys/*", "/api/auth/keys"));
    assert.ok(covers("/api/auth/keys/*", "/api/auth/keys/:id"));
    assert.ok(!covers("/api/schema/*", "/api/schema-editor/status"));
    assert.ok(!covers("/health", "/health/deep"));
});

test("a new route under no path of the table is a finding", () => {
    const findings = checkCompatibility(edited("contracts/surfaces/http.txt", "## routes\n", "## routes\nGET /api/reports\n"));
    assert.equal(findings.length, 1);
    assert.match(findings[0], /\/api\/reports is served/);
});

test("a path of the table that no route falls to is a finding", () => {
    const findings = checkCompatibility(edited("docs/compatibility.md", "| `/api/rpc/*` | Frozen | |", "| `/api/rpc/*` | Frozen | |\n| `/api/gone` | Frozen | |"));
    assert.equal(findings.length, 1);
    assert.match(findings[0], /\/api\/gone/);
});

test("a webhook header or body key on one side only is a finding", () => {
    assert.match(checkCompatibility(edited("contracts/surfaces/wire.txt", "X-Webhook-Attempt\n", ""))[0], /X-Webhook-Attempt is frozen/);
    assert.match(checkCompatibility(edited("contracts/surfaces/wire.txt", "body.record\n", "body.record\nbody.actor\n"))[0], /carries actor/);
});

test("a frozen command or export that is gone is a finding", () => {
    assert.match(checkCompatibility(edited("docs/compatibility.md", "| CLI | `init`,", "| CLI | `init`, `initialise`,"))[0], /cora initialise/);
    assert.match(checkCompatibility(edited("docs/compatibility.md", "`defineAuthTable`, `defineView`", "`defineAuthTables`, `defineView`"))[0], /defineAuthTables/);
});

test("a contract version that moved without the page is a finding", () => {
    const findings = checkCompatibility(edited("docs/compatibility.md", "`AUTH_SCHEMA_VERSION` (currently 3)", "`AUTH_SCHEMA_VERSION` (currently 2)"));
    assert.equal(findings.length, 1);
    assert.match(findings[0], /AUTH_SCHEMA_VERSION is 2/);
});
