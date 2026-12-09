# The 2026 series, in a Fireship pace — the scripts the films read

The eleven films in `src/series/v2`, written for pace and directness. These are
the scripts in the films' own `SCRIPT` blocks, word for word: the source is the
film file, and this page follows it. "Use mine" in `pnpm live` changes a line in
both; after a hand edit to a film, change the line here too
(`pnpm lint:film --all` fails while a film says a line no voice-over doc has).

What stays fixed when a line is rewritten:

- **Line ids.** Every film times its cues off the hook's end and the close line
  (`toCorner`, `close`), so a rewritten line with the same id drops straight in.
  A scene's own cues name words (`useCue({ line, word })`): a word that goes
  takes its cue with it, in the same edit.
- **Claims.** Every claim was checked against the repository on 2026-12-05
  (each film's `Proof & Repo Sources` in `VOICEOVER-2026.md`). A new claim gets
  the same check before it is said.
- **Length.** 100 to 150 words a film; the intro runs about 200.
- **Lint.** Every script below passes the `lint:film` rules.

## What is taken from Fireship, and what is not

Taken: the structure and the pace. Open on the product or the failure, no
warm-up. Problem before solution. Fast lists of concrete capabilities. Limits
stated plainly, never announced as "the catch" (the lint bans it). Short
sentences between long ones. Close on a one-line verdict.

Not taken: the jokes. This is a serious product for people trusting it with
production data, so no gags, no sarcasm, no memes. A number beats an adjective.

---

## 00 · `intro`

```ts
const SCRIPT = lines([
    ["hook", "We're in the age of agents now. Building an app is easy, but knowing that the code is secure is really hard."],
    ["problem", "An agent ships a whole backend in an afternoon, and nobody checks that it's actually safe."],
    ["schema", "With Corabase we solve a few problems at once. Security comes first: it lives in Postgres, and every table has to say who can read it, so agents can't mess up your data."],
    ["panel", "Any project needs the same things: a database, auth and users, file storage, SDKs, and cron jobs. You get all of it, plus an admin panel: Corabase CMS for your team, Studio for developers, and every click obeys row-level security."],
    ["agents", "Agents use it just like people do: they get scoped keys, their writes wait for a human to approve, and the real admin table even opens inside Claude, where nothing saves until you confirm."],
    ["cloud", "We also run a cloud, on Hetzner in Falkenstein, Germany. We handle deploys, scaling and security, and whenever Corabase updates, we patch your services automatically. Right now it's in private beta, so request access."],
    ["mit", "And it's all MIT licensed. No lock-in, we hate that: use it however you want, and leave when you need to."],
    ["close", "Try it free at corabase dot dev."],
]);
```

## 01 · `claim`

```ts
const SCRIPT = lines([
    ["hook", "My coding agent just deployed a live backend, and I haven't created an account yet."],
    ["run", "One Corabase Cloud command spins up Postgres, pushes the schema, and puts the API on a real public address."],
    ["locked", "Until a human claims the project, mail ports remain shut, secrets stay hidden, and the whole stack deletes itself after seventy-two hours."],
    ["handover", "When the app works, my agent hands me a single-use link. I click it, and the backend moves into my org."],
    ["rotate", "Claiming revokes the agent's bootstrap token and rotates the service key, with one restart."],
    ["close", "Let agents build at full speed, then take the keys back. Corabase Cloud."],
]);
```

## 02 · `review-queue`

```ts
const SCRIPT = lines([
    ["hook", "Give a support agent write access to your orders table, and one bad prompt means four hundred accidental refunds."],
    ["stage", "With the Corabase review plugin, agents never hold write scopes. Their key can only propose changes."],
    ["hold", "Every insert, update, or delete lands in a staged table that regular users can't see."],
    ["diff", "Your ops team opens the admin panel, reads a cell-level diff of what the agent wants to change, and approves or rejects it. That step takes a signed-in person: an agent key gets a four-oh-three."],
    ["apply", "Approved edits run in one Postgres transaction, under the reviewer's own row-level security."],
    ["close", "Agents do the legwork, people make the call. Self-hosted Corabase or Corabase Cloud."],
]);
```

## 03 · `claude-panel`

```ts
const SCRIPT = lines([
    ["hook", "Internal dashboards: teams vibe-code dozens of them, and they break the next time somebody renames a column."],
    ["blind", "Meanwhile, AI assistants edit production rows blind, in plain text."],
    ["open", "Connect Corabase to Claude, ask for your data, and your real admin table opens inside the chat, with live search, filters, and forms."],
    ["app", "Need a custom view? Ask Claude to build an interactive app over those records and run it right there."],
    ["confirm", "Every edit, deploy, rollback, or cron trigger shows the exact plan first and waits for your click. And it all runs signed in as you, with only the access you already have."],
    ["close", "Use it on Corabase Cloud from a laptop or a phone, or link any self-hosted server with one command."],
]);
```

## 04 · `db-branch`

```ts
const SCRIPT = lines([
    ["hook", "Before an agent runs a risky migration or backfills ten thousand rows, clone the database."],
    ["clone", "One CLI command makes a full copy, with every table, index, row, and security policy. On a small database it takes under a second."],
    ["how", "It doesn't copy records one by one. Corabase evicts its idle connections, and Postgres clones the files on disk through native templates."],
    ["wild", "Point your coding agent at that copy and let it work. Production never sees it."],
    ["merge", "Then read the diff in the terminal: every table, and how many rows the branch changed. Merge writes back exactly what you saw, and if production moved in the meantime, it refuses."],
    ["close", "Database branches on the Postgres you already run, with no proprietary vendor in between."],
]);
```

## 05 · `time-machine`

```ts
const SCRIPT = lines([
    ["hook", "Sooner or later, an agent script with a bad filter overwrites the wrong customer records. What matters is whether you can undo it."],
    ["on", "In Corabase, history is one flag on a table. From then on, every create, update, and delete records what changed, who did it, and what was there before."],
    ["privacy", "Reading that audit trail runs the same policy that protects the row, and never leaks columns from related tables."],
    ["cli", "Open a terminal, pull the timeline for the broken order, and compare every version."],
    ["revert", "One revert command writes the earlier values back through the API, with hooks and permissions intact."],
    ["close", "Mistakes happen faster with agents. Ship a backend with undo built in."],
]);
```

## 06 · `rls-simulate`

```ts
const SCRIPT = lines([
    ["hook", "Almost nobody tests row-level security across five roles and fifteen tables, because doing it by hand takes days."],
    ["guess", "So teams eyeball the SQL, push to production, and hope one buyer can't read someone else's invoices."],
    ["sim", "With Corabase, run the simulator from the terminal, or switch on Simulate Access in the admin panel."],
    ["matrix", "Pick any person, role, or scoped agent key, and see, across every table, what Postgres serves and what comes back forbidden."],
    ["loop", "Before you deploy, the verifier also catches policies that reference each other in a loop. In production, that fails every query with infinite recursion."],
    ["close", "Stop guessing what your rules allow. Prove it before launch."],
]);
```

## 07 · `leave-supabase`

```ts
const SCRIPT = lines([
    ["hook", "Move off Supabase by hand, and the first migration fails on proprietary auth functions before a single table loads."],
    ["why", "Your schema is tangled up with custom Postgres roles, UUID user links, and service-role shortcuts."],
    ["cmd", "Point the Corabase schema introspector at your Supabase connection string. It takes one flag."],
    ["translate", "It moves user defaults onto the server, turns authenticated and anon rules into clean policies, and drops the service-role backdoors."],
    ["honest", "Triggers, custom SQL functions, and check constraints aren't translated. They're saved as a draft file: fix the auth references, then run it on Corabase Cloud."],
    ["close", "Every user ID carries over, the stack is yours, and lock-in stays behind."],
]);
```

## 08 · `safe-previews`

```ts
const SCRIPT = lines([
    ["hook", "When three coding agents open backend pull requests before lunch, one shared staging server stops being safe."],
    ["deploy", "On Corabase Cloud, pass a preview name when you deploy, and that build gets its own live address."],
    ["isolated", "Each preview boots in an isolated pod, on an empty database, with a separate service key. Three run per project, and each expires a week after its last deploy."],
    ["why", "Production tables stay untouched, live security policies never get overwritten, and scheduled jobs can't fire against real users."],
    ["guard", "The preview call is its own route on purpose: an older control plane answers four-oh-four, instead of quietly deploying your build for real."],
    ["close", "Every agent branch gets a backend of its own, and production stays out of it. Corabase Cloud."],
]);
```

## 09 · `one-cli`

```ts
const SCRIPT = lines([
    ["hook", "Agents are fast in a terminal, until a piped script misreads a flag and deletes production."],
    ["reach", "The Corabase CLI drives your whole running app: query rows as JSON or CSV, tail logs, trigger crons, upload files, or run SQL."],
    ["proxy", "Target a Cloud project by slug, and requests go through the console's proxy, so the service key never reaches your machine."],
    ["guard", "Run a destructive command with no terminal attached, and it stops with confirmation required. A script has to pass yes on purpose."],
    ["token", "For CI and background bots, mint a ninety-day token scoped to deploys and logs. It can't create other tokens, or restore a backup over a live database."],
    ["close", "One CLI, for humans at a keyboard and agents in a shell."],
]);
```

## 10 · `honest-cloud`

```ts
const SCRIPT = lines([
    ["hook", "Two habits in cloud pricing need to end: charging per seat for an admin panel, and selling reserved compute on a database that can't reserve anything."],
    ["physics", "Postgres has no per-database CPU quota, so a shared cluster can't guarantee you anything. On Corabase Cloud, every project gets a dedicated Postgres instance."],
    ["dials", "Size the app, the database, and its disk with dials, read the itemized price, and invite fifty teammates to Corabase CMS at no extra cost."],
    ["signin", "Owners click Open CMS in the console and land in their panel already signed in. No bootstrap password."],
    ["region", "Put an app in Germany and an external Postgres in Belgium, and the form warns you up front: slower queries, and egress billed on both sides."],
    ["close", "Cloud runs the same MIT image you can pull yourself, so leaving is a database dump and docker compose. It's in private beta: request access at corabase dot dev."],
]);
```
