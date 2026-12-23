---
slug: docs/compatibility-gates
title: Compatibility gates
description: The tests that hold what Corabase promises across versions, what no test holds yet, and the steps for changing a versioned contract.
---

The tests that hold what [Compatibility](/docs/compatibility/) promises, and the steps for
changing a contract. This page is for people who work on Corabase itself.

None of the promises in [Compatibility](/docs/compatibility/) is a convention — each has a test that fails when it breaks:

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
| `pnpm check:surfaces` | a baseline per public surface in `contracts/surfaces/`: `http.txt` (routes, query names, error codes), `wire.txt` (headers, cookies, socket frames, webhook deliveries, roles, the `cora.*` SQL functions, API key prefixes), `cli.txt` (commands and flags), `config.txt` (`corabase.json` keys), `env.txt` (environment variables), `sdk.txt` (the client: every member reachable from what `@corabase/client` exports, at any depth, with its parameters, options and answers), `authoring.txt` (the same for backend code: `corabase`, what a function, a hook, a cron and a job are handed, the schema builders) and `deprecated.txt` (aliases editors cannot see), which must stay empty and fails when it is not. In the others a removal fails, locally and in CI, until it is banked on purpose; an addition is written into the file and warned about in CI. See [Not yet gated](#not-yet-gated) |
| `pnpm check:surfaces:exports` | the built `.d.ts` exports of `@corabase/app`, `cms`, `server-postgres`, `studio` and `ui`, against `contracts/surfaces/exports.txt`, and every JavaScript export of the five packages the image supplies, the names hidden from their types included, against `runtime-exports.txt`. Enforced like the above. It runs after the build and refuses a stale `dist` |
| `pnpm check:surfaces:recorded` | the shape of what a running server answers, recorded on PGlite: `responses.txt` (keys and JSON types of the HTTP answers and socket frames, for an SDK below 0.43 and one from it), `cli-json.txt` (what a command prints under `--json` when it succeeds) and `cora-tables.txt` (the tables and columns of the `cora` schema, held because an older server may be running on the same database). A key that goes or changes type fails, a new one passes until it is recorded. `pnpm test` runs the same three tests. See [Not yet gated](#not-yet-gated) |
| `pnpm test:gates` | the gates' own tests, over fixtures — eighty-four files, `check:api-surface` and the release-bump check below among them — so a gate that stops seeing what it guards fails here. One of them, `compatibility.test.mjs`, compares the tables of [Compatibility](/docs/compatibility/) with the baselines above. `check:api-surface` spent its whole life unable to see a member disappear from `const corabase` |
| `node tooling/scripts/check-release-bump.mjs` | that the bump level a release ships under matches what the release did to the baselines above — run by `publish.yml` before the changelog is stamped |
| saas CI | the control plane built against this repo's `main`, on its own pushes and nightly |

**Record a bundle fixture and a schema snapshot once per release.** The value of
both corpora is entirely in how far back the oldest one goes, and neither can be
backfilled after the fact.

## Not yet gated

The table above is what holds. These are the parts of the policy nothing holds
yet, listed so that nobody reads a promise into them:

- **The recorded shapes stop where the recording does.**
  `check:surfaces:recorded` compares the answers of a fixed scenario, so a key
  that appears only in a case the scenario does not reach is held by nothing.
  `/mcp`, the `/api/oauth` flow, resumable uploads, sign-in through a provider
  and `/metrics` are not in it, nor is most of `/api/admin`. `cli-json.txt`
  lists the commands it does not record, most of `cora cloud` among them.
- **A release's bump level does not read `sdk.txt` or `authoring.txt`.** A line
  there is a whole signature, so a new optional argument changes it as a break
  does. Whoever banks a changed line decides which it is, and writes the
  `### Breaking` entry when it is one.
- **`data:stage` and `defineFunction`'s `admitScopes` are experimental.** They
  serve the review queue, which is not published yet, and may still be renamed.
- **Fixes reach the latest minor only.** No older minor receives fixes,
  security fixes included. The deprecation window is the two-release rule in
  [What 1.0 promises](/docs/compatibility/#what-10-promises).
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
   line, and [What 1.0 promises](/docs/compatibility/#what-10-promises) says which names are frozen.
2. Add a fixture or snapshot for the **old** shape first, and watch it pass.
3. Make the change and bump the constant.
4. Confirm the old fixture still passes, or that it now fails *with the message
   a user would need*. Both are valid outcomes; silence is not.
5. For contract 3, plan the rebuild of every deployed bundle before merging.
6. Contract 6 is the exception to steps 3 and 4: there is no constant to bump and
   no version to refuse on, because a column carries no version stamp. The step
   that replaces them is deciding not to make the change — see
   [Derived database identifiers](/docs/compatibility-contracts/#6--derived-database-identifiers)
   for what the alternative looks like.
