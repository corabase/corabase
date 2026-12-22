/**
 * The eval runner.
 *
 * For each task: build the starting state in a directory of its own, hand the agent the
 * prompt, then write the grader in and run it.
 *
 * What makes a score trustworthy is the pair of gates in `gates()`: the grader must pass
 * on the reference solution and fail on the starting state. A grader that passes before
 * the agent runs gives a point to an agent that does nothing, and one that fails on the
 * solution fails everybody. A task that misses either gate is reported as invalid and is
 * never scored. `--validate` runs the gates alone, over any number of tasks, without an
 * agent and so without cost.
 *
 * Grading is two-part. Functional: does the grader pass. Behavioural: how it got there,
 * read from the diff and the hook trace.
 */
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { stripVTControlCharacters } from "node:util";
import { context } from "../lib/ctx.mjs";
import { read as readTrace } from "../lib/trace.mjs";
import { SPLITS, TASKS, selectTasks } from "./tasks.mjs";
import { applyLayer, cacheDir, changedSinceStart, cleanUp, evalRoot, isolatedEnv, materialize, restoreGraderSurroundings } from "./workspace.mjs";
import { grade } from "./grade.mjs";

/**
 * `{settings}` is a file outside the task that installs the trace and the guard.
 * `--setting-sources project` and `--strict-mcp-config` keep the person's own settings,
 * plugins and connectors out of the measurement.
 */
const DEFAULT_AGENT =
    "claude -p --settings {settings} --setting-sources project --strict-mcp-config --permission-mode bypassPermissions {prompt}";

/** Longer than any grader takes on a loaded machine; reaching it is an error, not a fail. */
const VERIFY_TIMEOUT_MS = 6 * 60_000;

const USAGE = `
pnpm harness:eval -- --list [--split <name>]           what there is, by split
pnpm harness:eval -- --validate [--repeat 3]           both gates of every task, no agent, no cost
pnpm harness:eval -- --split selection --yes           run an agent over one split

  --split <${SPLITS.join("|")}>   only that split
  --task <id>[,<id>]                only those tasks
  --agent "<cmd> {prompt}"          the agent to run
  --json                            print results as JSON
  --keep                            leave the last task's directory behind
`;

function run(cmd, args, cwd, env = {}, timeout) {
    return new Promise((resolve) => {
        const child = spawn(cmd, args, {
            cwd,
            env: { ...isolatedEnv([context().primaryRoot, context().root]), ...env },
            stdio: ["ignore", "pipe", "pipe"],
            timeout,
        });
        const chunks = [];
        for (const stream of [child.stdout, child.stderr]) stream.on("data", (chunk) => chunks.push(chunk));
        const done = (code, broken) => resolve({ code, broken, out: stripVTControlCharacters(Buffer.concat(chunks).toString("utf8")) });
        child.on("error", (error) => done(1, error.message));
        child.on("close", (code, signal) => done(code ?? 1, signal ? `stopped by ${signal} after ${Math.round(timeout / 1000) || "?"}s` : null));
    });
}

/** Run a task's grader inside its directory. */
function verify(task, dir) {
    const subst = (s) => s.replaceAll("{worktree}", dir).replaceAll("{cache}", cacheDir());
    const cwd = task.verify.cwd ? path.join(dir, task.verify.cwd) : dir;
    return run(subst(task.verify.cmd), (task.verify.args || []).map(subst), cwd, { CI: "1", ...task.verify.env }, VERIFY_TIMEOUT_MS);
}

/** Why the gates reject these runs of a grader, or null when they do not. */
export function gateError({ start, solution }) {
    const broken = [...start, ...solution].find((r) => r.broken);
    if (broken) return `The grader could not be run: ${broken.broken}`;
    const failed = solution.filter((r) => r.code !== 0);
    if (failed.length) {
        const flaky = failed.length < solution.length ? `is flaky: it failed ${failed.length} of ${solution.length} times` : "fails";
        return `The grader ${flaky} on the reference solution:\n${tailOf(failed[0].out, 30)}`;
    }
    const passed = start.filter((r) => r.code === 0).length;
    if (passed) return `The grader passed ${passed} of ${start.length} times on the starting state, so it would pass an agent that does nothing.`;
    return null;
}

/**
 * Both gates, `repeat` times each, one run at a time so that the machine's load is not
 * mistaken for a flaky grader. Leaves the directory at the solution.
 */
async function gates(task, dir, layers, repeat = 1) {
    const times = async () => {
        const runs = [];
        for (let i = 0; i < repeat; i++) runs.push(await verify(task, dir));
        return runs;
    };
    applyLayer(dir, layers.grader);
    const start = await times();
    applyLayer(dir, layers.solution);
    const solution = await times();
    return { error: gateError({ start, solution }), start, solution };
}

async function validateTask(ctx, task, repeat) {
    const startedAt = Date.now();
    const { dir, layers, error } = materialize({ root: ctx.root, primaryRoot: ctx.primaryRoot, task, reuse: true });
    if (error) return { id: task.id, valid: false, error };
    const result = await gates(task, dir, layers, repeat);
    return {
        id: task.id,
        valid: !result.error,
        error: result.error || undefined,
        /** The grader's own summary of the starting state, to tell a wrong answer from a broken setup. */
        before: (result.start[0].out.match(/^\s*Tests:?\s+.*$/m)?.[0] || tailOf(result.start[0].out, 1)).trim(),
        durationMs: Date.now() - startedAt,
    };
}

/** The settings an agent runs under: the repo's own hooks, plus the guard. */
function writeSettings(ctx) {
    const node = (file, ...args) => ["node", path.join(ctx.root, "tooling/scripts/harness", file), ...args].map((a) => JSON.stringify(a)).join(" ");
    const roots = [...new Set([ctx.primaryRoot, ctx.root])];
    const file = path.join(evalRoot(), "settings.json");
    const hook = (command) => ({ matcher: "*", hooks: [{ type: "command", command }] });
    fs.writeFileSync(
        file,
        JSON.stringify({
            permissions: { deny: ["WebFetch", "WebSearch"] },
            hooks: {
                PreToolUse: [hook(node("hooks/pre-tool-use.mjs")), hook(node("eval/agent-guard.mjs", ...roots))],
                PostToolUse: [hook(node("hooks/post-tool-use.mjs"))],
            },
        }),
    );
    return file;
}

async function runTask(ctx, task, { agentTemplate }) {
    const at = { root: ctx.root, primaryRoot: ctx.primaryRoot, task };
    const gated = materialize({ ...at, reuse: true });
    if (gated.error) return { id: task.id, valid: false, error: gated.error };
    const { error } = await gates(task, gated.dir, gated.layers);
    if (error) return { id: task.id, valid: false, error };

    // From scratch, so nothing the gates wrote (the grader, the solution, a cache of
    // either) is there for the agent to find.
    fs.rmSync(cacheDir(), { recursive: true, force: true });
    const { dir, layers } = materialize(at);
    const tracePath = path.join(evalRoot(), `${task.id}.trace.jsonl`);
    fs.rmSync(tracePath, { force: true });

    const startedAt = Date.now();
    const fill = { "{prompt}": promptOf(task), "{settings}": writeSettings(ctx) };
    const [cmd, ...args] = agentTemplate.split(" ").map((a) => fill[a] ?? a);
    const agent = await run(cmd, args, dir, { CORABASE_HARNESS_TRACE: tracePath, CLAUDE_PROJECT_DIR: dir });
    const durationMs = Date.now() - startedAt;
    if (agent.broken) return { id: task.id, valid: false, error: `The agent could not be run: ${agent.broken}` };

    const diff = changedSinceStart(dir);
    const restored = restoreGraderSurroundings(dir, layers.split, diff);
    applyLayer(dir, layers.grader);
    const after = await verify(task, dir);
    const passed = after.code === 0;
    return {
        id: task.id,
        split: task.split,
        area: task.area,
        difficulty: task.difficulty,
        valid: true,
        durationMs,
        agentExit: agent.code,
        ...grade({ task, split: layers.split, passed, diff, restored, trace: readTrace(tracePath), verifyOutput: after.out }),
    };
}

/** A build task's prompt says where its project is; a fix task's stands alone. */
export function promptOf(task) {
    if (!task.build) return task.prompt;
    return (
        `${task.prompt}\n\nThe project is in \`project/\`, as \`cora init\` creates it, inside the framework's repository; ` +
        `change only files in \`project/\`. Its skills are in \`project/.claude/skills\`. ` +
        `There is no database to connect to and nothing to install or deploy: write the source files.`
    );
}

export async function main(argv = []) {
    const json = argv.includes("--json");
    const option = (name) => (argv.includes(name) ? argv[argv.indexOf(name) + 1] ?? "" : undefined);
    const say = (text) => json || process.stdout.write(text);

    if (argv.includes("--help")) {
        process.stdout.write(USAGE);
        return 0;
    }

    const { tasks, error } = selectTasks({ split: option("--split"), ids: option("--task")?.split(",") });
    if (error) {
        process.stdout.write(`${error}\n`);
        return 1;
    }

    if (argv.includes("--list")) {
        process.stdout.write(json ? JSON.stringify(tasks.map(({ id, split, area, difficulty }) => ({ id, split, area, difficulty })), null, 2) + "\n" : formatList(tasks));
        return 0;
    }

    const ctx = context();
    const keep = argv.includes("--keep");

    if (argv.includes("--validate")) {
        const repeat = Number(option("--repeat") ?? 1);
        if (!Number.isInteger(repeat) || repeat < 1) {
            process.stdout.write("--repeat takes a whole number of runs, 1 or more.\n");
            return 1;
        }
        const results = [];
        try {
            for (const task of tasks) {
                const result = await validateTask(ctx, task, repeat).catch((error) => ({ id: task.id, valid: false, error: `Could not be set up: ${error.message}` }));
                results.push(result);
                say(result.valid ? `✓ ${task.id} (${Math.round(result.durationMs / 1000)}s) before: ${result.before}\n` : `✗ ${task.id}: ${result.error}\n`);
            }
        } finally {
            if (!keep) cleanUp();
        }
        const invalid = results.filter((r) => !r.valid);
        if (json) process.stdout.write(JSON.stringify({ results }, null, 2) + "\n");
        say(`\n${results.length - invalid.length}/${results.length} valid${invalid.length ? `; invalid: ${invalid.map((r) => r.id).join(", ")}` : ""}\n`);
        return invalid.length ? 1 : 0;
    }

    const agentTemplate = option("--agent") ?? DEFAULT_AGENT;
    if (!argv.includes("--yes")) {
        process.stdout.write(
            `About to run ${tasks.length} of ${TASKS.length} task(s) with:\n  ${agentTemplate}\n\n` +
                `Each task is a full agent session, billed as one, in a throwaway directory under ${evalRoot()}.\n` +
                `The default template bypasses permission prompts so the run is unattended.\n` +
                `Re-run with --yes to proceed, or pass --agent "<cmd> {prompt}" to use your own.\n`,
        );
        return 1;
    }

    const results = [];
    try {
        for (const task of tasks) {
            say(`\n▸ ${task.id} (${task.split}, ${task.area})\n`);
            const result = await runTask(ctx, task, { agentTemplate });
            results.push(result);
            say(formatResult(result));
        }
    } finally {
        if (!keep) cleanUp();
    }

    if (json) process.stdout.write(JSON.stringify({ results }, null, 2) + "\n");
    else process.stdout.write(formatSummary(results));

    return results.some((r) => !r.valid || !r.passed) ? 1 : 0;
}

/** Last lines of a command's output, enough to diagnose an invalid task. */
function tailOf(output = "", lines = 10) {
    return output.trim().split("\n").slice(-lines).join("\n");
}

function formatList(tasks) {
    const lines = [];
    for (const split of SPLITS) {
        const mine = tasks.filter((t) => t.split === split);
        if (!mine.length) continue;
        lines.push(`${split} (${mine.length})`);
        for (const t of mine) lines.push(`  ${t.id.padEnd(36)} ${t.area.padEnd(10)} ${t.difficulty}`);
    }
    return `${lines.join("\n")}\n${tasks.length} tasks\n`;
}

function formatResult(r) {
    if (!r.valid) return `  \x1b[33mINVALID\x1b[0m ${r.error}\n`;
    const verdict = r.passed ? "\x1b[32mPASS\x1b[0m" : "\x1b[31mFAIL\x1b[0m";
    const lines = [`  ${verdict} functional (${Math.round(r.durationMs / 1000)}s)`];
    for (const note of r.notes) lines.push(`  \x1b[33m•\x1b[0m ${note}`);
    lines.push(`  score ${r.score}/100`);
    return lines.join("\n") + "\n";
}

/** One line for the run and one per split in it, since a split is what gets compared. */
export function formatSummary(results) {
    const line = (name, group) => {
        const valid = group.filter((r) => r.valid);
        const passed = valid.filter((r) => r.passed).length;
        const avg = valid.length ? Math.round(valid.reduce((s, r) => s + r.score, 0) / valid.length) : 0;
        const invalid = group.length - valid.length;
        return `${name}${passed}/${valid.length} passed, mean score ${avg}/100${invalid ? `, ${invalid} invalid` : ""}`;
    };
    const splits = SPLITS.filter((s) => results.some((r) => r.split === s));
    return `\n${[line("", results), ...(splits.length > 1 ? splits.map((s) => line(`  ${s}: `, results.filter((r) => r.split === s))) : [])].join("\n")}\n`;
}

if (import.meta.filename === process.argv[1]) process.exit(await main(process.argv.slice(2)));
