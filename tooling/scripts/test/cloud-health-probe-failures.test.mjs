/**
 * Tests for the "Database probe failures by node" section of
 * `loop/cloud-health.sh`, run as written in the script against a stand-in `K`
 * (its kubectl wrapper).
 *
 * The inner loop read `[ "$c" -gt 0 ] && t=…; echo …`: the `&&` held only the
 * assignment, and the `echo` ran for every pod. Healthy pods were listed with
 * zero failures (a node with none appeared under "nothing listed = no
 * failures"), credited to an empty tenant or to the previous failing pod's.
 *
 * Run: node --test tooling/scripts/test/cloud-health-probe-failures.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "loop", "cloud-health.sh");

/** The section's own lines, from its loop to its footer. */
function probeSection() {
    const text = readFileSync(SCRIPT, "utf8");
    const start = text.indexOf('section "Database probe failures by node (2h)"');
    const end = text.indexOf('echo "(nothing listed = no failures)"', start);
    assert.ok(start !== -1 && end !== -1, "the section moved; update this test");
    return text.slice(text.indexOf("\nfor ns in", start) + 1, end);
}

/**
 * A cluster of three tenants: `one` healthy on node1, `two` with 7 failures on
 * node2, `three` healthy on node3.
 */
const FAKE_K = `
section() { :; }
K() {
  case "$*" in
    "get ns -o name") printf 'namespace/corabase-tenant-one\\nnamespace/corabase-tenant-two\\nnamespace/corabase-tenant-three\\nnamespace/kube-system\\n' ;;
    "-n corabase-tenant-one get pods"*) printf 'api-1:rebase-fsn1-node1 ' ;;
    "-n corabase-tenant-two get pods"*) printf 'api-2:rebase-fsn1-node2 ' ;;
    "-n corabase-tenant-three get pods"*) printf 'api-3:rebase-fsn1-node3 ' ;;
    "-n corabase-tenant-two logs api-2"*) for i in 1 2 3 4 5 6 7; do echo "Health check failed: timeout"; done ;;
    *) : ;;
  esac
}
`;

function run() {
    return spawnSync("bash", ["-c", `set -u\n${FAKE_K}\n${probeSection()}`], { encoding: "utf8" });
}

test("only the node with failures is listed, credited to its own tenant", () => {
    const result = run();
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(result.stdout.trim().split("\n"), ["node2: 7 failures ( two=7 )"]);
});
