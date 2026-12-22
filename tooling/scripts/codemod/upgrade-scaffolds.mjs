#!/usr/bin/env node
/**
 * Upgrade real scaffolds of older releases with this checkout's `cora upgrade`,
 * and build what comes out.
 *
 * For each release: `init` with the CLI that release published, commit, run
 * `cora upgrade --to <target>` from source, then typecheck the backend and the
 * frontend and run the project's own build. An untouched scaffold must come
 * out with nothing left to do by hand, and compile.
 *
 * Slow (three installs of two releases each) and it needs the npm registry, so
 * no CI job runs it: run it after changing the codemods in
 * `packages/cli/src/codemod`, or when a release removes names.
 *
 *   node tooling/scripts/codemod/upgrade-scaffolds.mjs [--from 0.38.1,0.42.0] [--to 0.43.0] [--dir <empty dir>] [--keep]
 *
 * One project at a time; each is deleted once it passed, unless `--keep`.
 */
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const { values } = parseArgs({
    options: {
        from: { type: "string", default: "0.38.1,0.40.0,0.42.0" },
        to: { type: "string", default: "0.43.0" },
        dir: { type: "string" },
        keep: { type: "boolean", default: false }
    }
});
const parent = values.dir ? path.resolve(values.dir) : fs.mkdtempSync(path.join(os.tmpdir(), "corabase-upgrade-"));
fs.mkdirSync(parent, { recursive: true });

/** The CLI from source: its bin would hand off to the project's own. */
const tsx = path.join(repo, "packages/cli/node_modules/.bin/tsx");
const entry = path.join(parent, "cora-from-source.mts");
fs.writeFileSync(entry, `import { entry } from ${JSON.stringify(pathToFileURL(path.join(repo, "packages/cli/src/cli.ts")).href)};\nawait entry(process.argv);\n`);

function run(label, command, args, cwd) {
    const result = spawnSync(command, args, { cwd, encoding: "utf8", env: { ...process.env, NO_COLOR: "1", CORABASE_TELEMETRY_DISABLED: "1", REBASE_TELEMETRY_DISABLED: "1" }, maxBuffer: 64 * 1024 * 1024 });
    const output = `${result.stdout ?? ""}${result.stderr ?? ""}`;
    const ok = result.status === 0;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${label}`);
    if (!ok) console.log(output.trim().split("\n").slice(-40).map(line => `       ${line}`).join("\n"));
    return { ok, output };
}

let failed = 0;
for (const version of values.from.split(",").map(item => item.trim()).filter(Boolean)) {
    console.log(`${version} → ${values.to}`);
    const cli = Number(version.split(".")[1]) < 39 ? "@rebasepro/cli" : "@corabase/cli";
    const root = path.join(parent, `from-${version}`);
    if (fs.existsSync(root)) throw new Error(`${root} exists: pass an empty --dir`);
    const git = (...args) => execFileSync("git", ["-c", "user.name=upgrade", "-c", "user.email=upgrade@example.com", ...args], { cwd: root, stdio: "pipe" });
    const steps = [
        () => run("init", "pnpm", ["dlx", `${cli}@${version}`, "init", path.basename(root), "--template", "blog", "--yes", "--no-install"], parent),
        () => {
            if (!fs.existsSync(path.join(root, ".git"))) git("init", "-q");
            git("add", "-A");
            git("commit", "-q", "--allow-empty", "-m", "scaffold");
            const upgrade = run("cora upgrade", tsx, [entry, "upgrade", "--to", values.to], root);
            const ready = upgrade.output.includes("✓ Moved") && !upgrade.output.includes("to finish by hand");
            if (upgrade.ok && !ready) console.log(`  FAIL it left something to do by hand\n${upgrade.output.trim().split("\n").slice(-20).join("\n")}`);
            return { ok: upgrade.ok && ready };
        },
        () => run("backend compiles", "pnpm", ["exec", "tsc", "--noEmit"], path.join(root, "backend")),
        () => run("frontend compiles", "pnpm", ["exec", "tsc", "--noEmit"], path.join(root, "frontend")),
        () => run("build", "pnpm", ["run", "build"], root)
    ];
    // The compile steps are independent answers; the first two are not.
    const passed = steps[0]().ok && steps[1]().ok && steps.slice(2).map(step => step().ok).every(Boolean);
    if (!passed) failed++;
    if (!values.keep && passed) fs.rmSync(root, { recursive: true, force: true });
    else console.log(`  left in ${root}`);
}
if (!values.dir && !values.keep && failed === 0) fs.rmSync(parent, { recursive: true, force: true });
process.exitCode = failed === 0 ? 0 : 1;
