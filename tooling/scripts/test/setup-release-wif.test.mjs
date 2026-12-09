/**
 * Tests for `setup-release-wif.sh`: a provider that already exists is only
 * "done" when it admits the repository the script is run for.
 *
 * The provider was created for `rebasepro/rebase`, with the attribute
 * condition `assertion.repository == 'rebasepro/rebase'`. After the repository
 * became `corabase/corabase`, a re-run printed "provider exists", added the
 * new repository's binding on the service account, printed the two secrets and
 * exited 0. The condition is the gate in front of that binding: GitHub's token
 * now says `corabase/corabase`, the provider rejects it, and the release fails
 * at the fleet image push, after npm has published.
 *
 * `gcloud` is a stand-in that records its arguments and answers `describe`.
 * PATH holds it and the system directories only, so no real gcloud is reached
 * whatever is installed.
 *
 * Run: node --test tooling/scripts/test/setup-release-wif.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "setup-release-wif.sh");

/**
 * Run the script against a fake project.
 *
 * `provider` is the attribute condition of the provider that exists, or `null`
 * when there is none.
 */
function run({ provider, args = [], env = {} }) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "setup-wif-"));
    const log = path.join(dir, "gcloud.log");
    const condition = path.join(dir, "condition");
    if (provider !== null) fs.writeFileSync(condition, provider);
    fs.writeFileSync(
        path.join(dir, "gcloud"),
        [
            "#!/bin/bash",
            `printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
            "case \"$*\" in",
            "  \"projects describe\"*) echo 123456789 ;;",
            "  *\"providers describe\"*)",
            `    [ -f ${JSON.stringify(condition)} ] || exit 1`,
            `    case "$*" in *attributeCondition*) cat ${JSON.stringify(condition)}; echo ;; esac ;;`,
            "esac",
            "exit 0",
            ""
        ].join("\n"),
        { mode: 0o755 }
    );
    const result = spawnSync("bash", [SCRIPT, ...args], {
        encoding: "utf8",
        env: { PATH: `${dir}:/usr/bin:/bin`, HOME: dir, ...env }
    });
    const calls = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
    return { ...result, calls, out: result.stdout + result.stderr };
}

const updates = calls => calls.filter(c => c.includes("providers update-oidc"));
const creates = calls => calls.filter(c => c.includes("providers create-oidc"));
const bindings = calls => calls.filter(c => c.includes("add-iam-policy-binding"));

const OLD = "assertion.repository == 'rebasepro/rebase'";
const CURRENT = "assertion.repository == 'corabase/corabase'";

test("a provider restricted to the repository's old name has its condition moved", () => {
    const result = run({ provider: OLD, args: ["--apply"] });
    assert.equal(result.status, 0, result.out);

    const [update, ...more] = updates(result.calls);
    assert.ok(update, `no update-oidc call:\n${result.calls.join("\n")}`);
    assert.deepEqual(more, []);
    assert.match(update, /providers update-oidc rebasepro-rebase /);
    assert.match(update, /--workload-identity-pool=github-actions --location=global --project=rebase-578f2/);
    assert.ok(update.includes(`--attribute-condition=${CURRENT}`), update);

    // It says what it found, not only that something was there.
    assert.ok(result.stdout.includes(OLD), result.stdout);
    assert.doesNotMatch(result.stdout, /✅ provider rebasepro-rebase/);
    assert.deepEqual(creates(result.calls), []);
    // The condition is moved before the repository is told it may impersonate.
    const order = result.calls.map(c => (c.includes("update-oidc") ? "update" : c.includes("workloadIdentityUser") ? "bind" : null)).filter(Boolean);
    assert.deepEqual(order, ["update", "bind"]);
});

test("the dry run reports the mismatch and changes nothing", () => {
    const result = run({ provider: OLD });
    assert.equal(result.status, 0, result.out);
    assert.deepEqual(updates(result.calls), []);
    assert.deepEqual(bindings(result.calls), []);
    assert.ok(result.stdout.includes(OLD), result.stdout);
    assert.ok(result.stdout.includes(`would run: gcloud iam workload-identity-pools providers update-oidc rebasepro-rebase`), result.stdout);
    assert.ok(result.stdout.includes(CURRENT), result.stdout);
});

test("a provider with no condition at all is given one", () => {
    const result = run({ provider: "", args: ["--apply"] });
    assert.equal(result.status, 0, result.out);
    assert.equal(updates(result.calls).length, 1);
    assert.ok(updates(result.calls)[0].includes(`--attribute-condition=${CURRENT}`));
    assert.match(result.stdout, /no attribute condition/);
});

test("a provider that already admits the repository is left alone, and its condition is printed", () => {
    for (const provider of [CURRENT, `${CURRENT} && assertion.ref == 'refs/heads/main'`]) {
        const result = run({ provider, args: ["--apply"] });
        assert.equal(result.status, 0, result.out);
        assert.deepEqual(updates(result.calls), []);
        assert.match(result.stdout, /✅ provider rebasepro-rebase exists, restricted to corabase\/corabase/);
        assert.ok(result.stdout.includes(provider), result.stdout);
        assert.equal(bindings(result.calls).length, 2);
    }
});

test("REPO decides what 'admits the repository' means", () => {
    const result = run({ provider: CURRENT, args: ["--apply"], env: { REPO: "corabase/fork" } });
    assert.equal(result.status, 0, result.out);
    assert.ok(updates(result.calls)[0].includes("--attribute-condition=assertion.repository == 'corabase/fork'"));
    // A name the repository's name merely starts is another repository.
    const prefix = run({ provider: "assertion.repository == 'corabase/corabase-site'", args: ["--apply"] });
    assert.equal(updates(prefix.calls).length, 1, prefix.out);
});

test("a condition this script did not write, for another repository, is refused by name", () => {
    const custom = "assertion.repository_owner == 'rebasepro' && assertion.ref == 'refs/heads/main'";
    for (const args of [[], ["--apply"]]) {
        const result = run({ provider: custom, args });
        assert.notEqual(result.status, 0, result.out);
        assert.ok(result.stderr.includes(custom), result.stderr);
        assert.match(result.stderr, /corabase\/corabase/);
        assert.deepEqual(updates(result.calls), []);
        // Nothing after it runs: no binding is added behind a provider that rejects the repository.
        assert.deepEqual(bindings(result.calls), []);
    }
});

test("a provider that does not exist is created with the condition", () => {
    const result = run({ provider: null, args: ["--apply"] });
    assert.equal(result.status, 0, result.out);
    assert.equal(creates(result.calls).length, 1);
    assert.ok(creates(result.calls)[0].includes(`--attribute-condition=${CURRENT}`));
    assert.deepEqual(updates(result.calls), []);
});
