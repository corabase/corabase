/**
 * The checkout an eval task runs in.
 *
 * It is a plain directory outside the repository with a git history of exactly one
 * commit, and that is the point of it. The first runner used `git worktree add` at the
 * fix commit and reverted the source on top, which handed the answer over three ways:
 * `git diff HEAD` printed the fix, `git log --all` reached every later commit, and the
 * regression test sat in the tree describing the behaviour to produce. It also lived
 * under the primary checkout, so an agent that reads instruction files from parent
 * directories read the primary's AGENTS.md on top of the task's own.
 *
 * A task is therefore three layers, applied to the same directory:
 *
 *   start     what the agent sees: the tree before the fix, no grader, no history
 *   solution  the reference answer, used only to prove the grader can pass
 *   grader    the test, written in after the agent has finished
 *
 * Every task uses the same directory, one at a time: the disk this runs on is shared.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { readJson } from "../lib/ctx.mjs";
import { isTestPath, resolveCommit, splitCommit } from "./tasks.mjs";

const EVAL_DIR = path.dirname(fileURLToPath(import.meta.url));
/** Not `build/`: the root .gitignore ignores a directory of that name anywhere. */
const BUILD_DIR = path.join(EVAL_DIR, "builds");
const HARNESS = "tooling/scripts/harness";

/**
 * Left out of every task's tree. The first two are the answer key: the prompts beside
 * their reference solutions, and the tests over them. The settings would hook a second
 * trace onto the runner's own. The rest is weight no task reads.
 */
const EXCLUDED = [`${HARNESS}/eval`, `${HARNESS}/test`, ".claude/settings.json", "website", "tooling/videos", "app/seed-assets"];

/** Below this much free space the runner stops rather than filling a shared disk. */
export const MIN_FREE_BYTES = 12 * 1024 ** 3;

export function evalRoot() {
    const root = process.env.CORABASE_HARNESS_EVAL_ROOT || path.join(os.tmpdir(), "corabase-harness-eval");
    fs.mkdirSync(root, { recursive: true });
    // macOS's tmpdir is behind a symlink, and jest matches paths by their real spelling.
    return fs.realpathSync(root);
}

export function assertFreeSpace(dir) {
    const { bavail, bsize } = fs.statfsSync(dir);
    if (bavail * bsize < MIN_FREE_BYTES) {
        throw new Error(`Only ${Math.round((bavail * bsize) / 1024 ** 3)} GiB free on the disk holding ${dir}; stopping.`);
    }
}

/** Every file under `dir`, relative to it. */
export function filesUnder(dir) {
    if (!fs.existsSync(dir)) return [];
    return fs
        .readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) => path.relative(dir, path.join(e.parentPath, e.name)))
        .sort();
}

const readTree = (dir) => new Map(filesUnder(dir).map((f) => [f, fs.readFileSync(path.join(dir, f))]));

function gitFile(root, commit, file) {
    const result = spawnSync("git", ["show", `${commit}:${file}`], { cwd: root, maxBuffer: 64 * 1024 * 1024 });
    return result.status === 0 ? result.stdout : null;
}

/**
 * A task's three layers: `{ base, start, solution, grader, split }`. Each layer maps a
 * path to its content, or to null for a file the layer deletes.
 */
export function layersOf(root, task) {
    if (task.build) {
        const dir = path.join(BUILD_DIR, task.id);
        const solution = readTree(path.join(dir, "solution"));
        return {
            base: task.base,
            start: readTree(path.join(dir, "start")),
            solution,
            grader: new Map([...readTree(path.join(BUILD_DIR, "_kit")), ...readTree(path.join(dir, "grader"))]),
            split: { source: [...solution.keys()], tests: filesUnder(path.join(dir, "grader")) },
        };
    }

    const commit = resolveCommit(root, task);
    const split = commit ? splitCommit(root, commit, task) : null;
    if (!split) return null;

    const at = (files) => new Map(files.map((f) => [f, gitFile(root, commit, f)]));
    const wasThere = (files) => new Map(files.map((f) => [f, gitFile(root, `${commit}^`, f)]));
    // A task naming its `source` reverts only that, and keeps the rest of its commit in
    // front of the agent, except the tests, which are the grader.
    const graders = task.source ? task.protected || [] : split.tests;
    return {
        base: task.source ? commit : `${commit}^`,
        start: task.source ? wasThere([...split.source, ...graders]) : new Map(),
        solution: at(split.source),
        grader: at(graders),
        split,
    };
}

/**
 * Dependencies the repo has since dropped, which today's install therefore lacks and
 * older commits still import. A stand-in with the same contract keeps every commit
 * before the drop usable; a task whose behaviour turned on the real package would fail
 * its gate at the solution.
 */
const RETIRED_DEPENDENCIES = {
    "object-hash": {
        "package.json": JSON.stringify({ name: "object-hash", version: "3.0.0", main: "index.js", types: "index.d.ts" }),
        "index.js":
            `const { createHash } = require("node:crypto");\n` +
            `const plain = (v) => typeof v === "function" ? "fn:" + v : v instanceof Date ? "date:" + v.getTime() : Array.isArray(v) ? v.map(plain)\n` +
            `    : v && typeof v === "object" ? Object.keys(v).sort().map((k) => [k, plain(v[k])]) : v === undefined ? "undefined:" : v;\n` +
            `module.exports = (value) => createHash("sha1").update(JSON.stringify(plain(value))).digest("hex");\n`,
        "index.d.ts": `declare function hash(value: unknown, options?: object): string;\nexport = hash;\n`,
    },
};

export function applyLayer(dir, layer) {
    for (const [file, content] of layer) {
        const target = path.join(dir, file);
        if (content === null) fs.rmSync(target, { force: true });
        else {
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
        }
    }
}

/**
 * Give the tree its dependencies without giving it the primary checkout.
 *
 * Each importer gets a real node_modules of links into the primary's install, minus the
 * workspace scope: those links are relative, so followed through a symlinked
 * node_modules they land in the primary's packages/, which has the fix. The scope is
 * rebuilt once at the root from the tree's own manifests. Reading the names there also
 * keeps commits from before the rename to @corabase working.
 *
 * The second way back is `.bin`: pnpm's shims export a NODE_PATH that ends in the
 * primary's hoisted packages, so whatever does not resolve here (a workspace package's
 * subpath with no dist/ built) quietly comes from there, fix included. The shims are
 * copied without it.
 */
export function linkDependencies(primaryRoot, dir) {
    const importers = ["", "app", "app/frontend", "app/backend"];
    for (const name of fs.readdirSync(path.join(dir, "packages"))) importers.push(path.join("packages", name));

    const link = (from, to) => {
        for (const entry of fs.readdirSync(from)) {
            if (entry === "@corabase" || entry === "@rebasepro") continue;
            if (entry === ".bin") {
                copyShims(path.join(from, entry), path.join(to, entry));
                continue;
            }
            const target = path.join(from, entry);
            if (entry.startsWith(".") || !fs.existsSync(target)) continue; // caches, pnpm's own state
            // A scope is a directory here and its packages the links, so that a later
            // source can add to it without writing into the checkout.
            if (entry.startsWith("@")) {
                fs.mkdirSync(path.join(to, entry), { recursive: true });
                link(target, path.join(to, entry));
                continue;
            }
            // Something installed, and not a package or an app of the checkout under its bare name.
            if (!fs.realpathSync(target).includes(`${path.sep}node_modules${path.sep}`)) continue;
            if (!fs.existsSync(path.join(to, entry))) fs.symlinkSync(target, path.join(to, entry));
        }
    };

    let linked = 0;
    for (const rel of importers) {
        const from = path.join(primaryRoot, rel, "node_modules");
        const to = path.join(dir, rel, "node_modules");
        if (path.resolve(from) === path.resolve(to)) throw new Error(`Refusing to link ${rel || "."}/node_modules onto itself.`);
        if (!fs.existsSync(from) || !fs.existsSync(path.join(dir, rel))) continue;
        fs.mkdirSync(to, { recursive: true });
        link(from, to);
        linked++;
    }

    // What is installed for some package but no longer for the one that imported it at an
    // older commit. pnpm keeps every package here, and the template check reads it here.
    const hoisted = path.join(primaryRoot, "node_modules/.pnpm/node_modules");
    if (fs.existsSync(hoisted)) {
        for (const to of ["node_modules", "node_modules/.pnpm/node_modules"]) {
            fs.mkdirSync(path.join(dir, to), { recursive: true });
            link(hoisted, path.join(dir, to));
        }
    }

    for (const [name, files] of Object.entries(RETIRED_DEPENDENCIES)) {
        for (const [file, content] of Object.entries(files)) {
            const target = path.join(dir, "node_modules", name, file);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            fs.writeFileSync(target, content);
        }
    }

    // A build task's project resolves what a scaffolded frontend and backend declare.
    if (fs.existsSync(path.join(dir, "project"))) {
        const to = path.join(dir, "project", "node_modules");
        fs.mkdirSync(to, { recursive: true });
        for (const rel of ["app/frontend", "app/backend"]) link(path.join(primaryRoot, rel, "node_modules"), to);
        linked++;
    }

    for (const parent of ["packages", "tooling"]) {
        if (!fs.existsSync(path.join(dir, parent))) continue; // tooling/ is younger than some tasks
        for (const name of fs.readdirSync(path.join(dir, parent))) {
            const manifest = path.join(dir, parent, name, "package.json");
            if (!fs.existsSync(manifest)) continue;
            const target = path.join(dir, "node_modules", JSON.parse(fs.readFileSync(manifest, "utf8")).name);
            fs.mkdirSync(path.dirname(target), { recursive: true });
            if (!fs.existsSync(target)) fs.symlinkSync(path.join(dir, parent, name), target);
        }
    }
    return linked;
}

function copyShims(from, to) {
    fs.mkdirSync(to, { recursive: true });
    for (const name of fs.readdirSync(from)) {
        const target = path.join(to, name);
        if (fs.existsSync(target)) continue;
        const shim = fs.readFileSync(path.join(from, name), "utf8");
        fs.writeFileSync(target, shim.replace(/^if \[ -z "\$NODE_PATH" \]; then\n[\s\S]*?^fi\n/m, "").replace(/^# cmd-shim-target=.*\n?/m, ""), { mode: 0o755 });
    }
}

/** The environment a grader or an agent gets: this one, without its ways into a checkout. */
export function isolatedEnv(roots, env = process.env) {
    const { NODE_PATH, ...rest } = env; // eslint-disable-line no-unused-vars
    // `pnpm harness:eval` puts the checkout's own node_modules/.bin first.
    const PATH = (env.PATH ?? "").split(path.delimiter).filter((p) => !roots.some((root) => p === root || p.startsWith(root + path.sep))).join(path.delimiter);
    return { ...rest, PATH };
}

/** Every file of a commit's tree an agent may see, by path, with the blob it holds. */
function treeOf(root, commit) {
    const out = execFileSync("git", ["ls-tree", "-r", "-z", commit], { cwd: root, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    const files = new Map();
    for (const entry of out.split("\0")) {
        const [meta, file] = entry.split("\t");
        if (file && !EXCLUDED.some((p) => file === p || file.startsWith(`${p}/`))) files.set(file, meta);
    }
    return files;
}

/**
 * Write `files` of a commit into `dir` through a throwaway index, so nothing in the
 * result points back at the repository they came from.
 */
function extract(root, commit, dir, files) {
    if (!files.length) return;
    const env = { ...process.env, GIT_INDEX_FILE: path.join(path.dirname(dir), "extract.index") };
    try {
        execFileSync("git", ["read-tree", commit], { cwd: root, env, stdio: "pipe" });
        execFileSync("git", ["checkout-index", "-f", "-z", "--stdin", `--prefix=${dir}/`], {
            cwd: root,
            env,
            input: files.join("\0") + "\0",
            stdio: ["pipe", "pipe", "pipe"],
        });
    } finally {
        fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    }
}

/** What the directory holds, so validation can step from one commit to the next. */
const statePath = () => path.join(evalRoot(), "state.json");

/**
 * Build a task's starting state in the shared directory and return it.
 *
 * An agent run gets a new directory and a git repository of one commit. Validation runs
 * no agent, so nothing can have been left behind that this file did not write: with
 * `reuse` it rewrites only what differs from the previous task's tree, and makes no
 * repository. That turns about 25 seconds a task into about two.
 *
 * `guidance` lays the instructions under test over the tree: AGENTS.md, the workflow
 * guides and the published skills as they are in `root` now. Without it a fix task would
 * carry the AGENTS.md of its own commit, and a change to today's could not move a score.
 */
export function materialize({ root, primaryRoot, task, guidance = true, reuse = false }) {
    const layers = layersOf(root, task);
    if (!layers) return { error: `Commit ${task.commit || task.subject} not found.` };

    const dir = path.join(evalRoot(), "task");
    const state = reuse && fs.existsSync(dir) ? readJson(statePath()) : null;
    fs.rmSync(statePath(), { force: true });
    if (!state) fs.rmSync(dir, { recursive: true, force: true });
    assertFreeSpace(evalRoot());
    fs.mkdirSync(dir, { recursive: true });

    const before = new Map(state?.files);
    const written = new Set(state?.written);
    const target = treeOf(root, layers.base);
    for (const file of new Set([...before.keys(), ...written])) {
        if (!target.has(file)) fs.rmSync(path.join(dir, file), { force: true });
    }
    extract(root, layers.base, dir, [...target.keys()].filter((f) => written.has(f) || before.get(f) !== target.get(f)));

    const start = new Map([...(task.build ? projectLayer(dir) : []), ...layers.start, ...(guidance ? guidanceLayer(root, task) : [])]);
    applyLayer(dir, start);
    linkDependencies(primaryRoot, dir);

    if (reuse) {
        const layerFiles = [start, layers.solution, layers.grader].flatMap((l) => [...l.keys()]);
        fs.writeFileSync(statePath(), JSON.stringify({ files: [...target], written: layerFiles }));
        return { dir, layers };
    }

    // One commit with no parent: a diff base for grading, and nothing to look back at.
    const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: "pipe", env: SCRATCH_GIT });
    git("init", "-q", "-b", "main");
    git("config", "core.looseCompression", "0");
    git("add", "-A");
    git("commit", "-q", "--no-verify", "-m", "Start of task");
    return { dir, layers };
}

/** The project a build task starts from: what `cora init` writes, at the task's commit. */
function projectLayer(dir) {
    const template = readTree(path.join(dir, "packages/cli/templates/template"));
    return new Map([...template].map(([file, content]) => [path.join("project", file), content]));
}

const SCRATCH_GIT = {
    ...process.env,
    GIT_AUTHOR_NAME: "harness",
    GIT_AUTHOR_EMAIL: "harness@localhost",
    GIT_COMMITTER_NAME: "harness",
    GIT_COMMITTER_EMAIL: "harness@localhost",
    GIT_CONFIG_GLOBAL: "/dev/null",
};

function guidanceLayer(root, task) {
    const layer = new Map();
    const copy = (from, to) => {
        for (const [file, content] of readTree(path.join(root, from))) layer.set(path.join(to, file), content);
    };
    for (const file of ["AGENTS.md", "CLAUDE.md"]) {
        if (fs.existsSync(path.join(root, file))) layer.set(file, fs.readFileSync(path.join(root, file)));
    }
    copy(".agent/workflows", ".agent/workflows");
    if (task.build) {
        copy("tooling/corabase-agent-skills/skills", "project/.claude/skills");
        for (const file of ["AGENTS.md", "CLAUDE.md", "ai-instructions.md"]) {
            const from = path.join(root, "packages/cli/templates/template", file);
            if (fs.existsSync(from)) layer.set(path.join("project", file), fs.readFileSync(from));
        }
    }
    return layer;
}

/** Files that differ from the start of the task, new ones included. */
export function changedSinceStart(dir) {
    const out = execFileSync("git", ["status", "--porcelain=v1", "-z", "--untracked-files=all"], { cwd: dir, encoding: "utf8" });
    const files = [];
    const entries = out.split("\0");
    for (let i = 0; i < entries.length; i++) {
        if (entries[i].length < 4) continue;
        files.push(entries[i].slice(3));
        if (/[RC]/.test(entries[i].slice(0, 2))) i++;
    }
    return files;
}

/** What decides how a grader runs, as opposed to what it tests. */
const RUNNER_CONFIG = /(^|\/)((jest|vitest)[^/]*\.config\.[cm]?[jt]s|package\.json|tsconfig[^/]*\.json)$/;

/**
 * Put back what the agent changed around the grader: runner configs and shared test
 * helpers, unless the reference fix changes them too. Editing a test is good work, not
 * tampering, so it is undone for the grading run and not punished. Returns the configs
 * undone, which a report should mention.
 */
export function restoreGraderSurroundings(dir, split, changed) {
    const around = changed.filter((f) => !split.source.includes(f) && !f.startsWith("project/") && (RUNNER_CONFIG.test(f) || isTestPath(f)));
    for (const file of around) {
        const tracked = spawnSync("git", ["checkout", "-q", "HEAD", "--", file], { cwd: dir }).status === 0;
        if (!tracked) fs.rmSync(path.join(dir, file), { force: true });
    }
    return around.filter((f) => RUNNER_CONFIG.test(f));
}

/** Where the graders' test runner keeps what it compiled. */
export const cacheDir = () => path.join(evalRoot(), "cache");

/** Remove everything a run left on disk, except its traces. */
export function cleanUp() {
    fs.rmSync(statePath(), { force: true });
    for (const name of ["task", "cache"]) fs.rmSync(path.join(evalRoot(), name), { recursive: true, force: true });
}
