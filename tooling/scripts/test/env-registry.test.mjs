/**
 * The environment registry against this repository: every variable the code
 * reads and every one the docs set is in `tooling/scripts/env-registry.mjs`,
 * and the registry's public / internal split is what the docs document.
 * `pnpm check:surfaces` renders `contracts/surfaces/env.txt` from the same
 * registry and refuses on the same problems; this test is the same check
 * without a baseline to write, in `pnpm test:gates`.
 *
 * The readers' own rules are tested in surfaces.test.mjs.
 *
 * Run: node --test tooling/scripts/test/env-registry.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { ENV_REGISTRY, FOREIGN_ENV_NAMES } from "../env-registry.mjs";
import { codeEnvNames, docsEnvNames, envRegistryProblems } from "../surfaces-lib.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

test("the registry holds every variable the code reads and the docs set, split as the docs document them", () => {
    const problems = envRegistryProblems({
        registry: ENV_REGISTRY,
        foreign: FOREIGN_ENV_NAMES,
        code: codeEnvNames(ROOT),
        docs: docsEnvNames(ROOT)
    });
    assert.deepEqual(problems, []);
});

test("ALLOW_REGISTRATION and DISABLE_SELF_REGISTRATION are two public controls, neither an alias of the other", () => {
    for (const name of ["ALLOW_REGISTRATION", "DISABLE_SELF_REGISTRATION"]) {
        const entry = ENV_REGISTRY.find(candidate => candidate.name === name);
        assert.equal(entry?.visibility, "public", name);
        assert.equal(entry?.aliasOf, undefined, name);
        assert.match(entry?.note ?? "", /bootstrap window/, name);
    }
});
