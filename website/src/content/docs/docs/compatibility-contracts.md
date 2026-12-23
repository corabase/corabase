---
slug: docs/compatibility-contracts
title: Versioned contracts
description: The six versioned contracts between a Corabase project, its bundle, the runtime and its database — what each number means, how a mismatch fails, and when it is bumped.
---

The six contracts of [Compatibility](/docs/compatibility/#the-versioned-contracts), one by
one: what each number means, what happens when two sides disagree, and when it is bumped.

## 1 — `corabase` in `corabase.json`

A semver range, read like `engines` in a `package.json`: which runtime versions
this project accepts. Named `corabase` rather than `runtime` deliberately, because
`runtime` already means *who owns the process* (`managed` | `custom`) on an app. A
manifest written before the rename to Corabase says `rebase`, which is still read.

## 2 — `BUNDLE_FORMAT_VERSION` (currently 3)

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

## 3 — `RUNTIME_CONTRACT_VERSION` (currently 1)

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

## 4 — `AUTH_SCHEMA_VERSION` (currently 3)

Stamped into `cora.schema_meta` and compared at boot. A runtime **refuses to
start** against a database migrated by a newer framework version, rather than
operating on a shape it does not understand — during a rolling deploy that is
the difference between half the fleet erroring and half the fleet corrupting.
A runtime that is already running when a newer one migrates the database goes on
serving: `/health` stays at 200 and says `notices: ["auth_schema_newer"]`.
Two more notices name the state of the database itself: `database_read_only` and
`database_disk_full`.

Forward migration is automatic: `ensureAuthTablesExist` brings an older database
up. Note that this migration block is deliberately wrapped in `try/catch` and
logs rather than throwing — a limping boot beats a crash loop — so **"it
booted" proves nothing**. Every assertion in the upgrade suite reads the
catalogue or the data instead.

**Bump it when** a migration must not be skipped by an older runtime. Do not
bump for an additive, back-compatible column; there is a worked example of that
judgement in `packages/server-postgres/src/auth/ensure-tables.ts`.

## 5 — `manifest.schemaVersion`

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

## 6 — Derived database identifiers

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

## Related

- [Compatibility](/docs/compatibility/) — what 1.0 promises, and what is not frozen
- [Compatibility gates](/docs/compatibility-gates/) — the tests that hold these contracts
- [Runtime & Bundles](/docs/architecture/runtime-and-bundles/) — how a bundle and a runtime meet
