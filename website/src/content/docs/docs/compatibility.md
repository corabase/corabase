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
| REST API + generated SDK | Stable | Routes, query names, headers and cookies have a baseline (`contracts/surfaces/http.txt` and `wire.txt`; a removal fails CI; see [The gates that hold these](/docs/compatibility-gates/)); `client-sdk-e2e` drives register → sign-in → RLS-scoped reads → refresh → storage → realtime end to end |
| Auth — email/password, OAuth, OIDC, magic link, one-time code | Stable | Twelve OAuth providers ship. The auth schema is a versioned contract, stamped and checked at boot |
| Auth — MFA (TOTP) | Beta | Enrolment, verification and recovery work and are tested. Key rotation is implemented for the encryption key, and an admin resets a locked-out user's factor from Studio's user actions (`DELETE /api/admin/users/:uid/mfa`) |
| Row-level security | Stable | The wedge of the product. `pnpm rls:check` audits a live database against fifteen checks, and the RLS e2e suite runs on every push |
| Storage | Stable | Local, S3 and GCS. Default-deny in production since 0.17.0, and the scaffold ships an authorize hook |
| Realtime | **Beta** | Every frame is a read under its subscriber's own RLS scope. Sockets of one user on one list share that read, and a list filtered on a column of the row (`where owner == me`) is only asked when a write can reach it: 5,000 users each watching their own rows cost **one** read per write, ~305 ms to deliver (measured, `tooling/scripts/bench-realtime-fanout.mts`). The limit is a list that RLS alone narrows: one read per distinct user per write, so 5,000 users on the same unfiltered list is 5,000 reads and ~2.6 s for the fan-out to finish. Correct at any scale; filter on the column the policy reads to stay at one read. A list whose read fails is read again until it answers, and lists, channels and presence recover by themselves after a restart of the database or of a server |
| Vector search (pgvector) | Beta | Every vector column gets an HNSW index for cosine distance by default, tunable per column through `col.vector({ dimensions, index })` (method, distances, build parameters) or turned off, which leaves an exact scan. pgvector cannot index a column wider than 2,000 dimensions, so those are left unindexed and scan |
| Offline sync | Beta | Queued writes carry idempotency keys the server honours, and wait through outages, reloads and a sign-in that ran out. The client's tests run random sequences of tabs, outages and changes of account against a model that no write may be lost, doubled or sent as somebody else. Conflicts are last-write-wins per field unless the app passes `onConflict` |
| Entity history | Stable | Snapshot-based, gated by its own suite. A caller sees the entries of the row stored now, not those of an earlier row with the same key |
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
| Client SDK (`@corabase/client`) | `createCorabaseClient` and its options, table CRUD and the query builder, `listen` and `observe`, the auth core (`signUp`, `signInWithEmail`, `signInWithOAuth`, `signOut`, the session), storage, `functions.invoke`, `rpc`, `batch`, `realtime.channel`, the offline config, and the generated `database.types.ts` | The admin plane (users, keys, backups, schema, cron), the Apple JS helpers, `@corabase/codegen`, and the [members marked so in the types](#members-outside-the-promise) |
| Admin (`@corabase/app`, `@corabase/cms`) | `Corabase`, `CorabaseAuth`, `CorabaseCMS`, `CorabaseShell`, `customizeTable` and its option types, the row hooks (`useRows`, `useRow`, `useRowWrites`, `useRowCount`, `useAggregate`), `CollectionPanel`, the record form and detail components, the built-in actions, one slot mechanism, one `FieldProps`, `CorabasePlugin`, the vite plugin's five functions | Context objects (use the `use*` hooks), `cms-types` as a package, `forms`, `app/debug`, saved apps |
| UI kit (`@corabase/ui`) | About 45 components (names and props), `cls`, `ErrorBoundary`, `iconSize`, the token role names | Class output, mixins, icons by name, charts, `VirtualTable` internals |
| CLI | `init`, `dev`, `build`, `start`, `upgrade`, `schema generate`, `schema introspect`, `schema stale`, `db push`, `db generate`, `db migrate`, `generate-sdk`, `doctor`, `verify`, `status`, `skills install`, and their documented flags | Every other command, documented or not: `cora cloud`, `api`, `data`, `users`, `auth`, `api-keys`, `functions`, `cron`, `storage`, `rls`, `logs`, `console`, `mcp`, `migrate`, `eject`, `db branch`, `db backup`, `db restore` and the rest |
| Config and environment | `corabase.json` keys (`$schema`, `corabase`, `apps.*`, `telemetry`), the fixed project paths, the public environment variables, every one the docs document (`DATABASE_URL`, `JWT_*`, `CORABASE_SERVICE_KEY`, `STORAGE_TYPE` with `S3_*` and `GCS_*`, `SMTP_*` and others; the list is `tooling/scripts/env-registry.mjs`), the `cora` schema, the roles `cora_user`, `cora_admin` and `cora_admin_request`, the `x-corabase-*` headers | The internal variables in that registry: undocumented `CORABASE_*` plumbing |

#### Members outside the promise

An object you hold can have a member that is there for our own packages. Those
are tagged `@outsidePromise` in the types, and any release may change them:

<!-- outsidePromise -->
- `auth.handleUnauthorized`: the client's own answer to a 401. Install yours
  with `client.setOnUnauthorized()`.
- `auth.signInWithPlatformToken`: between the admin panel and the platform that
  hosts it.
- `auth.stopAutoRefresh`: part of `client.close()`. To have no scheduled
  refresh, create the client with `auth: { autoRefresh: false }`.
- `CorabaseWebSocketClient`: the class behind `client.ws`. What is promised of
  `client.ws` is the `CorabaseWebSocket` type: `state`, `onStateChange`, `on`,
  `disconnect` and `authenticate`.
- `AuthRepository`: what a database driver implements for the auth routes. An
  auth hook that is handed one can rely on the members `AuthHookRepository`
  names: finding, creating and changing an account, its roles, and ending its
  sessions.
- `DataDriver.key`, `DataDriver.initialised`, `DataDriver.listenCollection`,
  `DataDriver.listenOne`, `DataDriver.subscribeToExternalChanges`,
  `DataDriver.saveMany`, `DataDriver.updateMany`, `DataDriver.updateWhere`,
  `DataDriver.deleteWhere`, `DataDriver.refreshView`, `DataDriver.delete`,
  `DataDriver.deleteAll`, `DataDriver.updateRelationPivot`,
  `DataDriver.deleteMany`, `DataDriver.batchWrite`,
  `DataDriver.recordingOutcome`, `DataDriver.checkUniqueField`,
  `DataDriver.count`, `DataDriver.readTogether`, `DataDriver.sql`,
  `DataDriver.scanStoredRows`, `DataDriver.scanOtherTables`,
  `DataDriver.serveStoredRows`, `DataDriver.isFilterCombinationValid`,
  `DataDriver.currentTime`, `DataDriver.delegateToCMSModel`,
  `DataDriver.cmsToDelegateModel`, `DataDriver.needsInitTextSearch`,
  `DataDriver.restFetchService`, `DataDriver.checksRowPreconditions`: between
  the server and its driver. A function or a hook that is handed a driver can
  rely on `fetchCollection`, `fetchOne`, `save` and `admin`. To count, change
  or delete rows otherwise, a hook has `context.data`, a function has
  `getSql(c)`, and both have `corabase.dataAsAdmin`.
- `QueuedMutation.generatedId`, `QueuedMutation.mintedIds`,
  `QueuedMutation.parts`, `QueuedMutation.rollback`,
  `QueuedMutation.schemaVersion`, `QueuedMutation.sent`,
  `QueuedMutation.unservedSince`, `PendingMutation.generatedId`,
  `PendingMutation.mintedIds`, `PendingMutation.parts`,
  `PendingMutation.rollback`, `PendingMutation.schemaVersion`,
  `PendingMutation.sent`, `PendingMutation.unservedSince`, `MutationRollback`:
  how the offline queue replays a write. An `OfflineStore` of your own keeps an
  entry whole and hands it back as it was.
- `DatabaseAdapter.defaultAuthTable`, `DatabaseAdapter.destroy`,
  `DatabaseAdapter.ensureRlsRuntime`, `DatabaseAdapter.ensureSqlFiles`,
  `DatabaseAdapter.ensureTablePolicies`,
  `DatabaseAdapter.finalizeSecurityPosture`, `DatabaseAdapter.getAdmin`,
  `DatabaseAdapter.holdProvisioningLock`, `DatabaseAdapter.initializeAuth`,
  `DatabaseAdapter.initializeDriver`, `DatabaseAdapter.initializeHistory`,
  `DatabaseAdapter.initializeRealtime`, `DatabaseAdapter.initializeWebsockets`,
  `DatabaseAdapter.readTablesSchemaVersion`,
  `DatabaseAdapter.stampTablesSchemaVersion`, `DatabaseAdapter.type`,
  `DatabaseAdapter.verifyConnection`: between the server and its driver. What
  `createPostgresAdapter()` returns goes whole into the `database` option, and
  you can call its `ensureTableSchema` before you open the driver yourself.
- `DatabaseAdmin.aroundSchemaChange`, `DatabaseAdmin.describeUnmappedTables`,
  `DatabaseAdmin.executeSqlTransaction`, `DatabaseAdmin.fetchApplicationRoles`,
  `DatabaseAdmin.fetchAvailableDatabases`, `DatabaseAdmin.fetchAvailableRoles`,
  `DatabaseAdmin.fetchCurrentDatabase`, `DatabaseAdmin.fetchTableMetadata`,
  `DatabaseAdmin.fetchUnmappedTables`, `DatabaseAdmin.listen`,
  `DatabaseAdmin.openSqlCursor`, `DatabaseAdmin.planSchemaChange`,
  `DatabaseAdmin.planSchemaReconcile`, `DatabaseAdmin.poolStats`,
  `DatabaseAdmin.probe`, `DatabaseAdmin.runSqlScript`,
  `DatabaseAdmin.sampleHealth`, `DatabaseAdmin.syncCompatibilitySchema`: what
  the server and Studio ask of the database. On `driver.admin` you can rely on
  `executeSql`, `createBranch`, `listBranches`, `getBranchInfo`, `diffBranch`,
  `mergeBranch` and `deleteBranch`.
- `BackendBootstrapper`, `InitializedDriver`, `RealtimeProvider`: how a driver
  is opened and how it serves realtime. A realtime transport of your own is a
  `ChannelBus`.
- `ApiKeyStore`, `CronStore`: the server's own tables of API keys and cron runs.
  To manage them, use the client and the CLI.
- `HistoryService`: what a driver implements for row history, and what
  `backend.history.historyService` is. To turn history on, use the `history`
  option.
- `base64Of`, `bytesOf`, `BYTES_TAKEN`: how the server and its driver read and
  write a `bytea`, exported by `@corabase/server`. In your own code, `Buffer.from(value, "base64")`
  and `buffer.toString("base64")` do the same.
- `NavigationViewInternal`, `NavigationViewRowInternal`,
  `NavigationViewCollectionInternal`, `NavigationViewRowCustomInternal`: how the
  admin panel reads its own addresses. To open a row from your own code, use
  `useSidePanel()`.
- `PostgresDriverInternals.registry`, `PostgresDriverInternals.provisioned`,
  `PostgresDriverInternals.rls`, `PostgresDriverInternals.adminPoliciesLive`,
  `PostgresDriverInternals.adminRequestPoliciesLive`,
  `PostgresDriverInternals.managedTables`,
  `PostgresDriverInternals.unprotectedTables`,
  `PostgresDriverInternals.rlsEnforcement`,
  `PostgresDriverInternals.provisionCdcForTables`,
  `PostgresDriverInternals.exposedInternalTables`,
  `PostgresDriverInternals.exposedInternalRevokes`,
  `PostgresDriverInternals.onTablesRefreshed`,
  `PostgresDriverInternals.withholdUnprotectedTables`: what the Postgres
  driver keeps for its own boot. `db`, `readDb`, `realtimeService`, `driver`
  and `poolManager`, which `openPostgresDriver()` gives you beside them, are
  inside.
- `PostgresBackendDriver.source`, `PostgresTableRegistry.declaredTables`,
  `PostgresTableRegistry.refuseOpenTables`,
  `PostgresTableRegistry.refuseWithheldSearch`,
  `PostgresTableRegistry.withholdAsIn`, `PostgresTableRegistry.withholdSearch`, `RealtimeService.listFilterFields`,
  `RealtimeService.narrowsListsOn`, `RealtimeService.resyncSubscriptions`: how the
  Postgres driver's own parts work together.
- `CallerSqlOptions.rowsOf`, `RowPrecondition.onlyPresence`: between the
  server's routes and its driver.
- `RowTableCellProps.notice`: between the cells of the panel's own table.
<!-- /outsidePromise -->

If you implement one of these types, a driver or a store, any minor can add a
member you have to write.

#### Types you implement yourself

These are inside the promise, and your code implements them. Until 2.0, a member
we add to one of them, or to what its methods return, is optional, so what you
wrote keeps compiling:

<!-- implemented -->
- `AuthAdapter`, for [your own sign-in](/docs/backend/auth-adapters/)
- `UserManagementAdapter`, the `userManagement` of an `AuthAdapter`
- `StorageController`, for [a file store of your own](/docs/backend/storage/)
- `EmailService`, the `email` of a stand-in for `corabase` in your tests
- `RateLimitStore`, the `store` of the `rateLimit` option
- `ChannelBus`, for [a realtime transport](/docs/backend/realtime-transports/#writing-your-own-transport)
- `OfflineStore`, for [the offline database](/docs/sdk/offline/)
- `AuthStorage`, where the client keeps the session
<!-- /implemented -->

#### The HTTP routes, path by path

A path ending in `/*` stands for itself and everything below it, and the longest
path that fits decides. Every route the server registers falls under one of
these, and a test holds the table to `contracts/surfaces/http.txt`.

| Path | At 1.0 | Why it is outside |
|---|---|---|
| `/api/auth/*`, `/api/data/*`, `/api/storage/*`, `/api/functions/*`, `/api/rpc/*` | Frozen | |
| `/health`, `/api/health`, `/livez`, `/.well-known/jwks.json` | Frozen | |
| `/api/auth/keys/*`, `/api/data/:slug/:id/history/*` | Outside | Personal API keys, and row history with its revert: their fields are still spelled in snake_case |
| `/api/auth/platform-signin`, `/api/auth/platform-revoke` | Outside | Called by the hosting platform |
| `/api/admin/*` | Outside | The admin panel's and Studio's own routes |
| `/api/cron/*`, `/api/logs/*`, `/api/schema-editor/*` | Outside | Where these admin routes were before they moved under `/api/admin` |
| `/api/meta/*`, `/api/schema/*`, `/api/docs`, `/api/swagger` | Outside | They describe the project to tools and people. The routes in the OpenAPI document are frozen where this table says so; the document's own form is not |
| `/api/push/*` | Outside | Not settled yet |
| `/metrics/*` | Outside | Metric names and labels follow what is measured |
| `/mcp`, `/api/oauth/*`, `/.well-known/oauth-authorization-server`, `/.well-known/oauth-protected-resource/*` | Outside | They follow the Model Context Protocol and its sign-in standard |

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
[The gates that hold these](/docs/compatibility-gates/)).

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
existing rows, derived names) are never renamed: see
[contract 6](/docs/compatibility-contracts/#6--derived-database-identifiers).

### Decided as they are

The API audit found shapes that no decision changes. Each is frozen as it is at
1.0, or outside the promise where the table above says so:

| Finding | At 1.0 |
|---|---|
| `count`, `aggregate`, `query` and `bulk` share the `/:slug/:id` space, so a row whose text key is one of those words cannot be read by id | Frozen as is |
| OAuth provider ids mount at `/auth/<id>` with no reserved-name check | Frozen as is |
| A realtime channel (broadcast, presence, retained history) is open to every client that can name it | Frozen as the default. Rules for who may join can be added in 1.x, for projects that ask for them |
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

How each one behaves, and when it is bumped, is in
[Versioned contracts](/docs/compatibility-contracts/).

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

## Related

- [Versioned contracts](/docs/compatibility-contracts/) — the six contracts one by one, and when each is bumped
- [Compatibility gates](/docs/compatibility-gates/) — the tests that hold this page, and how to change a contract
- [Upgrading](/docs/upgrading/) — what actually broke, release by release
- [Changelog](/docs/changelog/) — every change, including the ones that broke nothing
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — contract 3 — the bundle format a deployed project is already built against
