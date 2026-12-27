---
title: "Recipe: Migrating from Supabase"
sidebar_label: Migrating from Supabase
description: "Move a Supabase project to Corabase: convert the schema with one command, copy the accounts, rows and files keeping user ids, port edge functions, and deploy, all from the CLI."
---

## Overview

This moves a Supabase project (tables, row-level security, SQL functions and
triggers, users, storage buckets, edge functions) to a Corabase project,
locally first and then on [Corabase Cloud](/docs/deployment/cloud/). To keep
running on the Supabase database instead of leaving it, see
[Supabase](/docs/deployment/existing-database/#supabase) on the
existing-database page.

## 1. Convert the schema

`cora migrate supabase` reads your `supabase` folder and writes a new Corabase
project in `my-app`:

```bash
cora migrate supabase ./supabase my-app --dry-run   # the report only
cora migrate supabase ./supabase my-app
```

If the database has changes that no migration holds, give its connection string
instead of the folder (Supabase's dashboard: Connect → Direct connection, as the
`postgres` role). Either way the source is only read. The
[command's page](/docs/cli/migrate-supabase/) lists what it converts and how.

Ids stay `uuid`, and accounts keep theirs. No table ends up more open than it
was: one whose policy could not be translated exactly is closed to everyone but
administrators.

## 2. Read the report

`my-app/SUPABASE-MIGRATION.md` lists under "Needs a person" what is closed or
switched off until you decide: write the rules those tables should have, and port the functions that
used Supabase's own schemas or `pg_net` (a
[custom function](/docs/backend/custom-functions/) suits those better).

Its "Next steps" has the commands of steps 3 and 4 with your own schemas and
triggers filled in. Where they differ from this page, run the report's.

## 3. Create the new database

```bash
cd my-app
pnpm install
cora db push
```

With no `DATABASE_URL`, this uses the project's own development database. Set it
to a new, empty database when you move there, and never to the Supabase one: a
push changes the database it is given.

The push creates the tables, runs the SQL files in `backend/sql`, then creates
the policies. Use it the first time, not `cora db generate` and
`cora db migrate`: a migration does not run `backend/sql`.

A function the browser called with `supabase.rpc('fn')` is declared with
[`defineRpc`](/docs/backend/rpc/), beside the tables. It is then served at
`POST /api/rpc/<name>` and runs as the caller under row-level security, so a
`SECURITY DEFINER` function behaves as it did on Supabase:

```ts
// backend/schema/rpc.ts, exported from backend/schema/index.ts
import { defineRpc, json } from "@corabase/server/schema";

export const getPublicProposal = defineRpc("get_public_proposal", {
    access: "public",                         // supabase's anon key; "authenticated" for signed-in only
    args: { token: json.string().required() } // validated before the function runs
});
```

```ts
// in the browser: supabase.rpc("get_public_proposal", { token })
const proposal = await corabase.rpc("get_public_proposal", { token });
```

Only declared functions are callable, and every `public` one is rate-limited.
One that writes needs `write: true`.

## 4. Copy the data, keeping user ids

Keep the Supabase user ids, so every `owner_id` still points at its user:
import the users first, with their ids, then the application tables.
`cora users import` creates the accounts under the ids they had, with their
Supabase password hashes when you pass `--password-hashes bcrypt`, sends no
email, and skips one whose id or email is already there, so it can be run
again. It reaches Corabase Cloud like every other `cora users`
command (`--project <slug>`, or `--cloud` in a linked directory).

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
psql "$SUPABASE_DB_URL" -c "\copy (select id, email, created_at, email_confirmed_at is not null as email_verified, encrypted_password from auth.users where deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '') to users.csv csv header"
cora users import users.csv --password-hashes bcrypt --dry-run
cora users import users.csv --password-hashes bcrypt
rm users.csv
```

It reports each account as created, skipped or failed with the reason, and
exits 1 when any failed. See [Importing accounts](/docs/cli/project/#importing-accounts)
for the columns it reads (`display_name` and `roles` too).

Then the application tables, with `pg_dump` against the source and the
target. `TARGET_URL` is the new database's connection string: your
`DATABASE_URL`, or on Corabase Cloud the `connectionString` that
`cora cloud db connect --reveal` prints while it runs.

The export leaves out accounts that are banned, deleted, guests or without an
email: imported, a banned one could sign in again. The first two commands below
add them switched off, so the rows that point at them load. One with no email
gets a placeholder address. `cora users update <id> --enable` switches one on.

```bash
SUPABASE_DB_URL="postgresql://postgres:<password>@db.<project-ref>.supabase.co:5432/postgres"
TARGET_URL="postgresql://…"   # the new database: your DATABASE_URL, or the tunnel's URL on Corabase Cloud
psql "$SUPABASE_DB_URL" -Atc "select format('insert into cora.users (id, email, created_at, email_verified, disabled_at) values (%L, %L, %L, %L, now());', id, coalesce(nullif(email, ''), id || '@anonymous.local'), coalesce(created_at, now()), email_confirmed_at is not null) from auth.users where not (deleted_at is null and (banned_until is null or banned_until < now()) and coalesce(email, '') <> '')" > left-out.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f left-out.sql
pg_dump "$SUPABASE_DB_URL" --data-only --rows-per-insert=500 --schema=public --no-owner > data.sql
psql "$TARGET_URL" -v ON_ERROR_STOP=1 --single-transaction -f data.sql -c "reset all"
```

Passwords move as their hashes. Supabase stores bcrypt in
`auth.users.encrypted_password`, so each user signs in with the password they
already have, under the same id as before, and their first sign-in replaces the
hash with Corabase's own. An account that had no password (magic link, a
provider) has an empty `encrypted_password` and signs in the way it did. Leave
the column and the flag out to import without passwords: those users sign in
with a magic link, an email code or a password reset.

## 5. Storage

A public Supabase bucket maps to a [storage](/docs/backend/storage/) source
with paths under `public/`, which are served without a token. Copy the objects
with any S3 client, keeping their keys.

## 6. Edge functions

A Deno edge function becomes a [custom function](/docs/backend/custom-functions/)
in `backend/functions/`. The usual substitutions:

| Supabase | Corabase |
|---|---|
| `Deno.serve(handler)` | `defineFunction((app) => app.post("/", handler))` |
| `Deno.env.get("X")` | `requireEnv(c, "X")` inside the handler |
| `createClient(url, serviceRoleKey)` | `corabase.dataAsAdmin` or `corabase.sql` on the server |
| a client with the user's JWT | `getSql(c)`: SQL as the caller, under row-level security |
| `EdgeRuntime.waitUntil(p)` | `waitUntil(c, p)` ([background work](/docs/backend/background-work/)) |

Supabase lets an edge function run for 150 s; Corabase's default is 30 s. A
function that calls an LLM declares its own timeout, which the server caps at
`CORABASE_FUNCTIONS_MAX_TIMEOUT_MS` (300 s by default):

```ts
export default defineFunction((app) => {
    app.post("/", handler);
}, { timeoutMs: 150_000 });
```

Pass `getSignal(c)` to the `fetch` that calls the model, so the call stops
when the request does. See [a function's own timeout](/docs/backend/custom-functions/#timeouts-and-rate-limits).

## 7. Sign-in email

Magic-link and email-code sign-in need an email service. Set `SMTP_HOST`,
`SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` and `SMTP_FROM` (`cora cloud env set`
on Cloud). Without them the route answers 503, and `cora cloud status`
reports `blockedOn: email_not_configured`.

## 8. Deploy

```bash
cora cloud projects create --name my-app --link
cora cloud deploy
```

The deploy applies `backend/sql` as `cora db push` does: the bundle carries
the files, and the new revision's boot runs each new or changed one once, after
the tables and before the policies. A file that fails stops the boot and names
the file, so a mistake in one shows up in the deploy, not in a running app.
