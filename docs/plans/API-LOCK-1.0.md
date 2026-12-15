# Corabase 1.0 API lock: implementation spec

Dec 14, 2026 · @Francesco Gatti

> Exported on 14 December 2026 from the Claude Doc, which is the live copy: https://claude.ai/artifact/8zxAQpaMyaEGgr7CTCiL8M

## Goal

Lock Corabase's public API for 1.0. The result is a few hundred frozen names and wire shapes, each guarded so that removing one fails CI, and proven on our own and client apps before 1.0 is cut.

The work is done when:

- `docs/compatibility.md` says, for every package, whether 1.0 freezes it, marks it experimental or keeps it internal.
- No code writes a pre-rename name any more. Old names are still read, with a warning.
- The client SDK says which version is calling, in an `x-corabase-client` header.
- The 147 deprecated `Rebase*` aliases and the dead exports are gone, and the barrels export only the frozen surface.
- The ten shape decisions below are built.
- Every baseline in `contracts/surfaces/` except `deprecated` is enforced, so a removal fails CI. `deprecated` is empty and stays empty.
- A release candidate runs our own apps and the client apps with nothing broken.

Work packages 1 to 3 should be released before Cloud self-serve opens, planned for the week after 14 December 2026. Once outside users store data, every old name they write has to be read forever. If a WP2 row cannot be switched safely by then, it stays "reads both, writes old" and switches later: an old name written a few weeks longer costs less than a broken upload or a sign-out. Tell Francesco which rows slipped. The rest ships in 0.x minors.

Cutting the release candidate and 1.0 is Francesco's call, as is every publish, tag and deploy.

## Where things stand

The audit is done and the measuring is on main; no cuts or renames have started. Read the [Corabase 1.0 API lock audit](https://claude.ai/artifact/DB5sw4M6HHH8TVn4LmCzCU) first: it has the numbers, the core to freeze and the reasoning behind each decision below. It was measured on main at `7111c3d3b8`.

Already on main:

- `7e1b06547f` adds a baseline for every public surface the export gate did not cover. These are seven files in `contracts/surfaces/` (http, wire, cli, config, env, deprecated, exports), checked by `pnpm check:surfaces` and `pnpm check:surfaces:exports`. They are in report mode: CI warns on a change and stays green.
- The same commit points the export gate's must-have member at `corabase` instead of `rebase`, in `tooling/scripts/api-surface.mjs`.

Nobody outside the team builds on Corabase yet. Every removal is cheap until Cloud self-serve opens, and expensive after 1.0.

Line numbers in this spec are from main at `0fdf4a63e9`.

## Decisions

Francesco agreed all ten answers on 14 December 2026. Before starting a work package, check that every decision it depends on reads Agreed. Francesco sets the status: Agreed, or Changed with the new answer written into the row.

| # | Decision | Answer | Needed by | Status |
| --- | --- | --- | --- | --- |
| 1 | What each package promises | Freeze a curated set. Experimental: firebase, the plugins, the admin-plane SDK and `cora cloud`. Internal, with no import-level promise: types, cms-types, common, utils, codegen, inference, forms, and the JS APIs of cli and mcp. The release script versions every package together, so all still become 1.0.0. | WP1 | Agreed |
| 2 | Pre-rename names | Stop writing old names now. Keep reading them through 1.x, with a warning. Remove the code aliases at 1.0. | WP2, WP4 | Agreed |
| 3 | Error envelope | One envelope everywhere except the RFC-shaped OAuth routes listed in WP6. Split `SCHEMA_DRIFT` into two codes and document `cause`. | WP6 | Agreed |
| 4 | List and paging shape | `{data, meta}` for every frozen list, storage included. `/api/admin/*` stays outside the promise and keeps its shapes. | WP6 | Agreed |
| 5 | Query grammar | camelCase. Add camelCase aliases for the snake\_case names (`vector_search`, `on_conflict`) now; keep one sort and one search spelling. | WP6 | Agreed |
| 6 | Hono and zod in public signatures | Name both as pinned contracts: a new major of either is a Corabase major. Do not wrap them. Make the drizzle auth tables internal. | WP1, WP4 | Agreed |
| 7 | One way to put a component in a place | Typed slots (`collection.empty-state`) with typed props per slot name. One `FieldProps`. | WP6 | Agreed |
| 8 | Admin naming | Row: the SDK (`Row<M>`), the schema (`InferRow`) and the hooks (`useRows`) already say it. Rename the 63 admin export names that say Entity and the 9 that say Record. Old names stay as deprecated declarations for one minor. | WP6 | Agreed |
| 9 | Root and `/functions` disagree | One implementation of `requireScope`, `hasScope` and the scopes reader, in `/functions`, re-exported by the root. `requireAuth` and `requireAdmin` keep verifying tokens at the root until Francesco agrees a merged design. Add `defineCron` to `/functions`. | WP5 | Agreed |
| 10 | API version marker | The SDK sends `x-corabase-client: js/<version>` on every request. Keep `/api/v1` possible as an alias of `apiPath`. | WP3 | Agreed |

## Work packages

Do the eight packages in order; 1 to 3 land before Cloud self-serve opens. Commit each change with the baseline diff it causes (`pnpm write:surfaces`), so every cut shows as a removed line.

### WP1: Write the promise

Needs decisions 1 and 6.

- Add a section to `docs/compatibility.md` that lists every package as frozen, experimental or internal, and names Hono and zod as pinned contracts.
- List the frozen names, starting from the audit's "core to freeze" table.
- Fix what is stale in the same file:
  - The readiness table (line 37) was last revised on 14 September 2026, against 0.21.0. Revise it against the current release.
  - Line 55 calls the REST wire contract "versioned and gated"; line 385 says it has no gate. It now has a report-mode baseline: say that.
  - Line 368 says `contracts/server.api.txt` has six sections; it has eight.
  - Line 124 (Contract 1, "CLI at build") claims a check that only Cloud intake runs. Correct the text here; adding the check is a separate change, if Francesco wants it.
  - Line 368 also says "the five packages … plus the `/functions` entry point"; the gate covers three subpaths.
  - Lines 379-382 ("No deprecation or support window"): replace with this spec's two-release rule.
  - Lines 387-389 (CLI flags): they now have a report-mode baseline.
  - Line 126 says the runtime contract is "exact match, both directions", while the runtime adapts to older bundles. Ask Francesco which one stands.

Done when `pnpm verify:docs:strict` passes and Francesco has read the new section and set decision 1 to Agreed.

### WP2: Stop writing old names

Needs decision 2. Every old name below keeps being read, with a warning logged once per process.

| Old name | Written at | Change |
| --- | --- | --- |
| `rebase-storage:` in stored file references | `STORAGE_REFERENCE_SCHEME` in `packages/types/src/controllers/storage-references.ts:30`, exported from `packages/client/src/index.ts:83` | Write `corabase-storage:` only once every deployed reader is on 0.42.0 or later, the first release that reads both: fleet runtimes, each client project's admin panel and site, and anything that runs an orphan scan. An older scan counts a `corabase-storage:` object as an orphan. Francesco confirms the versions. Stored rows keep the old scheme, so readers never drop it. |
| `x-rebase-*` request headers | `packages/types/src/types/auth_adapter.ts:211-250` sends both spellings; `x-rebase-schema` at `packages/types/src/types/project_manifest.ts:1653`, sent by `packages/client/src/transport.ts` | Send only `x-corabase-*`. The server keeps reading both (`packages/server/src/auth/identity-headers.ts`). |
| `X-Rebase-Simulated-Context` and `Rebase-Upload-Result` response headers | Set in `packages/server/src/storage/tus-handler.ts` (`UPLOAD_RESULT_HEADER`, `LEGACY_UPLOAD_RESULT_HEADER`) and `packages/server/src/auth/simulation.ts:374`; exposed in `packages/server/src/boot/env.ts:660-666` and the eject template `packages/cli/templates/eject/backend/src/index.ts:119-121` | Stop setting and exposing the old names only once no deployed frontend was built with an SDK older than 0.39. Francesco confirms. The client fallback stays (`packages/common/src/util/resumable-upload.ts:49`). |
| `__rb_refresh` cookie | Default in `packages/server/src/auth/cookie-utils.ts:12` | Two releases. First: read a new name (Francesco picks it) and `__rb_refresh`, still writing `__rb_refresh`. Next release: write the new name, clear the old cookie, keep reading both. A project that set `cookieName` is not touched. Never switch reader and writer in one release: a rollback or a rolling deploy would sign users out. |
| `rebase-cli/` in the user agent | `packages/cli/src/utils/version.ts:66` | Drop the `rebase-cli/` token in a CLI release. The control plane already reads `corabase-cli/<v>` (saas `backend/src/managed/intake.ts`); confirm the live control plane runs that code first. |

The table is not the whole list. Before starting, read the STAGED table in the saas repo's `docs/rebase-leftovers.md` and the `(legacy)` lines in `contracts/surfaces/wire.txt` and `env.txt`. Give each old name still written or read one of three answers, and get Francesco's yes on the list:

- Switch the writer now (readers already take both).
- Read both first, and switch the writer one release later.
- Keep forever: key-derivation inputs, derived database names, stamps already in databases.

Known to be missing from the table: the `rebase-offline` IndexedDB, BroadcastChannel and `rebase-offline:last-user` key (`packages/client/src/offline-store.ts:268`, `packages/client/src/offline.ts:625` and `:768`); the `_rebase/renditions/` object prefix (`packages/server/src/storage/rendition-cache.ts:57`); the `rebase:search:v1:` stamp in every app database (`packages/server-postgres/src/schema/search-column.ts:495`); the headers `x-rebase-deployment`, `x-rebase-probe` and `x-rebase-saved-app`; the auth adapter id `rebase-builtin`; the routes `/api/cron`, `/api/logs` and `/api/schema-editor`.

Names that are only read today (`REBASE_*` variables, `rebase.json`, the `rebase` binary, the `"rebase"` manifest key, `rebase_*` MCP tool names) get a warning once per process, and a line in `docs/compatibility.md`: read through 1.x, removed in 2.0.

Also turn each of the 147 aliases in `contracts/surfaces/deprecated.txt` into a declaration that carries the tag, as `.agent/workflows/coding-standards.md` §12 requires. Today they are `export { X as RebaseX }`, which TypeScript does not mark deprecated, so editors show no warning.

- A function: a wrapper that calls `warnDeprecated("<package>.<name>", …)` from `@corabase/common` and delegates.
- A type or interface: `/** @deprecated Use X. */ export type RebaseX = X;`.
- A class or enum: both `export const RebaseX = X` and `export type RebaseX = X`, each tagged.
- A constant or object, such as the `rebase` singleton: `export const`, tagged. It cannot warn at runtime.

One table-driven test covers them all: each old name resolves to the new one, and each function alias warns exactly once. Add a `### Deprecated` changelog entry. `contracts/server.api.txt` will change for server, types, client and common: check the diff is only the alias lines, then bank it with `pnpm write:api-surface`.

The SDK stops sending `x-rebase-*` only after Francesco confirms every server it can reach is on 0.39 or later: the fleet, the client projects and the self-hosted installs we know of. A server older than that ignores `x-corabase-simulate-*` and runs the request as the administrator (`packages/types/src/types/auth_adapter.ts:204-207`).

None of this reaches users until a release is published and the fleet is rolled, which Francesco does. "Lands before self-serve opens" means released and rolled, not merged.

Done when a test per row proves new writes use the Corabase name and old values still read.

### WP3: Send the client version

Needs decision 10.

- Add `CLIENT_VERSION_HEADER = "x-corabase-client"` beside `SCHEMA_VERSION_HEADER` in `packages/types/src/types/project_manifest.ts`.
- The client needs its own version at build time: inject it from `packages/client/package.json` in the build, with a test that the built value equals the package version.
- `packages/client/src/transport.ts` adds `x-corabase-client: js/<version>` to `defaultHeaders` (line 793). On the realtime socket it goes in the sign-in frame, as impersonation does: a browser socket cannot send headers.
- The runtime has no CORS allowed-headers list (Hono reflects the preflight), so nothing changes there. A backend with its own `cors()` and a fixed `allowHeaders` must add the name: say so in the changelog, and check `app/backend/src/index.ts` and the eject template.
- The server only reads and logs the header. It never refuses a request for it, and no route changes.

Done when a client test asserts the header on HTTP and the field in the socket sign-in, a cross-origin preflight naming the header passes on the runtime's CORS, and the header is a line in `contracts/surfaces/wire.txt`.

### WP4: Cut

Needs decisions 1, 2 and 6.

- Generate the dead-export list first: names in `contracts/server.api.txt` and `contracts/surfaces/exports.txt` that nothing outside their package imports, saas included. The audit has only counts, and did not count dynamic imports or `vite.config.ts`. Commit the list under `docs/audits/` and get Francesco's yes, then mark those names deprecated; they go for the release candidate.
- Move the driver contract to `@corabase/server/driver` and the test helpers to `@corabase/server/testing`; `packages/server/package.json` has neither entry today. server-postgres imports these names from the server root, which the image swaps, so the old root names stay as deprecated declarations and go only under the fleet check below. A new subpath also needs `check:portable-core` and tsconfig entries (`tooling/scripts/test/tsconfig-entries.test.mjs`).
- Make the drizzle auth tables internal.
- Curate each barrel to its frozen names. Before turning on `stripInternal`, list every `@internal` name imported outside its own package: sibling packages, `app/`, the templates, the docs, the saas console. Known cases that are really public: `useTranslation` (`packages/app/src/hooks/useTranslation.ts:17`, 72 imports in saas) and the eject template's `serveSPA` and `listenWithPortRetry`: remove their tag. A name shared between packages cannot be stripped; move it to a subpath documented as internal. Turn `stripInternal` on one package at a time, and run `pnpm ci:e2e --lane cli` after each.
- Remove the 147 aliases for the release candidate, not before. 64 of them are in server, types, client and common, which the runtime image swaps into every deployed app: an app that still imports `rebase` or a `Rebase*` name fails at boot on the new image. Before the removal lands, Francesco confirms from the fleet that no deployed bundle imports one. If any does, that tenant is redeployed first, or the alias stays in those packages.
- `ctx.rebase`, `backend.rebase` and `CronJobContext.rebase` are required members, not aliases. Make them optional and `@deprecated` now, and remove them with the aliases under the same fleet check.

Done when the export baselines show only intended removals and every suite passes.

### WP5: Re-home what authors need

Needs decision 9. Each auth guard has two implementations today, and the first two pairs differ on purpose:

| Name | Root, `packages/server/src/auth/` | `/functions`, `packages/server/src/functions/` |
| --- | --- | --- |
| `requireAuth` | `middleware.ts:117` | `guards.ts:73` |
| `requireAdmin` | `middleware.ts:264` | `guards.ts:95` |
| `requireScope` | `access.ts:307` | `guards.ts:185` |
| `hasScope` | `access.ts:268` | `context.ts:188` |
| `callerScopes` / `getScopes` | `access.ts:251` | `context.ts:176` |

- The pairs are not duplicates. The root `requireAuth` and `requireAdmin` verify the bearer token and set the user; the `/functions` ones only check an identity the host already resolved, and answer 500 when none was. The comment at `packages/server/src/index.ts:379-386` explains why both exist. Never re-export the `/functions` guard under the root name: every route the server mounts itself would lose token verification.
- Pin each pair with tests first: no token, a bad token, a valid token, an identity already resolved, mounted with and without the functions router.
- Then propose one design for `requireAuth` and `requireAdmin` to Francesco before writing it. The root guards must keep verifying tokens on the routes the server mounts.
- `requireScope` and `hasScope` differ only in context type (`Context<HonoEnv>` against `CtxLike`): merge each into the `/functions` one. Keep `getScopes`; `callerScopes` becomes a deprecated alias. `getScopes` can return `undefined` where `callerScopes` returns `[]`.
- Export `defineCron` (`packages/server/src/cron/define-cron.ts:47`) from `/functions`. That entry must stay edge-portable, which `check:portable-core` guards.
- Move `database`, `bucket`, `queue`, `topic`, `StorageAuthorize` and `composeTableHooks` into `/schema`.
- Re-export from `@corabase/cms` the cms-types names authors need, so cms-types can be internal.

Done when the tests above pass unchanged against the merged guards, and no route the server mounts has lost token verification.

### WP6: Settle the shapes

Needs decisions 3, 4, 5, 7 and 8. A renamed name keeps its old spelling for one minor; a changed wire shape gets a changelog entry under Changed.

A deployed frontend keeps its old SDK while Cloud swaps the runtime under it, so no response changes shape for a caller that did not ask for it. The server answers the new storage list, the new storage 404 and the new socket error frames only to a client that sends `x-corabase-client` (WP3) at or above the release that reads them; everyone else gets today's shape through 1.x. Request names are additive: the server accepts old and new spellings. WP3 must be released before any of this.

The RFC-shaped OAuth routes keep their shape: `/api/oauth/token`, `/api/oauth/revoke`, `/api/oauth/register`, `/api/oauth/authorize`, `/api/oauth/grants` and `/api/auth/device/token`. Confirm the list with Francesco.

- **Errors:** one envelope for REST, the three socket error shapes and storage. Storage's 404 answers `{data: null, fileNotFound: true}` (`packages/server/src/storage/routes.ts:1327`); the client handles it at `packages/client/src/storage.ts:303-305`, and the cms, the CLI and the four storage controllers read it too. Split `SCHEMA_DRIFT` (`packages/server/src/api/errors.ts:25` and `:848`, read by `packages/app/src/components/SchemaDriftBanner.tsx:33`). Write a JSON Schema for the envelope and one for socket error frames, and check one refusal per route family against them.
- **Lists:** storage lists move from `maxResults`/`pageToken` to `{data, meta}`.
- **Query names:** camelCase aliases for `vector_search`, `vector_distance`, `vector_threshold` and `on_conflict`; one sort spelling and one search spelling. `on_conflict` is read in `packages/server/src/api/rest/api-generator.ts:1214` but is missing from the query section of `contracts/surfaces/http.txt`: add it to the reader in `tooling/scripts/surfaces.mts` first.
- **FieldProps:** one type instead of three: `packages/cms-types/src/types/plugins.tsx:27`, `packages/cms/src/types/fields.tsx:44`, `packages/forms/src/Field.tsx:67`.
- **Slots:** typed slots only. Untyped overrides (`Collection.EmptyState`) and element props (`appBar`, `homePage`) become slots or deprecated.
- **Row naming:** first write the full old → new map and get Francesco's yes: the 63 Entity and 9 Record names in `contracts/surfaces/exports.txt`, the `cms-types` names that file does not cover, and the `customizeTable` options `openEntityMode` and `entityActions`. The map settles whether `RecordForm` and `RecordDetail`, which the audit's freeze list names, become `RowForm` and `RowDetail`. Then rename, each old name kept as a deprecated alias. Never renamed: the database name `cora_entity_changes`, socket frame names, and anything in `contracts/derived-names.txt`.
- **The rest of the audit's shapes:** positional constructors to options objects (`createPostgresDatabaseConnection`), the CLI's short flags and exit codes, a typed `--json` payload per frozen command with an error-code enum, and one environment-variable registry (name, public or internal, alias) with a test that every name in the code and the docs is in it.

Done when each shape has a test or a schema and the baselines show the changes.

### WP7: Enforce the gates

- Set `enforced: true` on each surface in `tooling/scripts/surfaces.mts` (lines 335-395) once it is settled.
- Leave `check:api-surface` on server, types, client, common and utils. They are internal to users, but the image swaps them into deployed apps, so a removal there is still a boot failure. Drop only the `@corabase/common/migrate` section (`EXTRA_ENTRY_POINTS` in `tooling/scripts/api-surface.mjs`), once Francesco agrees.
- The admin packages and server-postgres are already in `contracts/surfaces/exports.txt`: enforce that file rather than adding them to `check:api-surface`.
- Add the CLI as an axis of `tooling/scripts/check-release-bump.mjs`, so removing a flag needs a major.
- Add the roles `cora_user`, `cora_admin` and `cora_admin_request`, the header names and the `__<KEY>` environment suffix to `check:derived-names`.

Done when, for each of http, wire, cli, config, env and exports, adding a made-up line to the baseline makes its check exit 1, locally and with `CI=true` (`pnpm check:surfaces`; for exports, `pnpm check:surfaces:exports` after a build). Restore the file afterwards. Deleting a baseline line proves nothing: the code's line then counts as an addition and is written back.

`deprecated` is never enforced: it is the one list meant to empty. Once it is empty, make its check fail when it is not.

An enforced removal can still be banked with `pnpm write:surfaces`. A baseline diff that removes a line needs Francesco's review and a `### Breaking` changelog entry. Every new gate needs its row in `docs/gates.md`.

### WP8: Release candidate

- Prepare the changelog under `## [Unreleased]` in the root `CHANGELOG.md`, with a migration note for every removal and rename.
- Francesco cuts the candidate. Upgrade our own apps first (the example app in `app/`, the templates), then the client projects, the live client project last.
- Run the candidate on a copy of each app first. Check that a session survives the upgrade (the cookie), a resumable upload completes, stored file references resolve, and an offline queue written before the upgrade still syncs.
- Anything that breaks is a missed name: restore it or document the migration. Then Francesco cuts 1.0.

## How the baselines work

Every public surface has a generated text file in `contracts/surfaces/`, one line per name. The files are generated by `tooling/scripts/surfaces.mts`, using the readers in `tooling/scripts/surfaces-lib.mjs`.

| Command | What it does |
| --- | --- |
| `pnpm check:surfaces` | Compares six surfaces with the code: http, wire, cli, config, env and deprecated. It runs in CI's static job. |
| `pnpm check:surfaces:exports` | Compares the built `.d.ts` exports of app, cms, server-postgres, studio and ui. It runs after the build and refuses a stale `dist`. |
| `pnpm write:surfaces` | Rewrites every baseline from the code. Commit the result with the change that caused it. |

Each surface has an `enforced` switch, off for all seven today:

- **Report mode** (now): a local run writes additions and removals into the file, so a plain `pnpm check:surfaces` can leave changed baselines behind: check `git status` after it. CI prints a `::warning` naming the surface and stays green.
- **Enforced:** a removal fails, locally and in CI. An addition is written locally and only warned about in CI; `--strict` fails it too.

A reader that finds nothing throws instead of writing an empty file, so a broken reader fails CI. Their tests are in `tooling/scripts/test/surfaces.test.mjs` and run in `pnpm test:gates`.

The older export gate, `pnpm check:api-surface` with `contracts/server.api.txt`, already fails on a removal. It covers server, types, client, common, utils and three subpaths. The runtime image swaps those packages over every deployed bundle, so a removal there breaks deployed apps at boot. Read "The versioned contracts" in `docs/compatibility.md` before removing anything from them.

## Rules for this work

`AGENTS.md` at the repo root holds the general rules, with a detailed guide per task in `.agent/workflows/`. Read both first; the architecture guide is `corabase-architecture.md`, though `AGENTS.md` still links it as `rebase-architecture.md`. The rules that matter most here:

- **pnpm only**, never npm or yarn. Put any script in `tooling/scripts/`.
- **No `any`** and no structural casts around a type.
- **Deprecate before removing.** A renamed or moved public name keeps its old spelling for at least one minor, as a `@deprecated` declaration; a function alias warns once through `warnDeprecated` (`.agent/workflows/coding-standards.md` §12).
- **Derived names never change.** Database names, role names, the `cora` schema, the `rb_` branch-database prefix (`packages/cli/src/dev-db/branch-pointer.ts:60`) and the hashed policy names name things that already exist. Renaming one orphans them.
- **The runtime contract stays at 1.** `RUNTIME_CONTRACT_VERSION` is never bumped; the runtime adapts to older bundles.
- **Naming:** `cora` is the CLI and everything in Postgres. `corabase` is code, config, packages and headers, and never a SQL schema.
- **Changelog:** notes go under `## [Unreleased]` in the root `CHANGELOG.md`, with Changed before Fixed. The website copies are generated.
- **No releases or deploys.** Never publish, tag, release or deploy (`.agent/workflows/deployment.md`). Francesco does each one.
- **Ask before touching a local environment:** database settings, `.env` files, creating or dropping databases and roles.
- **Branch off `origin/main`.** A push to main runs the fast gates first (`tooling/git-hooks/pre-push`).
- **Two releases for every removal.** Everything WP4, WP5 and WP6 deprecate ships in a 0.x minor first, and the removal lands for the release candidate. Anything deprecated still in 1.0 stays until 2.0, so WP4 to WP6 must be released at least one minor before Francesco cuts the candidate.
- **Removal paperwork.** A removed export needs `### Breaking` under `## [Unreleased]`, or `check-release-bump` stops the release; a deprecation needs `### Deprecated`. After banking a removal from `contracts/server.api.txt`, run `node tooling/scripts/docs-verify/removed-names.mjs --write`: `check:docs-imports` fails on any doc, in any locale, that imports a removed name.
- **Search outside this repo first.** Before removing or renaming any export, grep the saas repo (console and control plane, whose CI builds against this repo's main), the docs in every locale, the agent skills and the CLI templates. Tell Francesco if saas uses it. Fix translated pages by hand: never run paid translation.

## Verifying

A work package is done only after `./tooling/scripts/verify-quality.sh` passes. It runs everything CI runs, including every end-to-end suite, and needs Docker.

| When | Command |
| --- | --- |
| While changing exports or wire names | `pnpm check:surfaces`, `pnpm check:api-surface`, `pnpm typecheck` |
| After a build | `pnpm check:surfaces:exports` |
| After touching a gate or its readers | `pnpm test:gates`, `pnpm check:gates-doc` |
| After a docs change | `pnpm verify:docs:strict` |
| One end-to-end lane | `pnpm ci:e2e --lane <vitest\|cli\|selfhost\|admin>` |
| Before calling a package done | `./tooling/scripts/verify-quality.sh` |

WP7 has one extra check: add a made-up line to each enforced baseline and confirm its check fails, then restore the file.

## Audit findings without a decision

The audit found more than the ten decisions cover. Each item below is frozen as it is at 1.0 unless Francesco decides otherwise before WP6 starts. Record each in `docs/compatibility.md` as frozen as is, changed in WP6, or outside the promise.

- **Routes:** count, aggregate, query and bulk share the /:slug/:id space; OAuth provider ids mount at /auth/\<id> with no reserved-name check.
- **Server:** three SQL doors, and corabase.sql bypasses RLS under the plainest name; seven flat storage\* options, where the audit's freeze list asks for a cleaned-up CorabaseBackendOptions; mutable globals on the barrel (setDefaultBackend, configureJwt, configureAccess, \_setCorabaseMock); option types nothing exports (RenditionCacheConfig and others); CorabaseApiError as both interface and class; tables meaning two things; ./esm-resolve-cache as an entry point.
- **SDK:** signInWithLinkedin beside signInWithGitHub; cron.toggleJob(id, enabled); slug guessing without tables.
- **Admin:** plugin hooks that are never called (modifyCollectionAsync, onCollectionChange); sort against orderBy; FormContext.formex making the forms package public; any in published types.
- **CLI and config:** --json on a pipe follows three rules; some commands have two spellings; ALLOW\_REGISTRATION against DISABLE\_SELF\_REGISTRATION.
- **No gate yet:** rls-check's flags, exit codes and JSON result; the UI kit's components and props; the token role names in theme.css. The audit freezes all three.

## Out of scope, and when to ask

This is cutting, renaming and gating. New features and redesigns beyond the ten decisions are out of scope, and so are:

- `/api/admin/*`, Studio's socket frames and the admin-plane SDK, which stay outside the promise as they are.
- The Mongo driver.
- Bumping the runtime contract or renaming a derived name.
- Any publish, tag, release or deploy.

Ask Francesco before going on when:

- A decision your package needs does not read Agreed.
- Any removal from server, types, client, common or utils, the deprecated aliases included.
- A rename touches something already stored: a file reference, a cookie, a database object.
- A change touches production, the Cloud fleet or a client project.
- A cut passes only if a test is deleted or weakened.
