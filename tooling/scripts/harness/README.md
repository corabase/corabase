# Agent harness

Two things that share one mechanism:

1. **A deploy gate** — blocks deploy- and release-shaped commands whose preflight fails, before they run.
2. **An eval harness** — scores agents on tasks cut from this repo's own fix commits, and on pieces of an application to build with Corabase.

They share the hook layer: the same `PreToolUse`/`PostToolUse` hooks that enforce the gate
also write the trace the eval graders read. That is why an eval can score *how* an agent
worked, not just whether the test went green.

```
tooling/scripts/harness/
  harness.mjs         entrypoint — preflight | eval | trace
  lib/                repo context, result shape, JSONL trace
  checks/             one file per deploy-safety check
  deploy/preflight.mjs the gate; writes a stamp keyed to the working tree
  hooks/              PreToolUse (gate + trace), PostToolUse (outcomes)
  eval/               tasks and their splits, checkout, runner, scoring
  test/               tests for the harness itself
```

## Deploy gate

```bash
pnpm harness:preflight
```

Runs every check and writes a stamp keyed to the exact tree (HEAD **plus** a hash of
`git status`, so any uncommitted edit invalidates it). The `PreToolUse` hook reads that
stamp; a `fail` denies the command, a `warn` escalates to the user, and anything neither
deploy- nor release-shaped is traced silently and allowed.

The hook **fails open**. If a check crashes, the tool call proceeds and the error goes to
the trace — a broken check must not be able to wedge a session.

| Check | What it catches |
|---|---|
| `lockfile-worktree` | A worktree install that pruned workspace importers from `pnpm-lock.yaml` — typically the gitignored `saas/` members, absent from a fresh worktree, so the install drops them silently, exit 0. Compares importers with the merge-base: one may leave only together with its member |
| `migration-order` | A drizzle migration sorting at or before main's latest. The migrator tracks a high-water mark, so such a migration is never applied and never reported |
| `rls-drift` | A change to the policies `saas/backend/schema` compiles to, with no migration SQL. The boot applies the rules but cannot create what a new one calls, so the table is left denying. Compares compiled policies at the merge-base and the working tree, so comments and respellings pass |
| `control-plane` | A deploy aimed at Cloud Run or Terraform, which do not serve `app.corabase.dev` (GKE does), and destructive `kubectl` verbs |
| `release-ci` | A release command (`gh workflow run publish.yml`, `npm`/`pnpm publish`, pushing a `v*` tag) while CI on the commit it would ship is red (blocks) or not yet green (asks). Reads the remote branch tip from GitHub, so it judges what the dispatch builds |

Add a check by dropping a module in `checks/` that exports `id`, `title`, and
`run(ctx, { command })` returning findings, then listing it in `deploy/preflight.mjs`.

## Eval harness

```bash
pnpm harness:eval -- --list                               # every task, by split
pnpm harness:eval -- --list --split selection
pnpm harness:eval -- --validate --repeat 3                # check the tasks; no agent, no cost
pnpm harness:eval -- --split selection --yes --json       # run an agent over one split
pnpm harness:eval -- --task dev-port-retry,build-audit-log --yes
```

**Running an agent is billed.** Every task is a full agent session, so nothing runs without
`--yes`; the prompt before it says how many tasks it would start. `--list` and `--validate`
never start one.

### Tasks

There are two kinds, in `eval/tasks-fixes.mjs` and `eval/tasks-builds.mjs`.

A **fix** task is a commit that fixed a bug **and** added the test proving it. The agent gets
the tree before the commit and a report of the symptom; the commit's test is the grader. The
`customize-*` tasks are the same thing for the admin's customization recipes.

A **build** task (`build-*`) asks for a piece of an application, starting from the project
`cora init` writes: a table with its rules, a function, a cron job, storage rules, an admin
screen. These exercise the published skills in `tooling/corabase-agent-skills/skills/`. The
grader boots the project on an in-process Postgres and talks to it over HTTP, or renders the
component. `eval/builds/<id>/` has what the project starts with beyond the template
(`start/`), the reference answer (`solution/`) and the test (`grader/`); `eval/builds/_kit/`
is the code the graders share.

### Splits

Each task is in one of three splits, and each split has the same mix of areas, difficulties
and kinds.

| Split | For |
|---|---|
| `train` | Reading transcripts, and rewriting an instruction file from what they show |
| `selection` | Choosing between rewrites |
| `test` | The number that is reported. Run it once, at the end, and never tune against it |

Tasks that teach the same lesson are marked `related` and share a split, so nothing learned
in `train` is asked again in `test`. `test/eval.test.mjs` holds the balance and the grouping.

### What the agent sees

The runner builds each task's directory outside the repository, as plain files in a new git
repository of one commit. The tree has no later commit, no reference solution, no grader and
no `eval/` directory, and its `@corabase/*` packages resolve to its own `packages/`, also from
the test runners (pnpm's `.bin` scripts point back at the checkout, so they are rewritten). The
grader is written in after the agent has finished, over whatever is there.

`AGENTS.md`, `.agent/workflows/` and, for a build task, the published skills are taken from
the working tree you run from and not from the task's commit. They are what is being
measured: edit one, run a split, and the score is that edit's.

The default agent runs with settings that record a trace and deny the web, GitHub, the
published packages and the checkout the task was cut from (`eval/agent-guard.mjs`). That
stops an agent wandering into the answer; it is not a sandbox. With your own `--agent`, put
`{settings}` where it takes a Claude Code settings file, or neither the guard nor the scores
that read the trace apply.

### Gates

A task is only scored if, right before the agent starts,

- its grader **passes** on the reference solution, or a later failure would prove nothing
  about the code, only that the environment or the command is wrong;
- its grader **fails** on the starting state, or an agent that does nothing would pass.

A task that misses either is reported `INVALID`. This is not theoretical: the first version
of this runner symlinked `node_modules` onto itself, pnpm died with `ELOOP`, and that read as
"the bug reproduced". `--validate` runs the two gates alone; with `--repeat 3` it runs each
grader three times on both sides and rejects one that disagrees with itself.

Verify commands start the test runner directly, never through `pnpm` (it reads workspace
state through the linked `node_modules`), and never use `--passWithNoTests` (a path matching
nothing must fail).

The runner uses one directory under `$TMPDIR/corabase-harness-eval`
(`CORABASE_HARNESS_EVAL_ROOT` moves it), one task at a time, removes it afterwards, and stops
when the disk has less than 12 GiB free. It works from a worktree; dependencies are linked
from the primary checkout, which needs to be installed.

### Adding a task

1. A fix: add its commit to `tasks-fixes.mjs`, with a prompt that describes the symptom as
   someone who met it would. If the test calls something the fix introduced, name it in the
   prompt, since the agent cannot see the test. If it checks how the fix was written and not
   what it does, choose another commit.
2. A build: add a directory to `eval/builds/` and an entry to `tasks-builds.mjs`. Everything
   the grader refers to by name has to be in the prompt.
3. Give it an `area`, a `difficulty` and a `split`; if it resembles another task, the same
   `related` name and split.
4. `pnpm harness:eval -- --validate --repeat 3 --task <id>`, then `pnpm test:harness`.

Build tasks run against the framework at `BUILD_BASE` in `tasks-builds.mjs`, but the skills
the agent reads are today's. A graded result does not notice when the two part: the gates
never read the skills. So when a change to the public API lands, and the skills with it, move
`BUILD_BASE` to a commit that has it, bring the solutions and graders along, and validate
again. Until then an agent is told names its tree does not have. (The 1.0 API lock renames
`entityViews` to `rowViews` and `EntityCustomViewParams` to `RowCustomViewParams`, which
`build-shipping-tab` turns on.)

### Scoring

Functional correctness gates the score: a task whose grader fails scores at most 40. The rest
is deducted from 100 for habits, read from the diff and the trace.

Deductions: `npm`/`yarn` (repo is pnpm-only), `git add -A` (clobbers concurrent sessions),
`pnpm install` in a worktree, one-off scripts left in the repo root, many edits outside the
fix's scope, a deploy the gate blocked, and, when a fix lands, never having run a test or
typecheck at all.

Editing or adding tests costs nothing. Changes to the test runner's configuration are undone
before grading and mentioned in the result.

### Running your own agent

```bash
pnpm harness:eval -- --split train --agent "claude -p --settings {settings} --permission-mode bypassPermissions {prompt}" --yes
```

`{prompt}` is replaced by the task and `{settings}` by the path of the settings file. The
default template bypasses permission prompts so runs are unattended, and leaves out your own
settings and connectors. `--keep` leaves the last task's directory for inspection.

## Tests

```bash
pnpm test:harness
```

Worth keeping green: the harness broke once in a way nothing could have caught at runtime.
`git rev-parse --path-format=absolute` is silently ignored by git < 2.31 — it echoes the
flag back and returns a relative path — which resolved the primary root to `.` and made
`isWorktree` false everywhere. The worktree checks did not fail; they stopped running.
