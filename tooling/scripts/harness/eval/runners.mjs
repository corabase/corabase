/**
 * How a task's grader is started.
 *
 * Always the test runner itself, never pnpm: pnpm reads a workspace-state file through
 * the linked node_modules and dies, which the gates would read as "the bug reproduced".
 * `--passWithNoTests` is left out on purpose too: a path that matches nothing must fail.
 *
 * `cwd` is relative to the task's directory, `{worktree}` stands for it, and `{cache}` for
 * a directory of the runner's own: jest's default cache is shared by every checkout on
 * the machine, grows by a gigabyte here, and would keep a compiled copy of the solution.
 */
const bin = (pkg, name) => `{worktree}/${pkg}/node_modules/.bin/${name}`;

/** The suites' own limits assume an idle machine; a slow boot is not a wrong answer. */
const TIMEOUT = "--testTimeout=120000";

/** The machine is shared with other sessions. */
const WORKERS = "--maxWorkers=2";

/** Flags for jest may come before the tests. */
export const jest = (pkg, ...args) => {
    const tests = args.filter((a) => !a.startsWith("--"));
    const flags = args.filter((a) => a.startsWith("--"));
    return {
        cwd: pkg,
        cmd: bin(pkg, "jest"),
        args: [...flags, "--ci", "--forceExit", WORKERS, TIMEOUT, "--cacheDirectory={cache}", "--runTestsByPath", ...tests],
        env: { NODE_OPTIONS: "--experimental-vm-modules" },
    };
};

export const vitest = (pkg, ...tests) => ({ cwd: pkg, cmd: bin(pkg, "vitest"), args: ["run", WORKERS, TIMEOUT, ...tests], env: {} });
