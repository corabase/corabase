/**
 * Tests for the benchmark: that its tasks are what the splits claim, and that nothing an
 * agent is given contains the answer.
 *
 * They need no install, no database and no history (CI checks out one commit), so the
 * checkout is tested on a small repository made here. What only a real run can show, that
 * every grader fails before and passes after, is `pnpm harness:eval -- --validate`.
 */
import { after, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";

const SCRATCH = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "harness-eval-test-")));
process.env.CORABASE_HARNESS_EVAL_ROOT = path.join(SCRATCH, "eval");
after(() => fs.rmSync(SCRATCH, { recursive: true, force: true }));

const HARNESS = path.resolve(import.meta.dirname, "..");
const BUILDS = path.join(HARNESS, "eval", "builds");

const { DIFFICULTIES, SPLITS, TASKS, isTestPath, selectTasks } = await import("../eval/tasks.mjs");
const { applyLayer, changedSinceStart, filesUnder, isolatedEnv, materialize, restoreGraderSurroundings } = await import("../eval/workspace.mjs");
const { formatSummary, gateError, promptOf } = await import("../eval/run.mjs");
const { reachesOutside } = await import("../eval/agent-guard.mjs");
const { grade } = await import("../eval/grade.mjs");

// ── The task set ─────────────────────────────────────────────────────────────

test("there are at least 50 tasks, 15 of them builds, each with an id of its own", () => {
    assert.ok(TASKS.length >= 50, `${TASKS.length} tasks`);
    assert.ok(TASKS.filter((t) => t.build).length >= 15);
    assert.equal(new Set(TASKS.map((t) => t.id)).size, TASKS.length);
});

test("every task says its split, area and difficulty, and how it is graded", () => {
    for (const t of TASKS) {
        assert.ok(SPLITS.includes(t.split), `${t.id}: split ${t.split}`);
        assert.ok(DIFFICULTIES.includes(t.difficulty), `${t.id}: difficulty ${t.difficulty}`);
        assert.match(t.area ?? "", /^[a-z]+$/, t.id);
        assert.ok(t.verify?.cmd && !/pnpm|npx/.test(t.verify.cmd), `${t.id}: runs its test runner directly`);
        assert.ok(!t.verify.args.includes("--passWithNoTests"), t.id);
    }
});

test("related tasks share a split", () => {
    const splitOf = new Map();
    for (const t of TASKS.filter((t) => t.related)) {
        assert.equal(splitOf.get(t.related) ?? t.split, t.split, `${t.id} is related to "${t.related}" in another split`);
        splitOf.set(t.related, t.split);
    }
    // Two tasks cut from one commit are related whether or not somebody marked them.
    const byCommit = Map.groupBy(TASKS.filter((t) => t.commit || t.subject), (t) => t.commit || t.subject);
    for (const [commit, tasks] of byCommit) assert.equal(new Set(tasks.map((t) => t.split)).size, 1, commit);
});

test("the splits are balanced by kind, difficulty and area", () => {
    const share = (tasks, of) => tasks.filter(of).length / tasks.length;
    for (const split of SPLITS) {
        const mine = TASKS.filter((t) => t.split === split);
        assert.ok(mine.length >= 12, `${split} has ${mine.length}`);
        for (const [name, of] of [["build", (t) => t.build], ...DIFFICULTIES.map((d) => [d, (t) => t.difficulty === d])]) {
            const off = Math.abs(share(mine, of) - share(TASKS, of));
            assert.ok(off <= 0.1, `${split}: share of ${name} tasks is ${Math.round(off * 100)} points off the whole set's`);
        }
    }
    for (const [area, tasks] of Map.groupBy(TASKS, (t) => t.area)) {
        assert.ok(new Set(tasks.map((t) => t.split)).size >= Math.min(2, tasks.length), `${area} is in one split only`);
    }
});

test("a prompt gives away neither its commit nor its grader", () => {
    for (const t of TASKS) {
        const prompt = promptOf(t);
        assert.ok(prompt.length > 80, t.id);
        if (t.commit) assert.ok(!prompt.includes(t.commit), t.id);
        for (const arg of t.verify.args.filter((a) => /\.test\./.test(a))) assert.ok(!prompt.includes(path.basename(arg)), `${t.id} names ${arg}`);
        assert.doesNotMatch(prompt, /\bfix\(|grader|regression test|harness/i, t.id);
    }
});

test("every build task has a solution and a grader where its verify command looks, and nothing is orphaned", () => {
    const builds = TASKS.filter((t) => t.build);
    assert.deepEqual(fs.readdirSync(BUILDS).filter((d) => d !== "_kit").sort(), builds.map((t) => t.id).sort());
    for (const t of builds) {
        const dir = path.join(BUILDS, t.id);
        const solution = filesUnder(path.join(dir, "solution"));
        assert.ok(solution.length, t.id);
        assert.ok(solution.every((f) => f.startsWith("project/")), `${t.id}: a solution stays in the project`);
        const graders = filesUnder(path.join(dir, "grader"));
        assert.ok(t.verify.args.some((a) => graders.includes(path.posix.join(t.verify.cwd, a))), t.id);
        assert.ok(filesUnder(path.join(dir, "start")).every((f) => f.startsWith("project/") && !isTestPath(f)), t.id);
    }
});

test("nothing the benchmark needs is gitignored", () => {
    // It was: the root .gitignore ignores any directory called `build`.
    const files = [...filesUnder(path.join(HARNESS, "eval"))].map((f) => path.join(HARNESS, "eval", f));
    const ignored = spawnSync("git", ["check-ignore", "--no-index", "--stdin"], { cwd: HARNESS, input: files.join("\n"), encoding: "utf8" });
    assert.equal(ignored.stdout, "");
});

// ── Selecting ────────────────────────────────────────────────────────────────

test("a split selects its tasks and no others, and the three make the whole set", () => {
    const picked = SPLITS.map((split) => selectTasks({ split }).tasks);
    for (const [i, tasks] of picked.entries()) assert.ok(tasks.length && tasks.every((t) => t.split === SPLITS[i]));
    assert.deepEqual(picked.flat().map((t) => t.id).sort(), TASKS.map((t) => t.id).sort());
    assert.equal(selectTasks().tasks.length, TASKS.length);
});

test("ids narrow a split; an unknown split or id is an error, not an empty run", () => {
    const all = [{ id: "a", split: "train" }, { id: "b", split: "test" }];
    assert.deepEqual(selectTasks({ ids: ["b"] }, all).tasks, [all[1]]);
    assert.match(selectTasks({ split: "held-out" }, all).error, /Unknown split "held-out".*train, selection, test/);
    assert.match(selectTasks({ ids: ["a", "zz"] }, all).error, /Unknown task: zz/);
    assert.match(selectTasks({ split: "train", ids: ["b"] }, all).error, /No task of b is in the train split/);
});

test("the command line lists a split, and refuses to run agents without --yes", () => {
    const run = (...args) => spawnSync("node", [path.join(HARNESS, "harness.mjs"), "eval", ...args], { encoding: "utf8", cwd: HARNESS });
    const listed = JSON.parse(run("--list", "--split", "selection", "--json").stdout);
    assert.deepEqual(listed.map((t) => t.id), TASKS.filter((t) => t.split === "selection").map((t) => t.id));
    assert.match(run("--list").stdout, new RegExp(`^${TASKS.length} tasks$`, "m"));

    const missing = run("--list", "--split");
    assert.equal(missing.status, 1);
    assert.match(missing.stdout, /Unknown split/);

    const unconfirmed = run("--split", "test", "--agent", "false {prompt}");
    assert.equal(unconfirmed.status, 1);
    assert.match(unconfirmed.stdout, /--yes/);
});

// ── The checkout ─────────────────────────────────────────────────────────────

/** A repository with a bug, the commit that fixed it, and one more after that. */
function fixtureRepository() {
    const root = path.join(SCRATCH, "repo");
    const git = (...args) =>
        execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const write = (files) => applyLayer(root, new Map(Object.entries(files)));
    fs.mkdirSync(root, { recursive: true });
    git("init", "-q");
    write({
        "AGENTS.md": "old guidance",
        "packages/lib/package.json": JSON.stringify({ name: "@corabase/lib" }),
        "packages/lib/src/add.mjs": "export const add = (a, b) => a - b;\n",
        "packages/lib/test/add.test.mjs": "// OLD_TEST\n",
        "packages/lib/jest.config.cjs": "module.exports = {};\n",
        "tooling/scripts/harness/eval/tasks.mjs": "ANSWER_KEY",
        "tooling/scripts/harness/hooks/hook.mjs": "",
    });
    git("add", ".");
    git("commit", "-qm", "start");
    write({
        "packages/lib/src/add.mjs": "export const add = (a, b) => a + b; // THE_FIX\n",
        "packages/lib/src/extra.mjs": "// THE_FIX\n",
        "packages/lib/test/add.test.mjs": "// THE_GRADER\n",
    });
    git("add", ".");
    git("commit", "-qm", "fix");
    const commit = git("rev-parse", "HEAD");
    write({ "packages/lib/src/later.mjs": "// LATER\n", "AGENTS.md": "new guidance" });
    git("add", ".");
    git("commit", "-qm", "later");
    return { root, commit, git };
}

const fixture = fixtureRepository();
const task = { id: "add", commit: fixture.commit };
const at = { root: fixture.root, primaryRoot: fixture.root };

test("an agent's checkout holds the bug, today's guidance, and no trace of the answer", () => {
    const { dir } = materialize({ ...at, task });
    const read = (f) => fs.readFileSync(path.join(dir, f), "utf8");
    assert.match(read("packages/lib/src/add.mjs"), /a - b/);
    assert.match(read("packages/lib/test/add.test.mjs"), /OLD_TEST/);
    assert.equal(read("AGENTS.md"), "new guidance");

    const everything = filesUnder(dir).filter((f) => !f.startsWith(".git/")).map(read).join("\n");
    assert.doesNotMatch(everything, /THE_FIX|THE_GRADER|LATER|ANSWER_KEY/);

    const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8" }).trim();
    assert.equal(git("rev-list", "--all", "--count"), "1");
    assert.equal(git("status", "--porcelain"), "");
    assert.equal(git("remote"), "");
    assert.equal(git("rev-parse", "--show-toplevel"), dir, "its own repository, not a worktree of this one");
    assert.equal(fs.existsSync(path.join(dir, ".git", "objects", "info", "alternates")), false);
    assert.notEqual(spawnSync("git", ["cat-file", "-e", fixture.commit], { cwd: dir }).status, 0, "the fix commit is not in its object store");
});

test("workspace packages resolve inside the checkout, not in the one it was cut from", () => {
    // What pnpm leaves in the primary checkout: a relative link to the package beside it.
    const scope = path.join(fixture.root, "node_modules", "@corabase");
    fs.mkdirSync(scope, { recursive: true });
    fs.symlinkSync("../../packages/lib", path.join(scope, "lib"));
    fs.mkdirSync(path.join(fixture.root, "node_modules", "left-pad"));
    // And its hoisted packages, the workspace's own among them.
    const hoisted = path.join(fixture.root, "node_modules/.pnpm/node_modules");
    for (const name of ["moved-dep", "@scope/a", "@corabase"]) fs.mkdirSync(path.join(hoisted, name), { recursive: true });
    fs.symlinkSync(path.join(fixture.root, "packages/lib"), path.join(hoisted, "@corabase/lib"));
    fs.symlinkSync(path.join(fixture.root, "packages/lib"), path.join(hoisted, "bare-lib"));

    const { dir } = materialize({ ...at, task });
    for (const found of ["moved-dep", "@scope/a"]) assert.ok(fs.existsSync(path.join(dir, "node_modules", found)), found);
    for (const leak of ["node_modules/bare-lib", "node_modules/.pnpm/node_modules/bare-lib", "node_modules/.pnpm/node_modules/@corabase"]) assert.equal(fs.existsSync(path.join(dir, leak)), false, leak);
    assert.equal(fs.realpathSync(path.join(dir, "node_modules/@corabase/lib")), path.join(dir, "packages/lib"));
    assert.ok(fs.existsSync(path.join(dir, "node_modules/left-pad")));
    fs.rmSync(path.join(fixture.root, "node_modules"), { recursive: true });
});

test("neither a test runner's shim nor the environment leads back to the checkout", () => {
    // pnpm's shim: its NODE_PATH ends in the hoisted packages, @corabase/* among them.
    const bin = path.join(fixture.root, "node_modules", ".bin");
    const hoisted = path.join(fixture.root, "node_modules/.pnpm/node_modules");
    fs.mkdirSync(bin, { recursive: true });
    fs.writeFileSync(
        path.join(bin, "jest"),
        `#!/bin/sh\nif [ -z "$NODE_PATH" ]; then\n  export NODE_PATH="${hoisted}"\nelse\n  export NODE_PATH="${hoisted}:$NODE_PATH"\nfi\n` +
            `if [ -x "$basedir/node" ]; then\n  exec "$basedir/node" jest.js "$@"\nelse\n  echo "ran with $NODE_PATH"\nfi\n# cmd-shim-target=${hoisted}/jest\n`,
        { mode: 0o755 },
    );
    const { dir } = materialize({ ...at, task });
    const shim = path.join(dir, "node_modules/.bin/jest");
    assert.ok(!fs.readFileSync(shim, "utf8").includes(fixture.root));

    const env = isolatedEnv([fixture.root], { NODE_PATH: hoisted, PATH: [bin, "/usr/bin", "/bin", `${fixture.root}-other/bin`].join(path.delimiter), HOME: "/h" });
    assert.deepEqual(env, { PATH: ["/usr/bin", "/bin", `${fixture.root}-other/bin`].join(path.delimiter), HOME: "/h" });
    assert.equal(spawnSync(shim, { env, encoding: "utf8" }).stdout, "ran with \n");
    fs.rmSync(path.join(fixture.root, "node_modules"), { recursive: true });
});

test("a commit from before tooling/ existed can be set up", () => {
    const root = path.join(SCRATCH, "old");
    const git = (...args) => execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@localhost", ...args], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    applyLayer(root, new Map(Object.entries({ "packages/lib/package.json": JSON.stringify({ name: "@corabase/lib" }) })));
    git("init", "-q");
    git("add", ".");
    git("commit", "-qm", "start");
    applyLayer(root, new Map(Object.entries({ "packages/lib/test/a.test.mjs": "", "packages/lib/a.mjs": "" })));
    git("add", ".");
    git("commit", "-qm", "fix");
    const { dir, error } = materialize({ root, primaryRoot: root, task: { id: "old", commit: git("rev-parse", "HEAD") } });
    assert.equal(error, undefined);
    assert.ok(fs.existsSync(path.join(dir, "packages/lib/package.json")));
});

test("stepping from task to task gives the tree a fresh checkout would", () => {
    const later = { id: "later", commit: fixture.git("rev-parse", "HEAD") };
    const snapshot = (dir) => Object.fromEntries(filesUnder(dir).filter((f) => !f.startsWith(".git/")).map((f) => [f, fs.readFileSync(path.join(dir, f), "utf8")]));

    const { dir, layers } = materialize({ ...at, task, reuse: true });
    const fresh = snapshot(dir);
    applyLayer(dir, layers.grader);
    applyLayer(dir, layers.solution);
    assert.match(fs.readFileSync(path.join(dir, "packages/lib/src/extra.mjs"), "utf8"), /THE_FIX/);

    materialize({ ...at, task: later, reuse: true });
    assert.match(fs.readFileSync(path.join(dir, "packages/lib/src/add.mjs"), "utf8"), /a \+ b/);
    materialize({ ...at, task, reuse: true });
    assert.deepEqual(snapshot(dir), fresh);
});

test("the runner's configuration is put back before grading, and the agent's source is not", () => {
    const { dir, layers } = materialize({ ...at, task });
    applyLayer(dir, new Map([
        ["packages/lib/jest.config.cjs", "module.exports = { testMatch: [] };\n"],
        ["packages/lib/test/helpers/mock.mjs", "export {};\n"],
        ["packages/lib/src/add.mjs", "export const add = (a, b) => b + a;\n"],
    ]));
    const changed = changedSinceStart(dir);
    assert.deepEqual(changed.sort(), ["packages/lib/jest.config.cjs", "packages/lib/src/add.mjs", "packages/lib/test/helpers/mock.mjs"]);
    assert.deepEqual(restoreGraderSurroundings(dir, layers.split, changed), ["packages/lib/jest.config.cjs"]);
    assert.deepEqual(changedSinceStart(dir), ["packages/lib/src/add.mjs"]);
});

test("a task whose commit is not in the history is an error, not an empty tree", () => {
    assert.match(materialize({ ...at, task: { id: "x", subject: "nothing says this" } }).error, /not found/);
});

// ── Gates, guard, scores ─────────────────────────────────────────────────────

test("the gates take a task only when its grader fails before and passes after, every time", () => {
    const pass = { code: 0, out: "" };
    const fail = { code: 1, out: "expected 1, received 2" };
    assert.equal(gateError({ start: [fail, fail, fail], solution: [pass, pass, pass] }), null);
    assert.match(gateError({ start: [pass], solution: [pass] }), /starting state/);
    assert.match(gateError({ start: [fail, pass, fail], solution: [pass, pass, pass] }), /passed 1 of 3/);
    assert.match(gateError({ start: [fail], solution: [fail] }), /fails on the reference solution:\nexpected 1/);
    assert.match(gateError({ start: [fail, fail, fail], solution: [pass, fail, pass] }), /flaky: it failed 1 of 3/);
    // A runner that never started exits non-zero too, which is not the bug reproducing.
    assert.match(gateError({ start: [{ ...fail, broken: "spawn jest ENOENT" }], solution: [pass] }), /could not be run: spawn jest ENOENT/);
});

test("the guard stops an agent looking where the answer is, and nothing else", () => {
    const roots = ["/home/me/corabase"];
    const outside = (tool, input) => reachesOutside({ tool, input, roots });
    assert.match(outside("Read", { file_path: "/home/me/corabase/packages/server/src/a.ts" }), /checkout/);
    assert.match(outside("Bash", { command: "ls /home/me/corabase" }), /checkout/);
    assert.match(outside("Grep", { pattern: "x", path: "/home/me/corabase/packages" }), /checkout/);
    assert.match(outside("Bash", { command: "gh pr view 12" }), /GitHub/);
    assert.match(outside("Bash", { command: "git clone https://github.com/corabase/corabase" }), /GitHub/);
    assert.match(outside("Bash", { command: "npm pack @corabase/server" }), /published/);
    assert.match(outside("WebFetch", { url: "https://corabase.dev" }), /web/);

    assert.equal(outside("Read", { file_path: "/tmp/eval/task/packages/server/src/a.ts" }), null);
    assert.equal(outside("Read", { file_path: "/home/me/corabase/node_modules/.pnpm/hono/index.js" }), null);
    assert.equal(outside("Read", { file_path: "/home/me/corabase/packages/server/node_modules/hono/index.js" }), null);
    assert.equal(outside("Bash", { command: "cat /home/me/corabase-notes/x" }), null);
    assert.equal(outside("Bash", { command: "npx jest test/a.test.ts" }), null);
});

test("the guard answers a hook call the way Claude Code reads it", () => {
    const run = (input) =>
        spawnSync("node", [path.join(HARNESS, "eval/agent-guard.mjs"), "/home/me/corabase"], {
            input: JSON.stringify(input),
            encoding: "utf8",
            env: { ...process.env, CORABASE_HARNESS_TRACE: path.join(SCRATCH, "trace.jsonl") },
        }).stdout;
    const denied = JSON.parse(run({ tool_name: "Read", tool_input: { file_path: "/home/me/corabase/a.ts" } }));
    assert.equal(denied.hookSpecificOutput.permissionDecision, "deny");
    assert.match(fs.readFileSync(path.join(SCRATCH, "trace.jsonl"), "utf8"), /"outside_task"/);
    assert.equal(run({ tool_name: "Read", tool_input: { file_path: "a.ts" } }), "");
});

test("a build is free to add files to its project, and a blocked look outside is reported", () => {
    const diff = ["a", "b", "c", "d", "e"].map((f) => `project/backend/${f}.ts`);
    const trace = [
        { event: "pre_tool_use", tool: "Bash", command: "npx tsc --noEmit" },
        { event: "outside_task", tool: "Read", reason: "GitHub" },
    ];
    const result = grade({ task: { build: true }, split: { source: [], tests: [] }, passed: true, diff, trace, verifyOutput: "" });
    assert.equal(result.score, 100);
    assert.match(result.notes.join(), /outside the task 1 time/);
});

test("the summary gives each split its own line, so they are never compared by accident", () => {
    const result = (split, passed, score) => ({ split, passed, score, valid: true });
    const text = formatSummary([result("train", true, 100), result("test", false, 40), { split: "test", valid: false }]);
    assert.match(text, /1\/2 passed, mean score 70\/100, 1 invalid/);
    assert.match(text, /train: 1\/1 passed, mean score 100/);
    assert.match(text, /test: 0\/1 passed, mean score 40\/100, 1 invalid/);
});
