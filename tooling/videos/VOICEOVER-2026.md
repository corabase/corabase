# Corabase & Corabase Cloud (2026 Series) — Agent Build Spec & Voice-Over Scripts

Ten short films built for **2026**, where coding agents write the app before lunch, runtime agents touch production data all day, and teams choose **Corabase** (MIT open source) and **Corabase Cloud** (private beta, opened in batches) so neither agents nor cloud vendors wreck production.

None of these ten films repeat the old boilerplate-era explainers ("look, TypeScript autocomplete!", "look, `init` creates a folder!", "look, a function is a file!"). Every film starts from an acute 2026 failure mode and proves the answer with **real, shipped capabilities in this monorepo**.

---

## Instructions for the Coding Agent Building These Films

Read these files in `tooling/videos` before writing any scene code:

1. **`src/series/kit.tsx`** — `FilmSpec`, `SceneSpec`, `PRESENTER` (`wide` 1920×1080 and `tall` 1080×1920 from a single take), `Headline`, `Label`, `At`, `useBody`, `useStage`, `useCue`, `checkFilm`, `endCommand`.
2. **`src/series/films/03-agents.tsx` & `04-own.tsx` & `10-existing.tsx`** — reference patterns for `lines([...])`, `Frame`, `Code`, `Terminal`, `CHROMA`, `SURFACE`, `INK`, `FONT`, `ramp`, `ENTER`.
3. **`src/live/words.ts` & `src/live/follow.ts`** — how the live teleprompter (`pnpm live`) tracks spoken words. Do **not** alter the `SCRIPT` strings below without re-running `pnpm lint:film <id>`: every script below has already been verified clean against `banned`, `repeat-word` (within 12 words), `repeat-run` (3-word runs), and `same-start` (two-word sentence openings), with zero CLI punctuation (`--flags`) inside spoken words.
4. **Product & naming rules (`docs/PRODUCT.md`, `website/SITE-STORY.md`):**
   - Product names: **Corabase Backend**, **Corabase CMS**, **Corabase Studio**; together CMS + Studio are **the admin panel** (lowercase). Never call the panel "optional" or a "separate product".
   - **Corabase Cloud** is in **private beta** (live today with real tenants, opened in batches, priced per resource, requested at `corabase.dev/pricing` — never presented as self-serve GA or per-seat).
   - **No TypeScript `any` and no structural casts.**
   - **Every command, JSON payload, log line, and code snippet on screen must match the repo sources listed under `Proof & Repo Sources` for each film.** Never invent flags or output lines.

### Where to put the code

- Write each film in `tooling/videos/src/series/films/` (either replacing the 10 entries in `src/series/index.ts` or registering a new `SERIES_2026` array in `src/series/index.ts` + `src/Root.tsx` + `scripts/lint-film.ts` + `scripts/audit-film.ts` — keep `?film=<id>` working in `pnpm live`).
- In `tall` (9:16), nothing readable may go below `y = 1560` or right of `x = 960`, and every `<Headline>` must wrap to **at most 2 lines** (~30 chars/line in tall) with **at most 3 distinct display headline font sizes** across the film.
- At every scene cut, keep visual presence across the transition (`audit:film`'s `bare-ground` check fails if a cut frame drops below brightness threshold).

### Mandatory verification gates before finishing

Run all three from `tooling/videos` for every film `<id>`:

```bash
pnpm lint:film <id>      # 0 errors on banned, repeat-word, repeat-run, same-start
pnpm audit:film <id>     # renders simulated read at 155 wpm in wide + tall; checks bare-ground, headlines ≤3 sizes, wrap ≤2 lines
pnpm typecheck           # zero TypeScript errors
```

Then inspect `tooling/videos/out/audit/<id>/wide/sheet.png`, `wide/cuts.png`, `tall/sheet.png`, and `tall/cuts.png` directly to verify zero text clipping, overlap, or cramped layouts.

---

## Release Order Overview

| # | `id` | Episode Title | Core Capability | Product Focus | `endCommand` |
|---|---|---|---|---|---|
| 01 | `claim` | Zero-Account Agent Provisioning | `cora cloud init --claim` + one-click claim & key rotation | Corabase Cloud | `"cora cloud init --claim"` |
| 02 | `review-queue` | Agents Propose, Humans Approve | `@corabase/plugin-review` (`cora.staged_changes` + cell diff) | Corabase + Cloud | `"pnpm add @corabase/plugin-review"` |
| 03 | `claude-panel` | Your Admin Panel Inside Claude | `https://app.corabase.dev/mcp` + `@corabase/mcp-apps` (`show_table`, `show_app`) | Cloud + OSS | `"cora cloud connect <url>"` |
| 04 | `db-branch` | Sub-Second Database Branches | `cora db branch create`, `diff`, `merge` (`CREATE DATABASE … TEMPLATE`) | Corabase CLI | `"cora db branch create experiment"` |
| 05 | `time-machine` | Built-In Row Undo | `history: true` + `cora data history` & `cora data revert` | Corabase + Cloud | `"cora data revert orders <id> <historyId>"` |
| 06 | `rls-simulate` | Prove Permissions Before Prod | `cora rls simulate` + `<Corabase simulateAccess>` + `rls-policy-recursion` | Corabase Studio + CLI | `"cora rls simulate"` |
| 07 | `leave-supabase` | One-Command Supabase Escape | `cora schema introspect --from supabase` + `cora cloud db query` | Corabase + Cloud | `"cora schema introspect --from supabase"` |
| 08 | `safe-previews` | Agent Previews That Cannot Touch Prod | `cora cloud deploy --preview-name` (isolated pod + empty Postgres) | Corabase Cloud | `"cora cloud deploy --preview"` |
| 09 | `one-cli` | One Agent-Safe CLI for Everything | `cora data/logs/cron/storage` + `--project` Studio proxy + `--can` tokens | Corabase CLI + Cloud | `"pnpm dlx @corabase/cli init"` |
| 10 | `honest-cloud` | Billed for Physics, Fireable Before Lunch | Resource dials, dedicated Postgres, `Open CMS` SSO, region warning, dump + `docker compose` exit | Corabase Cloud + OSS | `null` *(corabase.dev · Request beta access)* |

---

## 01 · Zero-Account Agent Provisioning — `claim`

- **Accent:** `CHROMA.cyan` (with `CHROMA.coral` on the revoked agent key)
- **`endCommand`:** `"cora cloud init --claim"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (104 words · lint-verified)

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

### Visual Device & Scenes

- **`run`:** Terminal running `cora cloud init --claim` (or MCP `corabase_cloud_provision`). Prints the live `https://<slug>.corabase.net` URL, the admin panel URL, and the one-time **claim URL** + `72h` countdown badge.
- **`locked`:** Three security pills locking down the unclaimed sandbox: `SMTP 465 / 587 / 993 CLOSED`, `ENV & DB SECRETS REDACTED`, `EXPIRES IN 72:00:00`.
- **`handover`:** Browser card clicking the claim URL → moves project from `unclaimed` into `Organization: Acme` (`billing: active`, expiry removed from `CORABASE_API_TOKEN`).
- **`rotate`:** Key rotation diagram: agent's bootstrap control-plane token flashes `REVOKED`, `CORABASE_SERVICE_KEY` rotates to a fresh key, pod restarts cleanly (`1 restart · old agent key dead`).

### Proof & Repo Sources

- Read `website/src/content/docs/docs/deployment/cloud-agents.md` (§ *A backend with no account*, lines 104–189) for every exact behavior:
  - Command: `cora cloud init --claim` (and `cora cloud claim --open`, MCP tool `corabase_cloud_provision`).
  - Unclaimed restrictions: outbound ports `80` and `443` only (mail ports `465`, `587`, `993` closed until claimed); token cannot read env var values, `CORABASE_SERVICE_KEY`, or DB password, and cannot run `db connect` or previews; deleted after 72 hours if unclaimed; pre-claim usage is not billed to claimer.
  - Handover: claiming revokes the agent's bootstrap token, replaces `CORABASE_SERVICE_KEY` and restarts the app once (`cora cloud app-key rotate` also rotates `CORABASE_API_TOKEN`).

---

## 02 · Agents Propose, Humans Approve — `review-queue`

- **Accent:** `#F59E0B` (amber for staged proposals, `#34D399` emerald on approve)
- **`endCommand`:** `"pnpm add @corabase/plugin-review"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (111 words · lint-verified)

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

### Visual Device & Scenes

- **`stage`:** Split credential card: `data:write:orders` crossed out in coral; `functions:invoke:review` lit up, alongside the 4-line `ReviewConfig` from `packages/plugin-review/README.md`.
- **`hold`:** Flow diagram: `support-agent (rk_live_…)` sends an update (`status: "paid" → "refunded"`) → routed into `cora.staged_changes` while live `public.orders` stays untouched.
- **`diff`:** Corabase CMS Review Queue row showing the actor badge, operation (`UPDATE`), struck-through old value vs. proposed value (`diffStagedChange`), and the **Approve** button.
- **`apply`:** Single transaction box: `BEGIN → SET LOCAL role cora_user (ops reviewer) → UPDATE orders → mark staged_changes approved → COMMIT`.

### Proof & Repo Sources

- Read `packages/plugin-review/README.md` and `packages/plugin-review/src/`:
  - Exports: `ReviewConfig`, `reviewRls()`, `diffStagedChange()` from `@corabase/plugin-review/config`; `reviewFunction()` from `@corabase/plugin-review/server`; `useReviewPlugin()` from `@corabase/plugin-review`.
  - Modes: `mode: "staged-table"` (writes to `cora.staged_changes`, out of end-user role's reach) and `mode: "state-field"`.
  - Key scope pattern: `functions:invoke:review` with **no** `data:write`.

---

## 03 · Your Admin Panel Inside Claude — `claude-panel`

- **Accent:** `CHROMA.violet` (or `CHROMA.cyan` on dark ground)
- **`endCommand`:** `"cora cloud connect <url>"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (120 words · lint-verified)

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

### Visual Device & Scenes

- **`blind`:** Left side shows raw JSON text mutation hazard vs. clean connector URL `https://app.corabase.dev/mcp` (`OAuth 2.1 · your Corabase account`).
- **`open`:** Use the real screenshot assets in `docs/claude-directory/screenshots/1-table.png` (or faithfully render `show_table` / `show_record` MCP App frame inside a conversation card, with search, filter chips, switches, and paging).
- **`app`:** `show_app` tool badge rendering a live custom React micro-app preloaded with the table's first page.
- **`confirm`:** Two-step confirmation card (`docs/claude-directory/screenshots/2-edit-plan.png` / `write`, `deploy`, `env`, `cron` annotated `destructiveHint: true` → Plan preview → **Confirm & Save** button, plus badge `Acts as you · RLS enforced · no service key`).

### Proof & Repo Sources

- Read `docs/claude-directory/SUBMISSION.md`, `docs/hosted-mcp-connector.md`, `website/dist/ai.md`, and `packages/mcp-apps/`:
  - Connector URL: `https://app.corabase.dev/mcp`.
  - Tools: `projects`, `project_status`, `logs`, `schema`, `query`, `show_table`, `show_record`, `show_app`, `write`, `deploy`, `env`, `cron`.
  - Self-hosted bridge command: `cora cloud connect <url>`.

---

## 04 · Sub-Second Database Branches — `db-branch`

- **Accent:** `#34D399` (emerald branch line splitting and merging cleanly)
- **`endCommand`:** `"cora db branch create experiment"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (122 words · lint-verified)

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

### Visual Device & Scenes

- **Persistent `layer` (git-style database graph):** Main trunk (`shop`) splits into `rb_agent_backfill` and merges verified rows back at the end.
- **`clone`:** Terminal running `cora db branch create agent_backfill` → `< 1s` clone with counts (`tables · indexes · rows · RLS policies`).
- **`how`:** SQL callout `CREATE DATABASE "rb_agent_backfill" TEMPLATE "shop";` + `DatabasePoolManager` evicting idle connections first.
- **`wild`:** Agent terminal hammering mutations on `rb_agent_backfill` while `production` flatlines at `0 writes`.
- **`merge`:** Terminal running `cora db branch diff agent_backfill` followed by `cora db branch merge agent_backfill` (matching diff fingerprint).

### Proof & Repo Sources

- Read `website/src/content/docs/docs/backend/branching.md` and `CHANGELOG.md` (`0.32.0`: `cora db branch merge <name>`):
  - SQL mechanism: `CREATE DATABASE "rb_<name>" TEMPLATE "<source>";` after `DatabasePoolManager` evicts idle pools (`--force` handles external sessions via `ALTER DATABASE … ALLOW_CONNECTIONS false` + advisory lock).
  - Commands: `cora db branch create`, `cora db branch diff`, `cora db branch merge <name>` (`--on-conflict`, `--skip-blocked`), plus MCP tools `corabase_db_branch_create` and `corabase_db_branch_diff`.

---

## 05 · Built-In Row Undo — `time-machine`

- **Accent:** `CHROMA.cyan` (`CHROMA.coral` for the bad agent wipe, `#34D399` on revert)
- **`endCommand`:** `"cora data revert orders <id> <historyId>"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (112 words · lint-verified)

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

### Visual Device & Scenes

- **`on`:** `defineTable("orders", { …, history: true })` (and badge `Managed runtime: CORABASE_HISTORY=true by default`) feeding `cora.entity_history` (`action`, `changed_fields`, `previous_values`, `values`, `updated_by`).
- **`privacy`:** Foreign-key shield: `customer_id` stored as plain key only — no embedded related row values leaked across policies.
- **`cli`:** Terminal running `cora data history orders ord_8841` printing the timeline table (v3 `update` by `rk_live_agent` corrupting `total` vs. v2 clean state).
- **`revert`:** Terminal running `cora data revert orders ord_8841 <entry-id>` → live record snaps back to v2 values through REST + RLS.

### Proof & Repo Sources

- Read `website/src/content/docs/docs/backend/history.md` and `CHANGELOG.md` (`0.32.0` `cora data`):
  - Managed runtime default: `CORABASE_HISTORY=true` (90-day retention default).
  - Table: `cora.entity_history` (`table_name`, `values`, `previous_values`, `changed_fields`, `action`, `updated_by`, `updated_at`; `belongsTo` kept as FK only, never embedding related rows).
  - CLI commands: `cora data history` and `cora data revert` (`packages/cli`).

---

## 06 · Prove Permissions Before Prod — `rls-simulate`

- **Accent:** `CHROMA.cyan` (matrix cells in `#34D399` allowed / `CHROMA.coral` denied)
- **`endCommand`:** `"cora rls simulate"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (107 words · lint-verified)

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

### Visual Device & Scenes

- **`guess`:** Wall of raw `CREATE POLICY` SQL with a subtle cross-tenant leak (`invoices` exposed).
- **`sim`:** Terminal running `cora rls options` & `cora rls simulate` alongside Studio's `<Corabase simulateAccess>` identity switcher.
- **`matrix`:** Permission grid: rows = `orders`, `invoices`, `users`, `audit_logs`; columns = `anonymous`, `buyer (alice)`, `support`, `rk_live_bot`. Instant visual readout of row counts vs. `FORBIDDEN / 0 rows`.
- **`loop`:** `cora verify` catching `rls-policy-recursion` (`42P17 infinite recursion detected in policy` between `projects` ↔ `members`) with the exact remedy (`move the read into a SECURITY DEFINER function`).

### Proof & Repo Sources

- Read `CHANGELOG.md` (`0.32.0`: `cora rls simulate`, `cora rls options`, `rls-policy-recursion` / `findPolicyRecursion` in `@corabase/rls-check`; `0.34.1`: `<Corabase simulateAccess>` and `client.simulate()`) and `packages/studio/src/components/RLSEditor/RLSEditor.tsx`.

---

## 07 · One-Command Supabase Escape — `leave-supabase`

- **Accent:** `#34D399` (clean translation table from Supabase SQL → Corabase TypeScript)
- **`endCommand`:** `"cora schema introspect --from supabase"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (109 words · lint-verified)

```ts
const SCRIPT = lines([
    ["hook", "Move off Supabase by hand, and the first migration fails on proprietary auth functions before a single table loads."],
    ["why", "Your schema is tangled up with custom Postgres roles, UUID user links, and service-role shortcuts."],
    ["cmd", "Point the Corabase schema introspector at your Supabase connection string. It takes one flag."],
    ["translate", "It moves user defaults onto the server, turns authenticated and anon rules into clean policies, and drops the service-role backdoors."],
    ["honest", "Here's the catch: triggers, custom SQL functions, and check constraints aren't translated. They're saved as a draft file: fix the auth references, then run it on Corabase Cloud."],
    ["close", "Every user ID carries over, the stack is yours, and lock-in stays behind."],
]);
```

### Visual Device & Scenes

- **`why`:** Red Postgres error banner: `ERROR: schema "auth" does not exist` on `default auth.uid()` + `TO authenticated` + `references auth.users(id)`.
- **`cmd`:** Terminal: `cora schema introspect --database-url "$SUPABASE_DB_URL" --from supabase`.
- **`translate`:** Animated 2-column translation board (verbatim from `migrate-from-supabase.md`):
  - `owner_id uuid default auth.uid()` → `col.text().onCreateUser().userId()`
  - `auth.uid()` in policy → `cora.uid()`
  - `TO authenticated` / `TO anon` → signed-in / signed-out condition
  - `TO service_role` only → dropped
- **`honest`:** Terminal "Not carried over" summary writing `backend/sql/introspected-left-behind.sql`, then pushing it with zero local `psql` via `cora cloud db query --file backend/sql/introspected-left-behind.sql`.

### Proof & Repo Sources

- Read `website/src/content/docs/docs/recipes/migrate-from-supabase.md` and `CHANGELOG.md` (`0.34.0`: `cora schema introspect --from supabase` and `cora cloud db query --file`). Every single conversion rule on screen must match lines 31–47 and 68 of `migrate-from-supabase.md`.

---

## 08 · Agent Previews That Cannot Touch Prod — `safe-previews`

- **Accent:** `CHROMA.cyan` (`#34D399` isolated pods, `CHROMA.coral` hard wall protecting production)
- **`endCommand`:** `"cora cloud deploy --preview"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (122 words · lint-verified)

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

### Visual Device & Scenes

- **`deploy`:** Terminal running `cora cloud deploy --preview-name new-quiz` → live check green at `https://songbuzz--new-quiz.corabase.net` (`production: unchanged`).
- **`isolated`:** Architecture split: `Production` (`songbuzz.corabase.net` + prod CNPG DB + prod `CORABASE_SERVICE_KEY`) separated by a solid wall from three live agent previews (`--new-quiz`, `--billing-v2`, `--rls-fix`), each with its own pod, empty DB, and preview key (`cora cloud service-key --preview new-quiz`).
- **`why`:** Three hazard icons blocked at the wall: `CORABASE_MIGRATE_ON_BOOT`, `ensureCollectionPolicies`, `cron workers`.
- **`guard`:** Route callout: `POST /api/functions/previews/<projectId>` → older server returns `404 previews_unavailable` ("deploys nothing") instead of ignoring an unknown flag on `/deploy` and overwriting prod.

### Proof & Repo Sources

- Read `docs/preview-deployments.md` (lines 18–75) and `CHANGELOG.md` (`0.32.0`: `cora cloud service-key --preview <name>`).

---

## 09 · One Agent-Safe CLI for Everything — `one-cli`

- **Accent:** `#F59E0B` (terminal amber / `CHROMA.coral` on `confirmation_required` guard)
- **`endCommand`:** `"pnpm dlx @corabase/cli init"`
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (121 words · lint-verified)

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

### Visual Device & Scenes

- **`reach`:** Rapid command cascade inside one clean terminal:
  - `cora data query orders --where 'status == "open"' --format csv --cloud`
  - `cora logs -f --level error --project shop`
  - `cora storage cp ./banner.webp :media/banner.webp --cloud`
  - `cora cloud db query "select count(*) from orders" --project shop`
- **`proxy`:** Diagram: `CLI (--project shop)` → `Console Studio Proxy` → `App Runtime` (`CORABASE_SERVICE_KEY stays on control plane · 0 secrets in CLI memory`).
- **`guard`:** Agent script runs `cora data delete orders --where 'status == "draft"' --json` → blocked immediately with `{ "error": "confirmation_required" }` because `--yes` was omitted.
- **`token`:** `cora cloud tokens create --project shop --can deploy,logs --expires-in 90` showing capability chips (`deploy ✓`, `logs ✓`, `tokens create ✗`, `db restore ✗`).

### Proof & Repo Sources

- Read `CHANGELOG.md` (`0.32.0` lines 110–145 & `0.34.0` line 49 `cora cloud db query`) and `website/src/content/docs/docs/deployment/cloud-agents.md` (lines 19–100).

---

## 10 · Billed for Physics, Fireable Before Lunch — `honest-cloud`

- **Accent:** `CHROMA.coral` (`#34D399` on zero-seat CMS and the exit)
- **`endCommand`:** `null` *(end card shows `corabase.dev` — Corabase Cloud is private beta by request)*
- **`toCorner`:** `{ line: "hook", end: true, plus: 2 }`
- **`close`:** `{ line: "close", plus: -2 }`

### Spoken Script (148 words · lint-verified)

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

### Visual Device & Scenes

- **`physics`:** Left card (`Shared Postgres "Reserved" Tier` crossed out: `PostgreSQL has no per-database CPU/RAM quota`) vs. right card (`Corabase Cloud: Dedicated CNPG Instance per project, or BYODB`).
- **`dials`:** The Corabase Cloud create-project resource dials (`App` · `Database (10 GiB+)` · `Storage`) with live itemized monthly figure + badge `50 CMS seats → +€0.00`.
- **`signin`:** Corabase Cloud project header showing the **Open CMS** button → mints 1-minute single-use token → lands straight inside Corabase CMS signed in as `admin`.
- **`region`:** Placement warning callout (`App: Falkenstein · DB: Belgium` → `crossBoundaryWarning`: *"Every query will cross the public internet… expect tens of milliseconds per round trip and egress billed on both sides"*).
- **`close`:** presenter grows back beside `cora cloud db backup download` (a plain dump) + `docker compose` with the same MIT image, which the film does not name (`cora eject` is the managed-to-custom runtime switch, not how a project leaves Cloud) + `Private beta · Request access at corabase.dev`.

### Proof & Repo Sources

- Read `saas/OFFERING.md` (lines 10–69), `saas` commit `2c1b0b3` (`the create form sizes a project with dials and itemises its price`) & `d913586` (`10 GiB` default), `CHANGELOG.md` (`0.34.0` line 44: `Open CMS` / `Continue with Corabase Cloud` via `POST /api/auth/platform-signin`), `website/src/i18n/en.ts` (`cloud.status`, `pricing.cloud.*`), and `website/src/content/docs/docs/deployment/cloud.md` ("Self-hosting instead").

---

## Recording Notes for Francesco (`pnpm live`)

- Because every script above avoids spoken CLI punctuation (`--flags` appear only in the `<Terminal>` windows, never in the spoken line), Chrome's recognizer in `pnpm live` will track your voice smoothly without stalling.
- If a phrase feels different in your mouth while rehearsing (`http://localhost:3500/?film=<id>` → **Rehearse** mode), click **Use mine** to write your phrasing back in, then run `pnpm lint:film <id>` once so no accidental word-repeat sneaks in.
