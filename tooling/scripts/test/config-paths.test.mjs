/**
 * Tests for `check-config-paths.mjs`.
 *
 * It found configs by the name `vite.config.<ext>`, so a second config beside
 * the first — `packages/server/vite.config.functions.ts`, which builds the
 * portable functions entry point — was never loaded and its aliases never
 * checked.
 *
 * Run: node --test tooling/scripts/test/
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { findConfigs, isViteConfig } from "../check-config-paths.mjs";

test("a named second config is a config", () => {
    for (const name of ["vite.config.ts", "vite.config.mjs", "vite.config.functions.ts", "vite.config.lib-node.mts"]) {
        assert.ok(isViteConfig(name), name);
    }
});

test("files that merely mention vite are not", () => {
    for (const name of ["vite.config.ts.map", "vite-env.d.ts", "vite.config.d.ts", "myvite.config.ts", "vite.config.test.json"]) {
        assert.ok(!isViteConfig(name), name);
    }
});

test("a config in a folder git ignores is not read, and a new one is", () => {
    // A leftover e2e scaffold without its node_modules failed this gate on a
    // developer's machine and nowhere else.
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-config-paths-"));
    try {
        execFileSync("git", ["init", "-q"], { cwd: root });
        fs.writeFileSync(path.join(root, ".gitignore"), "test-cli-*\n");
        for (const dir of ["app", "test-cli-init-project/frontend"]) {
            fs.mkdirSync(path.join(root, dir), { recursive: true });
            fs.writeFileSync(path.join(root, dir, "vite.config.ts"), "export default {};\n");
        }
        assert.deepEqual(findConfigs(root), [path.join(root, "app", "vite.config.ts")]);
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
});
