/**
 * Every unit test file runs with `HOME` (and `USERPROFILE`, which Node reads
 * on Windows) pointing at a fresh, empty folder of its own.
 *
 * The CLI keeps its state under the home folder: `~/.corabase/credentials.json`,
 * telemetry consent, the release check, the dev-database pointer, MCP client
 * configs. About twenty tests run whole commands — the `cora init` scaffold
 * tests above all — and before this file those commands read the developer's
 * real `~/.corabase/credentials.json` through `readCredentials()`. On
 * 2026-12-09 a draft that migrated the credentials file on read rewrote the
 * owner's real login during a plain `vitest run`. A test that needs something
 * in the home folder writes it here; nothing in this suite may depend on, or
 * reach, the machine it runs on.
 *
 * Registered in `vitest.config.ts` as a `setupFiles` entry, so it runs in the
 * worker before each test file is imported: module-level `os.homedir()` calls
 * see the temporary folder too, and a spawned CLI inherits it. Tests that
 * point `HOME` somewhere else for themselves still do; they restore it to
 * this folder, not to the real one.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

const home = mkdtempSync(path.join(os.tmpdir(), "corabase-cli-test-home-"));

// Commits made by tests (`cora init --git`, fixtures built with `git commit`)
// used to borrow the developer's own identity. CI runners have none, and
// `init` copes without one, but a test helper that commits should not have to.
writeFileSync(path.join(home, ".gitconfig"), [
    "[user]",
    "\tname = Corabase Tests",
    "\temail = tests@example.invalid",
    "[init]",
    "\tdefaultBranch = main",
    ""
].join("\n"));

process.env.HOME = home;
process.env.USERPROFILE = home;
// Git and other tools read `$XDG_CONFIG_HOME/git/config` before `~/.gitconfig`;
// a developer who sets it would otherwise still leak their config in.
process.env.XDG_CONFIG_HOME = path.join(home, ".config");

if (os.homedir() !== home) {
    throw new Error(`isolated-home: os.homedir() is ${os.homedir()}, not the test home ${home}`);
}

afterAll(() => {
    rmSync(home, {
        recursive: true,
        force: true,
        maxRetries: 3
    });
});
