/**
 * The benchmark's tasks, and how they are split.
 *
 * Two kinds. A *fix* task (`tasks-fixes.mjs`) is a commit of this repository that fixed a
 * real bug and added the test proving it: the source half is reverted, and the test is a
 * grader written by someone who understood the bug. A *build* task (`tasks-builds.mjs`)
 * asks for a piece of an application, and its grader exercises what was built.
 *
 * Every task is in one split. `train` is for reading transcripts and rewriting an
 * instruction file, `selection` for choosing between the rewrites, `test` for the number
 * that is reported, once, at the end. A file tuned on its own exam proves nothing, so
 * tasks that teach the same lesson (`related`) share a split.
 */
import { sh } from "../lib/ctx.mjs";
import { BUILDS } from "./tasks-builds.mjs";
import { FIXES } from "./tasks-fixes.mjs";

export const SPLITS = ["train", "selection", "test"];
export const DIFFICULTIES = ["easy", "medium", "hard"];

export const TASKS = [...FIXES, ...BUILDS];

/** The tasks a command names: `{ tasks }`, or `{ error }` naming what there is instead. */
export function selectTasks({ split, ids } = {}, all = TASKS) {
    if (split !== undefined && !SPLITS.includes(split)) return { error: `Unknown split "${split}". Splits: ${SPLITS.join(", ")}` };
    const unknown = (ids ?? []).filter((id) => !all.some((t) => t.id === id));
    if (unknown.length) return { error: `Unknown task: ${unknown.join(", ")}. See --list.` };
    const tasks = all.filter((t) => (split === undefined || t.split === split) && (!ids || ids.includes(t.id)));
    return tasks.length ? { tasks } : { error: `No task of ${ids.join(", ")} is in the ${split} split.` };
}

/** Paths that hold the grader rather than the implementation. */
const TEST_PATTERNS = [/(^|\/)tests?\//, /\.test\.[cm]?[jt]sx?$/, /\.spec\.[cm]?[jt]sx?$/, /(^|\/)e2e\//, /__tests__\//];

export function isTestPath(file) {
    return TEST_PATTERNS.some((re) => re.test(file));
}

/**
 * The commit a task is pinned to: its `commit`, or the newest commit whose
 * subject line is its `subject`. Empty when there is none.
 */
export function resolveCommit(root, task) {
    if (task.commit) return task.commit;
    if (!task.subject) return "";
    const subjects = sh("git", ["log", "--format=%h%x09%s", "--fixed-strings", `--grep=${task.subject}`, "HEAD"], root);
    const match = subjects.split("\n").map((line) => line.split("\t")).find(([, subject]) => subject === task.subject);
    return match ? match[0] : "";
}

/** Files a commit changed, split into the half to revert and the half to keep. */
export function splitCommit(root, commit, spec = {}) {
    const files = sh("git", ["show", "--name-only", "--format=", commit], root)
        .split("\n")
        .map((f) => f.trim())
        .filter(Boolean);

    if (!files.length) return null;
    return splitFiles(files, spec);
}

/**
 * The split itself, given a commit's files.
 *
 * By default every file that is not a test is source. A task can name its
 * `source` instead: a customization task reverts one recipe and leaves the rest
 * of its commit — the README and docs the agent is meant to read — in place.
 */
export function splitFiles(files, spec = {}) {
    if (spec.source) {
        const source = files.filter((f) => spec.source.includes(f));
        return { files, tests: files.filter((f) => !source.includes(f)), source };
    }
    const tests = files.filter((f) => isTestPath(f) || (spec.protected || []).includes(f));
    const source = files.filter((f) => !tests.includes(f));
    return { files, tests, source };
}
