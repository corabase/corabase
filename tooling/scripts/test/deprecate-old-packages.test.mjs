/**
 * Tests for `deprecate-old-packages.sh`.
 *
 * The script deprecates the package names this repo stopped publishing. Those
 * names live in the retired `@rebasepro` scope. The rename to Corabase rewrote
 * every `@rebasepro` in the file to `@corabase`, which turned an audit of the
 * old scope into one of the live scope: every old name read "not on npm", and
 * the one name both scopes share, `cms`, was the live `@corabase/cms`, queued
 * to be deprecated as "Never released".
 *
 * Nothing here reaches npm. `curl` and `npm` are stand-ins placed first on
 * PATH that log their arguments; the fake registry answers every read with an
 * undeprecated package, the state in which the script would write.
 *
 * Run: node --test tooling/scripts/test/deprecate-old-packages.test.mjs
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

import { publishablePackages } from "../publishable-packages.mjs";

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SCRIPT = path.join(SCRIPTS, "deprecate-old-packages.sh");

/** A directory holding a fake `curl` and `npm`, and the logs they write. */
function fakeBin() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deprecate-old-"));
    const curlLog = path.join(dir, "curl.log");
    const npmLog = path.join(dir, "npm.log");
    // Every package exists with one live version: the state the script acts on.
    fs.writeFileSync(
        path.join(dir, "curl"),
        `#!/bin/bash\necho "$@" >> ${JSON.stringify(curlLog)}\necho '{"versions":{"1.0.0":{}}}'\n`,
        { mode: 0o755 }
    );
    fs.writeFileSync(
        path.join(dir, "npm"),
        `#!/bin/bash\necho "$@" >> ${JSON.stringify(npmLog)}\nexit 0\n`,
        { mode: 0o755 }
    );
    const read = file => (fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "");
    return { dir, curlLog: () => read(curlLog), npmLog: () => read(npmLog) };
}

function run(script, args, bin) {
    return spawnSync("bash", [script, ...args], {
        encoding: "utf8",
        env: { ...process.env, PATH: `${bin.dir}${path.delimiter}${process.env.PATH}` }
    });
}

test("the audit reads the retired @rebasepro scope, never the live one", () => {
    const bin = fakeBin();
    const result = run(SCRIPT, ["--dry-run"], bin);
    assert.equal(result.status, 0, result.stdout + result.stderr);

    const urls = bin.curlLog().split("\n").filter(Boolean);
    assert.ok(urls.length > 10, `the fake registry was asked about ${urls.length} package(s)`);
    for (const url of urls) {
        assert.match(url, /registry\.npmjs\.org\/@rebasepro%2f/, `read outside the retired scope: ${url}`);
        assert.doesNotMatch(url, /@corabase/, `read of the live scope: ${url}`);
    }
    // A dry run writes nothing, and needs no npm session to say what it would do.
    assert.equal(bin.npmLog(), "");
});

test("no name it would deprecate is a package this repo publishes", () => {
    const bin = fakeBin();
    const result = run(SCRIPT, ["--dry-run"], bin);
    assert.equal(result.status, 0, result.stdout + result.stderr);

    const publishable = new Set(publishablePackages().map(pkg => pkg.name));
    assert.ok(publishable.has("@corabase/cms"), "the publishable set no longer holds @corabase/cms");

    const targets = [...result.stdout.matchAll(/^ {2}→ (\S+)/gm)].map(m => m[1]);
    assert.ok(targets.length > 10, `only ${targets.length} target(s) parsed from the audit`);
    for (const target of targets) {
        assert.ok(!publishable.has(target), `${target} is published by this repo and would be deprecated`);
        assert.match(target, /^@rebasepro\//);
    }
});

test("@rebasepro/cms points at @corabase/cms: it was released, then moved scope", () => {
    const bin = fakeBin();
    const result = run(SCRIPT, ["--dry-run"], bin);
    assert.equal(result.status, 0, result.stdout + result.stderr);
    assert.match(result.stdout, /→ @rebasepro\/cms\s+will point at @corabase\/cms\n/);
    assert.doesNotMatch(result.stdout, /@rebasepro\/cms\s+will be marked never-released/);
});

test("every successor it names is a package this repo publishes", () => {
    const bin = fakeBin();
    const result = run(SCRIPT, ["--dry-run"], bin);
    const publishable = new Set(publishablePackages().map(pkg => pkg.name));
    const successors = [...result.stdout.matchAll(/will point at (\S+)/g)].map(m => m[1]);
    assert.ok(successors.length > 5, `only ${successors.length} successor(s) parsed from the audit`);
    for (const successor of successors) {
        assert.ok(publishable.has(successor), `${successor} is named as a replacement but is not published`);
    }
});

/**
 * The rename, replayed: the same mechanical rewrite that caused this, applied
 * to a copy. The copy sits beside a `publishable-packages.mjs` that prints what
 * the real one does, read from the real workspace.
 */
function rewrittenCopy() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deprecate-old-copy-"));
    const copy = path.join(dir, "deprecate-old-packages.sh");
    const source = fs.readFileSync(SCRIPT, "utf8");
    assert.match(source, /@rebasepro/, "the script no longer names the retired scope at all");
    fs.writeFileSync(copy, source.replaceAll("@rebasepro", "@corabase"), { mode: 0o755 });
    fs.writeFileSync(
        path.join(dir, "publishable-packages.mjs"),
        `import { publishablePackages } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS, "publishable-packages.mjs")).href)};\n` +
        "for (const pkg of publishablePackages()) console.log(pkg.name);\n"
    );
    return copy;
}

test("a target that is a publishable package is refused by name, before npm is read or written", () => {
    const copy = rewrittenCopy();
    for (const args of [["--dry-run"], ["-y"]]) {
        const bin = fakeBin();
        const result = run(copy, args, bin);
        assert.notEqual(result.status, 0, `${args.join(" ")} exited 0:\n${result.stdout}${result.stderr}`);
        assert.match(result.stderr, /@corabase\/cms/, result.stderr);
        assert.match(result.stderr, /publish/i, result.stderr);
        assert.equal(bin.curlLog(), "", "the registry was read after a refusal was due");
        assert.doesNotMatch(bin.npmLog(), /deprecate/, "npm deprecate ran on a live package");
    }
});

test("the refusal fails closed when the publishable set cannot be read", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "deprecate-old-alone-"));
    const copy = path.join(dir, "deprecate-old-packages.sh");
    // No publishable-packages.mjs beside it: the guard has nothing to compare with.
    fs.copyFileSync(SCRIPT, copy);
    fs.chmodSync(copy, 0o755);
    const bin = fakeBin();
    const result = run(copy, ["--dry-run"], bin);
    assert.notEqual(result.status, 0, result.stdout + result.stderr);
    assert.equal(bin.curlLog(), "");
    assert.doesNotMatch(bin.npmLog(), /deprecate/);
});
