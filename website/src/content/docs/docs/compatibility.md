---
slug: docs/compatibility
title: Compatibility
description: What Corabase promises across versions and what it does not — the six versioned contracts, how each one fails, and what may still change in a minor.
---

What Corabase promises across versions, and what it does not.

This is the document to read before changing anything a deployed project or a
running Corabase Cloud tenant already depends on. It is also the honest answer to
"if I build on Corabase today, what breaks under me later?"

## What "beta" means here

Corabase is in public beta. Most projects use that word to mean "anything may
break", which tells a reader nothing they can plan around, so here is the line
this project actually draws:

> **The API you write against can change in a minor, with a changelog entry.
> Your data cannot break quietly.**

The first half is ordinary `0.x` behaviour and is described below. The second
half is the part worth checking, because it is a claim about mechanisms rather
than intentions: the versioned contracts in the next section are each stamped
into an artifact or a database, each is checked at boot or at intake, and each
**fails loudly and specifically** rather than degrading. A schema push that
would drop a column is refused by a destructive gate
(`packages/server-postgres/test/e2e/db-push-safety.test.ts`), and the upgrade
path itself is a test: `upgrade-e2e.test.ts` restores databases as older
releases left them, runs the current migration path over each one, and asserts
the rows survive — not merely that the boot did.

What beta does mean: features are still missing, some subsystems are newer than
others, and the shape of a rough edge is that something is absent or awkward,
not that it silently corrupts something. Which subsystems are which is published
and dated rather than left to be discovered — the table below is that
publication.

## Readiness by subsystem

**Last revised 15 December 2026, against 0.42.0.** Re-read it at each minor; a
rating that has not moved in three releases is either settled or forgotten, and
this note is here so the difference gets checked.

The three ratings mean:

- **Stable** — the shape is settled and covered by a gate in CI. It can still
  gain features; it will not be redesigned under you inside 0.x, and a change to
  it that would break you is announced in the changelog.
- **Beta** — it works and is used in production, and something about it is known
  to be rough: a limit you can reach, an edge that is awkward, a design decision
  not yet made. The rough part is named in the notes, because "beta" on its own
  tells you nothing you can plan around.
- **Experimental** — shipped so it can be used and reported on. Expect to hit
  the parts nobody has.

| Subsystem | Rating | What the rating rests on |
|---|---|---|
| REST API + generated SDK | Stable | Routes, query names, headers and cookies have a baseline (`contracts/surfaces/http.txt` and `wire.txt`; a removal fails CI; see [The gates that hold these](#the-gates-that-hold-these)); `client-sdk-e2e` drives register → sign-in → RLS-scoped reads → refresh → storage → realtime end to end |
| Auth — email/password, OAuth, OIDC, magic link, one-time code | Stable | Twelve OAuth providers ship. The auth schema is a versioned contract, stamped and checked at boot |
| Auth — MFA (TOTP) | Beta | Enrolment, verification and recovery work and are tested. Key rotation is implemented for the encryption key, and an admin resets a locked-out user's factor from Studio's user actions (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Stable | The wedge of the product. `pnpm rls:check` audits a live database against fifteen checks, and the RLS e2e suite runs on every push |
| Storage | Stable | Local, S3 and GCS. Default-deny in production since 0.17.0, and the scaffold ships an authorize hook |
| Realtime | **Beta** | Every frame is a read under its subscriber's own RLS scope. Sockets of one user on one list share that read, and a list filtered on a column of the row (`where owner == me`) is only asked when a write can reach it: 5,000 users each watching their own rows cost **one** read per write, ~305 ms to deliver (measured, `tooling/scripts/bench-realtime-fanout.mts`). The limit is a list that RLS alone narrows: one read per distinct user per write, so 5,000 users on the same unfiltered list is 5,000 reads and ~2.6 s for the fan-out to finish. Correct at any scale; filter on the column the policy reads to stay at one read |
| Vector search (pgvector) | Beta | Every vector column gets an HNSW index for cosine distance by default, tunable per column through `col.vector({ dimensions, index })` (method, distances, build parameters) or turned off, which leaves an exact scan. pgvector cannot index a column wider than 2,000 dimensions, so those are left unindexed and scan |
| Offline sync | Beta | Mutations carry idempotency keys the server honours, and the data-loss defects found in the July audit are fixed. The conflict model is last-write-wins with no per-field merge |
| Entity history | Stable | Snapshot-based, gated by its own suite |
| Functions and crons | Stable | The portable entry point (`@corabase/server/functions`) is a versioned contract with its own API-surface section |
| MCP server + agent skills | Beta | `@corabase/mcp` runs over stdio: fifty-three tools, bearer auth per project, destructive tools refuse non-local targets unless opted in. Since 0.21 the server can also mount a remote `/mcp` endpoint — OAuth 2.1, seventeen data tools (the four for saved apps experimental), every call under the signed-in person's own RLS — off unless `CORABASE_MCP_ENABLED=true`, and Postgres only |
| Studio (SQL, schema, RLS, API explorer) | Beta | Used daily against real projects. Branching is present in the OSS package and deliberately not exposed in Corabase Cloud, because moving a running deployment onto a branch has no story yet |
| CMS + admin panel | Beta | Complete for CRUD, relations, storage fields and roles. **The data table has no grid semantics** — no `role`, no `aria-rowindex`, `tabIndex` stripped — so keyboard and screen-reader users cannot operate the main view. No drafts, no per-locale content, no block rich-text |
| PGlite managed dev database | Beta | Zero-setup `cora dev` with no Docker. One session at a time, so requests serialize and concurrency cannot be reproduced against it; Atlas-backed commands (`db push`, `generate`, `migrate`) plan against a throwaway second PGlite started for the command; `db branch` does not work there and says so |
| Helm chart | Beta | Renders the split-process topology and is published to the OCI registry at each release. The default remains a single container |
| `@corabase/firebase` | Experimental | Firestore as a source the admin panel reads directly, beside the backend's tables: `defineFirestoreCollection` in `frontend/src/cms`, passed as `externalCollections`. No RLS, no SQL surface; the Postgres feature set does not carry over. The Firestore driver ignores `or(...)`/`and(...)` filter groups, so a query that uses one reads every row its plain filters allow |
| Corabase Cloud | **Beta** | Live, running real tenants, opened in batches. Not self-serve |

Two entries above are the honest cost of publishing this table at all: the
realtime fan-out for lists narrowed only by RLS and the data table's
accessibility are open limits, not roadmap items, and both are listed rather
than left for a reader to discover.

This table is what exists. What does not yet is on the
[roadmap](https://corabase.dev/roadmap), one entry per GitHub issue, with the
subset required for 1.0 marked.

## The 0.x promise

Corabase is `0.x`. This section is written to hold for every 0.x release rather
than for one of them, so it does not go stale on each cut. **Breaking changes to
the authored TypeScript API are still allowed in a minor**, and the changelog is
where they are announced. What is
*not* allowed to break silently is the set of versioned contracts below: each
one is stamped into an artifact or a database, each is checked at boot or at
intake, and each fails **loudly and specifically** rather than degrading.

That distinction is the whole promise. A renamed export costs you a compile
error and five minutes. A bundle that boots against the wrong runtime and serves
subtly wrong data costs you an incident, and the contracts exist so that the
second category cannot happen quietly.

Corabase Cloud consumes exactly these contracts and nothing else. Anything not
listed here is an implementation detail the platform does not depend on.

### Version badges and canaries

The docs are published from `main`, so a page can describe something no stable
release has yet. A *Since* badge names the first stable release that carries it,
and the text beside it says what the release before does.

A canary is a build of `main` numbered as the release it is heading for:
`0.25.0-canary.g<commit>` is `main` at that commit, after 0.24.0 and before
0.25.0, and `cora upgrade --to canary` installs the newest one. It carries
everything that had reached `main` when it was built, so a badge naming its
version applies to you, and the note about the release before describes the stable release you came from.

## What 1.0 promises

At 1.0 the authored API stops changing in minors. This section says which part
of it: a few hundred names and wire shapes, close to what our own apps, the
examples, the docs and the agent skills already use. Everything else is declared
experimental or internal before 1.0, so nobody builds on it by accident. Until
1.0 ships, [the 0.x promise](#the-0x-promise) above still holds.

### Package by package

The release script versions every package together, so every package becomes
1.0.0. The version number is shared; the promise is not.

| Package | 1.0 promise |
|---|---|
| `@corabase/server` | **Frozen**, the curated names below, on the root, `/functions` and `/schema` |
| `@corabase/server-postgres` | **Frozen**, the curated names below. `@corabase/server-postgres/supabase`, which the CLI's Supabase migration runs, is **internal** |
| `@corabase/client` | **Frozen**, except the admin-plane SDK (users, keys, backups, schema, cron), which is **experimental** |
| `@corabase/app` (with `/vitePlugin`) | **Frozen**, the curated names below |
| `@corabase/cms` | **Frozen**, the curated names below |
| `@corabase/ui` | **Frozen**: about 45 components by name and props, `cls`, `ErrorBoundary`, `Icon` and the token role names in `theme.css` |
| `@corabase/studio` | **Frozen**: `CorabaseStudio` and its config |
| `@corabase/rls-check` | **Frozen**: the binary's flags, exit codes and a versioned JSON result |
| `@corabase/cli` | **Frozen**: the commands and documented flags listed below. `cora cloud` is **experimental**. The package's JavaScript exports are **internal** |
| `@corabase/firebase` | **Experimental** |
| `@corabase/plugin-ai`, `@corabase/plugin-insights`, `@corabase/plugin-review` | **Experimental** |
| `@corabase/mcp` | **Internal** as a JavaScript API; its tools are outside the promise |
| `@corabase/types`, `@corabase/cms-types`, `@corabase/common`, `@corabase/utils`, `@corabase/codegen`, `@corabase/inference`, `@corabase/forms` | **Internal**: no import-level promise. Import what you need from the frozen packages, which re-export it |
| `@corabase/server/esm-resolve-cache`, `@corabase/app/debug`, `@corabase/cms/editor`, `/collection_editor_ui` and `/mcp-view` | **Internal**: entry points our own runtime image, Studio and saved apps use |

The three meanings:

- **Frozen**: a name or shape listed here is not removed, renamed or changed in
  meaning before 2.0. New names may be added in any minor.
- **Experimental**: shipped and usable, and may change in a minor with a
  changelog entry.
- **Internal**: shared between our own packages. Any release may change it.
  `@corabase/types`, `common` and `utils` are internal to you, but the runtime
  image swaps them in under every deployed app, so we still gate their exports
  (`check:api-surface`): a removal there would break a deployed bundle at boot.

### Hono and zod are part of the contract

`defineFunction` takes and returns a `Hono<HonoEnv>` app, and the root
re-exports zod's `z`. Corabase does not wrap either library: both are **pinned
contracts**. The major of Hono and of zod that 1.0 ships with is part of the 1.x
promise, and moving either to a new major is a Corabase major. The drizzle auth
tables are internal.

### The frozen names

**Whatever the Frozen column does not name is outside the promise.** The last
column names what a reader could take for frozen and is not. It is not a full
list. What is outside works and is documented where it is meant to be used, and
it may change in a minor, with a changelog entry.

| Surface | Frozen | Outside the promise |
|---|---|---|
| Schema (`@corabase/server/schema`) | `defineTable`, `defineAuthTable`, `defineView`, `defineRpc`, `col.*` and its builders, `json.*`, `rel.*`, `pgEnum`, `sql`, `policy.*`, table hooks, `.transform()`, `InferRow`, `InferInsert`, `InferUpdate`, `database`, `bucket`, `queue`, `topic`, `StorageAuthorize`, `composeTableHooks` | Brand constants, `LEGACY_*` rewriters |
| Functions (`@corabase/server/functions`) | `defineFunction`, `defineCron`, `corabase`, `logger`, the `get*`, `has*`, `is*` and `require*` auth helpers, `getSql`, `getSignal`, `rateLimit`, `getEnv`, `requireEnv`, `waitUntil`, `ApiError` | `HonoEnv` internals |
| Server root (`@corabase/server`) | `initializeCorabaseBackend`, `createCorabaseBackend`, `CorabaseBackendOptions`, `loadEnv`, the OAuth provider factories, `createCustomAuthAdapter`, the storage controllers, `createEmailService`, the jobs API, the MCP tool types | The driver contract (moving to `@corabase/server/driver`), test helpers (moving to `@corabase/server/testing`), bundle, boot, pod, metrics and probe code |
| Postgres (`@corabase/server-postgres`) | `createPostgresAdapter`, `createPostgresDatabaseConnection`, `openCorabase`, `postgresDriverConfigFromEnv` | CLI helpers, the drizzle auth tables, CDC and branching internals |
| HTTP | Auth routes; data routes (list, query, count, `aggregate`, get with `ETag`, create, update with `If-Match`, delete, bulk, batch, nested, a view's `refresh`); storage routes; functions and RPC; realtime frames; `/health`, `/livez`, JWKS; the REST error envelope and `{data, meta}` | The routes marked so in [The HTTP routes, path by path](#the-http-routes-path-by-path); Studio's socket frames; the text of any `message` |
| Webhook deliveries | The headers `X-Webhook-Id`, `X-Webhook-Event`, `X-Webhook-Delivery`, `X-Webhook-Attempt` and `X-Webhook-Signature` (`sha256=` and the hex HMAC-SHA256 of the raw body); the body's `type`, `table`, `record`, `old_record`, `schema` and `timestamp` | How many times a delivery is tried, and when |
| Client SDK (`@corabase/client`) | `createCorabaseClient` and its options, table CRUD and the query builder, `listen` and `observe`, the auth core (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, the session), storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, the offline config, and the generated `database.types.ts` | The admin plane (users, keys, backups, schema, cron), the Apple JS helpers, `@corabase/codegen` |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` and its option types, the row hooks (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, the record form and detail components, the built-in actions, one slot mechanism, one `FieldProps`, `CorabasePlugin`, the vite plugin's five functions | Context objects (use the `use*` hooks), `cms-types` as a package, `forms`, `app/debug`, saved apps |
| UI kit (`@corabase/ui`) | About 45 components (names and props), `cls`, `ErrorBoundary`, `iconSize`, the token role names | Class output, mixins, icons by name, charts, `VirtualTable` internals |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install`, and their documented flags | Every other command, documented or not: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` and the rest |
| Config and environment | `corabase.json` keys (`$schema`, `corabase`, `apps.*`, `telemetry`), the fixed project paths, the public environment variables, every one the docs document (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` with `S3_*` and `GCS_*`, `SMTP_*` and others; the list is `tooling/scripts/env-registry.mjs`), the `cora` schema, the roles `cora_user`, `cora_admin` and `cora_admin_request`, the `x-corabase-*` headers | The internal variables in that registry: undocumented `CORABASE_*` plumbing |

#### The HTTP routes, path by path

A path ending in `/*` stands for itself and everything below it, and the longest
path that fits decides. Every route the server registers falls under one of
these, and a test holds the table to `contracts/surfaces/http.txt`.

| Path | At 1.0 | Why it is outside |
|---|---|---|
| `/api/auth/*` | Frozen | |
| `/api/auth/keys/*` | Outside | Its fields are still spelled in snake_case |
| `/api/auth/platform-signin` | Outside | Called by the hosting platform |
| `/api/auth/platform-revoke` | Outside | Called by the hosting platform |
| `/api/data/*` | Frozen | |
| `/api/data/:slug/:id/history/*` | Outside | Row history and revert: fields still spelled in snake_case |
| `/api/storage/*` | Frozen | |
| `/api/functions/*` | Frozen | |
| `/api/rpc/*` | Frozen | |
| `/health` | Frozen | |
| `/api/health` | Frozen | |
| `/livez` | Frozen | |
| `/.well-known/jwks.json` | Frozen | |
| `/api/admin/*` | Outside | The admin panel's and Studio's own routes |
| `/api/cron/*` | Outside | The address `/api/admin/cron` had before |
| `/api/logs/*` | Outside | The address `/api/admin/logs` had before |
| `/api/schema-editor/*` | Outside | The address `/api/admin/schema-editor` had before |
| `/api/meta/*` | Outside | Read by the CLI and by the hosting platform |
| `/api/schema/*` | Outside | Describes the tables to tools |
| `/api/docs` | Outside | The OpenAPI document. It describes the routes, and its own form may change |
| `/api/swagger` | Outside | A page for people |
| `/api/push/*` | Outside | Not settled yet |
| `/metrics/*` | Outside | Metric names and labels follow what is measured |
| `/mcp` | Outside | Follows the Model Context Protocol |
| `/api/oauth/*` | Outside | Follows the MCP authorization standard |
| `/.well-known/oauth-authorization-server` | Outside | Follows RFC 8414 |
| `/.well-known/oauth-protected-resource/*` | Outside | Follows RFC 9728 |

#### Frozen as they answer today

Some frozen answers differ from each other. They stay as they are:

- A create answers 201. Bulk and batch writes answer 200, because one of them can
  create, update and skip rows.
- Deleting a row answers 204. Deleting a file, a session or several rows answers
  200 with a body. Rely on the status: the `message` text is not promised.
- `PUT` on a data route works as `PATCH` does and answers with the header
  `Deprecation: true`. It is held until 2.0.
- The device sign-in answers `authorization_pending`, `slow_down` and the other
  codes of RFC 8628 in lower case, as the standard spells them.
- Socket frames are for the SDK. Some still say `COLLECTION`, and an error about a
  field or a value, on HTTP too, names the table in `details.collection`.

Before 1.0 each barrel is cut down to these names, and every frozen surface gets
an enforced baseline, so a removal fails CI (see
[The gates that hold these](#the-gates-that-hold-these)).

### Deprecation: two releases for every removal

A frozen name leaves only after a deprecation. It goes in three steps:

1. **The new name arrives and the old one stays, as an alias.** Both do the same
   thing. The old declaration is tagged `@deprecated` and names the replacement, so
   your editor strikes it through, and the changelog lists it under Deprecated.
2. **The alias warns once.** The first use in a process logs one warning that names
   the replacement. A type has no use to log, so there the editor's mark is the
   only sign.
3. **The alias goes, at the earliest in the next minor before 1.0, and in 2.0 for
   anything frozen.** A name is never deprecated and removed in the same release.
   What is still deprecated when 1.0 ships stays until 2.0.

What a name *means* does not change either: a new behaviour gets a new name. For
what is outside the promise, the same steps are the habit and not the promise.

### Names from before the rename

Corabase was called Rebase until 0.39. Corabase no longer writes the old names,
and reads each of these through 1.x, logging a warning once per process. They
are removed in 2.0:

- `REBASE_*` environment variables, read as their `CORABASE_*` names
- a `rebase.json` project file, read as `corabase.json`
- the `rebase` binary, which runs `cora`
- the `"rebase"` key in `corabase.json`, read as `"corabase"`
- the `rebase_*` MCP tool names, answered as their `corabase_*` names
- the `x-rebase-*` request headers, read beside `x-corabase-*`
- `rebase-storage:` file references, which stay in the rows that hold them and
  always resolve

The `Rebase*` code aliases (`RebaseClient`, the `rebase` singleton and the rest)
are removed: import the `Corabase*` names. The CHANGELOG lists each one with its
replacement.
Names a database already holds (the `rebase` compatibility schema, stamps in
existing rows, derived names) are never renamed: see contract 6 below.

### Decided as they are

The API audit found shapes that no decision changes. Each is frozen as it is at
1.0, or outside the promise where the table above says so:

| Finding | At 1.0 |
|---|---|
| `count`, `aggregate`, `query` and `bulk` share the `/:slug/:id` space, so a row whose text key is one of those words cannot be read by id | Frozen as is |
| OAuth provider ids mount at `/auth/<id>` with no reserved-name check | Frozen as is |
| Three SQL doors, where `corabase.sql` bypasses RLS under the plainest name and `sqlAsAdmin` and `getSql(c)` run under it | Frozen as is |
| Seven flat `storage*` options beside the nested `jobs`, `push`, `mcp` and `history` in `CorabaseBackendOptions` | Frozen as is |
| `setDefaultBackend`, `configureJwt` and `configureAccess` on the server root | Outside the promise |
| `_setCorabaseMock` on the server root | Outside the promise: a test helper, moving to `@corabase/server/testing` |
| Option types nothing exports (`RenditionCacheConfig` and others) | Frozen as is |
| `CorabaseApiError` as both an interface and a class | Frozen as is |
| The `tables` option meaning authored tables in one place and compiled tables in another | Frozen as is |
| `@corabase/server/esm-resolve-cache` as an entry point | Outside the promise |
| `signInWithLinkedin` beside `signInWithGitHub` | Frozen as is |
| `cron.toggleJob(id, enabled)` | Outside the promise (admin plane) |
| The client guessing slugs when it is given no `tables` | Frozen as is |
| `sort` in `customizeTable` beside `orderBy` in `CollectionPanel` | Frozen as is |
| `FormContext.formex`, which hands a custom field the `@corabase/forms` controller | Frozen as is |
| `any` in published types | Frozen as is |
| `--json` on a pipe following three rules | One rule: JSON with `--json` or `CORABASE_JSON=1`, never because stdout is a pipe |
| Commands with two spellings (`auth reset-password` and `users reset-password`, `cron` and `cloud cron`) | Frozen as is |
| `ALLOW_REGISTRATION` beside `DISABLE_SELF_REGISTRATION` | Frozen as two controls: `ALLOW_REGISTRATION=false` still admits the first user (the bootstrap window), `DISABLE_SELF_REGISTRATION=true` does not |
| `rls-check`'s flags, exit codes and JSON result; the UI kit's components and props; the token role names in `theme.css` | Frozen, with no gate yet |

## The versioned contracts

The values below are read from source; treat the file references as the truth
and this table as the map.

```bash
grep -rn "BUNDLE_FORMAT_VERSION =\|RUNTIME_CONTRACT_VERSION =" packages/types/src/types/project_manifest.ts
grep -n "AUTH_SCHEMA_VERSION =" packages/server-postgres/src/auth/schema-version.ts
```

| # | Contract | Declared in | Checked in | Compatibility direction |
|---|---|---|---|---|
| 1 | `corabase` range in `corabase.json` | the user's project | Corabase Cloud's deploy intake only: neither the CLI nor a self-hosted runtime evaluates the range | project states which runtimes it accepts |
| 2 | `BUNDLE_FORMAT_VERSION` | `packages/types/src/types/project_manifest.ts` | `packages/server/src/boot/bundle.ts` | **backward compatible** where the layout allows — format 3 refuses formats 1 and 2 |
| 3 | `RUNTIME_CONTRACT_VERSION` | same file | same file | **stays 1** — the runtime adapts to every bundle built for 1; only a bundle from before 0.40 is refused |
| 4 | `AUTH_SCHEMA_VERSION` | `packages/server-postgres/src/auth/schema-version.ts` | at boot, against `cora.schema_meta` | **forward only** — new runtime migrates old databases |
| 5 | `manifest.schemaVersion` | emitted by `cora build` | sent by the SDK as `x-corabase-schema` when configured | advisory — identifies which schema a client was built against |
| 6 | Derived database identifiers | `contracts/derived-names.txt` | `pnpm check:derived-names` | **frozen** — a name a release emitted is never re-derived |

### 1 — `corabase` in `corabase.json`

A semver range, read like `engines` in a `package.json`: which runtime versions
this project accepts. Named `corabase` rather than `runtime` deliberately, because
`runtime` already means *who owns the process* (`managed` | `custom`) on an app. A
manifest written before the rename to Corabase says `rebase`, which is still read.

### 2 — `BUNDLE_FORMAT_VERSION` (currently 3)

The on-disk layout of a built bundle. A runtime refuses a bundle whose format is
newer than its own, and reads an older one where the layout allows it, which is
what lets the managed tier move a tenant onto a new image without anyone
rebuilding their project.

- **1** — `mode: "cms" | "baas" | "static"`, `entry.static` a single directory,
  `entry.admin` for a bundled admin.
- **2** — `kind: "backend" | "static"`, `entry.static` a list, `entry.admin`
  removed.
- **3** (0.31) — the schema is `entry.tables`, the compiled `backend/schema`,
  beside `entry.resources`, `entry.storage` and `entry.hooks`; `entry.config`,
  `entry.collections` and `entry.usersCollection` are gone. **Formats 1 and 2
  are refused, not upgraded**: they carry `config/collections`, which a runtime
  that reads `backend/schema` has nothing to read with, and booting one would
  introspect the database and serve a different API. The refusal names
  `cora migrate collections-to-tables`; migrate the source and rebuild. This
  was the one break of backward compatibility, taken with the runtime contract
  bump below.

**Bump it when** the layout changes such that an older runtime would misread a
newer bundle. The bump is what converts "boots and serves nothing" into a
refusal to start.

### 3 — `RUNTIME_CONTRACT_VERSION` (currently 1)

The bundle↔runtime contract major. Distinct from the `@corabase/server` package
version, which may release any number of minors and patches while this stays put.

**It stays at 1, and is never bumped.** Contract 1 is the promise that every
runtime image runs every bundle already deployed on it. When a framework change
would break an older bundle on a newer image, the image adapts to the bundle it
loads (it reads the bundle's own versions and behaves accordingly); it never
refuses or crash-loops a bundle built for contract 1. A change that an old bundle
cannot survive is designed again until it can, or takes `BUNDLE_FORMAT_VERSION`
for a layout change, never this number.

Its history explains the two numbers a runtime still recognises. 0.31 moved to
contract 2 with bundle format 3, when the schema model changed and every
tenant's bundle was rebuilt from migrated source. 0.40.0 called Corabase's first
contract 3, when the database side moved to `cora`. 0.41.0 restarted Corabase's
line at 1 for the same contract, so a bundle that says 3 is read as 1. A bundle
of contract 2 was built before 0.40, against a database side still named
`rebase`, and is the one bundle refused: the message tells its owner to rebuild
with `cora build`.

### 4 — `AUTH_SCHEMA_VERSION` (currently 3)

Stamped into `cora.schema_meta` and compared at boot. A runtime **refuses to
start** against a database migrated by a newer framework version, rather than
operating on a shape it does not understand — during a rolling deploy that is
the difference between half the fleet erroring and half the fleet corrupting.
A runtime that is already running when a newer one migrates the database goes on
serving: `/health` stays at 200 and says `notices: ["auth_schema_newer"]`.

Forward migration is automatic: `ensureAuthTablesExist` brings an older database
up. Note that this migration block is deliberately wrapped in `try/catch` and
logs rather than throwing — a limping boot beats a crash loop — so **"it
booted" proves nothing**. Every assertion in the upgrade suite reads the
catalogue or the data instead.

**Bump it when** a migration must not be skipped by an older runtime. Do not
bump for an additive, back-compatible column; there is a worked example of that
judgement in `packages/server-postgres/src/auth/ensure-tables.ts`.

### 5 — `manifest.schemaVersion`

A hash of the compiled table descriptors (`v2:…` since 0.31), emitted into the bundle manifest
and echoed by a generated SDK in the `x-corabase-schema` header
(`SCHEMA_VERSION_HEADER`). It exists so the platform can say "this app was built
against an older schema" instead of failing mysteriously at the first request.

`cora generate-sdk` writes the value into `schema.meta.ts`; pass it to the
client to send it:

```typescript
import { SCHEMA_VERSION } from "./generated/sdk/schema.meta";

const corabase = createCorabaseClient<Database>({
    baseUrl: "http://localhost:3001",
    tables: tablesDictionary,
    schemaVersion: SCHEMA_VERSION,
});
```

The backend reads that header on every data request. Drift never refuses a
call — an SDK a schema behind is usually still compatible, and shipping the
backend before the frontend is the normal deploy order — but when a request
fails with a 400 or a 404, the error carries the drift as its cause:

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "Unknown field \"authorName\" on table \"posts\"",
    "cause": {
      "code": "CLIENT_SCHEMA_STALE",
      "clientSchema": "v2:0e1c…",
      "serverSchema": "v2:9ab4…",
      "message": "This client was generated against schema v2:0e1c…; this backend serves v2:9ab4…"
    }
  }
}
```

So a renamed column reads as "your SDK is stale, regenerate it" rather than as
a field your own types insist exists. A request that succeeds is never told.
`CLIENT_SCHEMA_STALE` is told to an SDK of 0.43 or later; an older caller reads
the same cause as `SCHEMA_DRIFT`, as it always did (see below).

It covers **tables only** — their compiled descriptors, in which a hook is a
presence flag. A hook's code or a function edit does not change a client's
contract and must not invalidate every generated SDK. Because 0.31 moved the
hash from collections to descriptors, every database stamped `v1:` reports the
change once, with the restamp (boot the schema owner, or `cora db push`), and
every generated SDK reads as stale once.

### Who is calling

Three more identifying signals, none of which gates anything on its own:

- **`GET /api/meta/schema-version`** is unauthenticated and answers with the
  project's `schemaVersion` *and* its `runtime` (`version` and `contract`). A
  CI job comparing its generated SDK against a live project needs no
  credentials, and neither does a client asking which runtime it is talking to.
- **`x-corabase-client: js/<version>`** goes on every request `@corabase/client`
  sends, and as `client` in the realtime socket's `AUTHENTICATE` frame. The
  server refuses nothing for it. It is how a server can tell which SDKs still
  call it before a wire shape changes; a request without it comes from an SDK
  older than 0.43 or from something else.

  It also decides which shape a response takes where a shape changed for 1.0.
  A deployed frontend keeps the SDK it was built with while the runtime under
  it is upgraded, so a server answers a changed shape only to an SDK that reads
  it: `js/<version>` at or above `0.43.0-0` (`NEW_WIRE_SHAPES_SINCE` in
  `@corabase/server`; any 0.43 prerelease and any 1.0 release candidate
  qualify). Everyone else, a caller that sends no header included, is answered
  as before 0.43, through 1.x. What it covers:

  | | An SDK of 0.43 or later | Anyone else |
  | --- | --- | --- |
  | Database behind the code (`42P01`, `42703`) | `DATABASE_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | A stale `x-corabase-schema`, as `cause.code` | `CLIENT_SCHEMA_STALE` | `SCHEMA_DRIFT` |
  | `GET /api/storage/list` | `{ data: { prefixes, items }, meta: { limit, hasMore, nextCursor? } }` | `{ data: { prefixes, items, nextPageToken? } }` |
  | `GET /api/storage/metadata/` naming no object | `404` envelope, `NOT_FOUND` | `404 { data: null, fileNotFound: true }` |
  | `DELETE /api/storage/file/` naming no file | `400` envelope, `BAD_REQUEST` | `200 { message: "No file to delete" }` |
  | Socket `error` frame | `payload.error` is `{ message, code }`; routing fields at the top only | `payload.error` a bare string when there is no code, repeated as a top-level `error`; `channel` in `payload` too |
  | Socket `ERROR` frame about a channel | `channel` at the top only | `channel` at the top and in `payload` |

  The socket decides by the `client` of the `AUTHENTICATE` frame; a socket that
  has not signed in is answered as before 0.43. Request names are not gated:
  a server reads the 1.0 spelling and the one before it (`limit` and
  `maxResults`, `after` and `pageToken` on a storage listing; `vectorSearch`
  and `vector_search`, `vectorDistance` and `vector_distance`,
  `vectorThreshold` and `vector_threshold`, `onConflict` and `on_conflict` on
  the data API). The envelope and the socket error frame are published as JSON
  Schemas: `https://corabase.dev/schemas/error-envelope.json` and
  `https://corabase.dev/schemas/socket-error-frame.json`.
- **`User-Agent: corabase-cli/<version>`** goes on every `cora cloud` request.
  The control plane's wire format runs ahead of what is published to npm, so it
  needs to be able to answer an old client with `CLI_TOO_OLD` and the minimum
  version — which it can only do for a caller that says who it is.

### 6 — Derived database identifiers

Every name this framework works out for itself rather than being told: a foreign
key column, a foreign key constraint, a junction table and its two key columns, an
enum type, a policy name, a `camelCase` column key's `snake_case` column. Since
0.31 tables are declared with `defineTable`, which derives exactly the names a
collection derived for an equivalent schema; `cora migrate collections-to-tables`
proves it per project by comparing the generated SQL byte for byte.

> **A derived identifier is frozen the moment a release emits it.**

Not "frozen until the next major" — frozen. The reasoning is different from the
other five contracts, and stronger. Those are versioned, so a mismatch can be
*detected* and refused. This one cannot: the name is written into a customer's
database on the day they deploy, and there is no version stamp on a column. Every
database provisioned by every release that ever shipped carries whatever it
derived, and no code in this repository can reach in and rename them all.

0.13 is the worked example. `generateForeignKeyName` learned to singularize
properly — `categorie_id` → `category_id`, `addres_id` → `address_id` — which is
unambiguously the better derivation, and it broke every aged database that had an
irregular plural. Boot-ensure migrated the column, so the data survived; the
project's checked-in `schema.generated.ts` did not, and the boot died on a column
that existed. Three commits, a new seam test, and a permanent entry in the upgrade
notes, in exchange for a nicer-looking column name nobody had asked about.

**If a derivation is genuinely wrong**, it changes for tables created
*afterwards*, behind a naming strategy recorded in the project — never
retroactively, and never as a side effect of improving the function underneath.

**The one legitimate override** is a change that makes the code agree with a name
the database *already has*. The worked example is identifier truncation: Postgres
silently cuts an identifier to 63 bytes, so a longer derived constraint name was
never the name in the catalogue — the derivation was describing an object that
did not exist under that spelling, and boot-ensure re-issued `ADD CONSTRAINT` on
every single boot because its comparison could never match. Truncating at
construction changes what this repo *derives* and changes nothing about what any
deployed database *contains*. That is the test to apply: not "is the new name
better", but "does any existing database have to change".

The other case where a name may change is a set of names that could never all
exist. A rule spanning several operations on a table of 42 bytes or more derived
`<table>_default_admin_write_insert`, `_update` and `_delete`, and all three cut to
the same 63 bytes. Postgres stored one policy, DELETE, and refused every admin
INSERT and UPDATE. Only when a rule's names collide like this are they derived
suffix-first, as `<head>_<hash8>_<op>`. Every name that works today keeps its
spelling. The next boot or push drops the one truncated policy and creates a
policy for each operation.

Two names of this kind are in every database that has search columns:
`rebase_search_text` and `rebase_search_unaccent`, functions in `public` that the
columns' own expressions call. They keep those names.

The one thing that is always safe is to *recognise* an old name in order to
migrate it: `legacyForeignKeyName` exists to be detected, never to be generated,
and the baseline pins those detections too. Dropping one silently un-migrates
every database still carrying that spelling.

**The gate.** `tooling/scripts/derived-names.mts` runs a naming-stress fixture — irregular
plurals, an `ss` ending, an acronym, a junction off a plural slug, explicit
overrides, a slug long enough to truncate — through both producers of schema DDL,
and renders every identifier either one names:

```bash
pnpm check:derived-names
```

A changed or removed line fails as a contract break, with the old and new spelling
side by side. A purely additive change also fails, but with "regenerate" — so the
baseline cannot drift underneath anyone.

It also pins that `cora db push` and the managed runtime's boot-ensure derive
the *same* names, which is a second contract hiding inside the first: they compile
the same tables through different code, and a project pushed once and booted
later must not end up with two schemas.

## What is *not* frozen

Said plainly, so nobody infers a promise that was never made:

- Before 1.0, the authored TypeScript API — `defineTable` and `customizeTable`, `initializeCorabaseBackend`
  options, admin props, SDK method names. 0.31 replaced collections with tables in a
  minor, with a codemod that proves the generated SQL unchanged. Breaking changes land in minors and
  are announced in the changelog. From 1.0, the names in
  [What 1.0 promises](#what-10-promises) are frozen.
- `@corabase/studio` beyond `CorabaseStudio` and its config, `@corabase/mcp`,
  `@corabase/inference`, `@corabase/plugin-*` — these move fastest and have the
  fewest consumers.
- Anything under a package's `src/` that is not re-exported from its barrel.
  `packages/client/src/index.ts` carries a note explaining that its export list
  is curated precisely so an internal export cannot become public by accident.
- The database schema of *your* tables. That is yours; Corabase only owns the
  `cora` schema, with `rebase` beside it once a database has moved from that
  name (0.40) — the compatibility schema holding the old names — and, on a
  database provisioned before 0.13, the old `auth` schema until boot retires it.

## The gates that hold these

None of the above is a convention — each has a test that fails when it breaks:

| Gate | What it pins |
|---|---|
| `pnpm verify:corpus` | every bundle shape ever shipped, booted on today's runtime. Fixtures in `tests/fixtures/bundles/` are **hand-authored and frozen** — a fixture the builder regenerates moves whenever the builder moves |
| `pnpm verify:selfhost` | a real bundle built, folded, booted and fetched as a browser would |
| `upgrade-e2e.test.ts` | old database schemas (`schema-snapshots/`) met by the current runtime |
| `tests/e2e/tests/cli-init-e2e.ts` | a scaffolded project installed from **real tarballs**, not workspace links |
| `tests/e2e/tests/client-sdk-e2e.ts` | the end-user path: register → sign in → RLS-scoped reads → refresh → storage → realtime |
| `pnpm check:derived-names` | every column, constraint, junction, enum and policy name the framework derives — and that boot and `db push` derive them identically |
| `pnpm rls:check` | the generated schema's policies |
| `pnpm check:api-surface` | every export, and its members, of the five packages the image supplies — `@corabase/server`, `types`, `client`, `common`, `utils` — plus three subpaths, `@corabase/server/functions`, `@corabase/server/schema` and `@corabase/common/migrate`, against the eight sections of `contracts/server.api.txt`. These are the packages `infra/docker/entrypoint.mjs` symlinks over a deployed bundle's own copies, so removing an export from one is not a compile error for anyone — it is a boot failure across the fleet, during a rollout nobody asked for |
| `pnpm check:surfaces` | a baseline per public surface in `contracts/surfaces/`: `http.txt` (routes, query names, error codes), `wire.txt` (headers, cookies, socket frames, webhook deliveries, roles, the `cora.*` SQL functions, API key prefixes), `cli.txt` (commands and flags), `config.txt` (`corabase.json` keys), `env.txt` (environment variables) and `deprecated.txt` (aliases editors cannot see), which must stay empty and fails when it is not. In the others a removal fails, locally and in CI, until it is banked on purpose; an addition is written into the file and warned about in CI. See [Not yet gated](#not-yet-gated) |
| `pnpm check:surfaces:exports` | the built `.d.ts` exports of `@corabase/app`, `cms`, `server-postgres`, `studio` and `ui`, against `contracts/surfaces/exports.txt`, and every JavaScript export of the five packages the image supplies, the names hidden from their types included, against `runtime-exports.txt`. Enforced like the above. It runs after the build and refuses a stale `dist` |
| `pnpm check:surfaces:recorded` | the shape of what a running server answers, recorded on PGlite: `responses.txt` (keys and JSON types of the HTTP answers and socket frames, for an SDK below 0.43 and one from it), `cli-json.txt` (what a command prints under `--json` when it succeeds) and `cora-tables.txt` (the tables and columns of the `cora` schema, held because an older server may be running on the same database). A key that goes or changes type fails, a new one passes until it is recorded. `pnpm test` runs the same three tests. See [Not yet gated](#not-yet-gated) |
| `pnpm test:gates` | the gates' own tests, over fixtures — eighty-two files, `check:api-surface` and the release-bump check below among them — so a gate that stops seeing what it guards fails here. One of them holds this page: `compatibility.test.mjs` compares its tables with the baselines above. `check:api-surface` spent its whole life unable to see a member disappear from `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | that the bump level a release ships under matches what the release did to the baselines above — run by `publish.yml` before the changelog is stamped |
| saas CI | the control plane built against this repo's `main`, on its own pushes and nightly |

**Record a bundle fixture and a schema snapshot once per release.** The value of
both corpora is entirely in how far back the oldest one goes, and neither can be
backfilled after the fact.

### Not yet gated

The table above is what holds. These are the parts of the policy nothing holds
yet, listed so that nobody reads a promise into them:

- **The recorded shapes stop where the recording does.**
  `check:surfaces:recorded` compares the answers of a fixed scenario, so a key
  that appears only in a case the scenario does not reach is held by nothing.
  `/mcp`, the `/api/oauth` flow, resumable uploads, sign-in through a provider
  and `/metrics` are not in it, nor is most of `/api/admin`. `cli-json.txt`
  lists the commands it does not record, most of `cora cloud` among them.
- **The SDK's sign-in calls are held by name only.** Their arguments and answers are
  inferred from the function that builds them, so no baseline lists them.
- **`data:stage` and `defineFunction`'s `admitScopes` are experimental.** They
  serve the review queue, which is not published yet, and may still be renamed.
- **Fixes reach the latest minor only.** No older minor receives fixes,
  security fixes included. The deprecation window is the two-release rule in
  [What 1.0 promises](#what-10-promises).
- **A CI release records neither corpus.** The publish workflow records no bundle
  fixture and no schema snapshot; only the local release script tries, and it
  warns rather than stops when it cannot. 0.18 through 0.21 have no recorded
  project snapshot.

## Changing a contract

1. Decide which of the six it is. Most changes are none of them — but "none of
   the six" does not mean "uncontroversial". Removing or renaming an export of
   `@corabase/server`, or a member of one, is none of the six and is the single
   most dangerous change in the repository, because the code it breaks is already
   built and will not be recompiled. `pnpm check:api-surface` is what holds that
   line, and [What 1.0 promises](#what-10-promises) says which names are frozen.
2. Add a fixture or snapshot for the **old** shape first, and watch it pass.
3. Make the change and bump the constant.
4. Confirm the old fixture still passes, or that it now fails *with the message
   a user would need*. Both are valid outcomes; silence is not.
5. For contract 3, plan the rebuild of every deployed bundle before merging.
6. Contract 6 is the exception to steps 3 and 4: there is no constant to bump and
   no version to refuse on, because a column carries no version stamp. The step
   that replaces them is deciding not to make the change — see the section above
   for what the alternative looks like.

## Related

- [Upgrading](/docs/upgrading/) — what actually broke, release by release
- [Changelog](/docs/changelog/) — every change, including the ones that broke nothing
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — contract 3 — the bundle format a deployed project is already built against
