---
title: "CLI: Migrate from Supabase"
sidebar_label: Migrate from Supabase
description: "cora migrate supabase turns a Supabase database or a supabase/migrations folder into a Corabase project: tables, policies, accounts, buckets, functions and triggers, with a report of what needs a person."
---

## Overview

`cora migrate supabase` reads a Supabase project's schema and writes a Corabase
project from it, with a report of what was converted, what needs a person and
what could not be carried.

```bash
cora migrate supabase ./supabase my-app --dry-run
```

```bash
cora migrate supabase ./supabase my-app
```

It converts the schema. The accounts, rows and files are not copied; the
[migration recipe](/docs/recipes/migrate-from-supabase/) covers those, edge
functions and the deploy.

## The source

The first argument is one of:

- **A `supabase` or `supabase/migrations` folder.** The migrations run in a
  Postgres inside the command's own process, and `config.toml` says which
  schemas the API served and which buckets exist. `seed.sql` is not read. A
  migration that does not run stops the command with its file and line, and
  nothing is written.
- **A connection string**, as the `postgres` role. Use this when the database
  has changes no migration holds. The connection is encrypted unless the URL says
  `sslmode=disable` or names this machine. Supabase signs its own certificates,
  so one is checked only with `sslmode=verify-full&sslrootcert=<file>`.

The source is only read. A database gets one read-only transaction, which is
rolled back.

The second argument is the project's directory (`./corabase-app` by default). A
new one is scaffolded first. In an existing Corabase project the new files are
added. The accounts, storage and resources files `cora init` wrote are replaced
if nobody has edited them. If any other file is already there with other
contents, the command names it and writes nothing, unless you pass `--force`,
which keeps your version as `<file>.before-migration`. An existing `.env` is
never changed.

## Options

| Option | What it does |
|---|---|
| `--dry-run` | Prints the report and writes nothing |
| `--json` | Prints the report as one JSON document |
| `--force` | Replaces files the project already has, keeping a copy of each. `backend/schema/index.ts` is merged, not replaced |
| `--expose-schema <name>` | Lets requests reach this schema's tables too, under their policies. Repeat it for several |

The command exits 0 when it wrote the project (or, with `--dry-run`, planned it),
even when things are left for a person. A script reads `items` in `--json` and
looks for an `outcome` of `needs-a-person` or `not-carried`. It exits 1 when
nothing was written.

## What it writes

| In Supabase | In the project |
|---|---|
| Tables, relations, checks, plain indexes | `backend/schema/<table>.ts` |
| Policies | the table's `rls` |
| `auth.users` | an accounts table: `cora.users`, or `cora.auth_users` when the source has a table called `users` |
| Functions and triggers | `backend/sql/10-functions.sql` and `20-triggers.sql` |
| Other indexes, `EXCLUDE` constraints, multi-column foreign keys, defaults that call a function | `backend/sql/30-constraints.sql` |
| Turning the carried triggers off and on around loading the rows | `scripts/before-rows.sql` and `after-rows.sql` |
| Buckets, and the policies on `storage.objects` | `backend/resources.ts` and `backend/storage.ts` |
| What has to be ported by hand | `backend/sql/_drafts.sql`, commented out |
| The report | `SUPABASE-MIGRATION.md` |

Ids stay `uuid`, and accounts keep the ids they had. Where a policy or a
function calls `auth.uid()`, it calls `supabase.uid()` instead: a function the
project owns, in `backend/sql/00-supabase.sql`, that returns `NULL` for a
signed-out caller as Supabase's does. The `supabase` schema and its functions are
yours: keep them, rename them, or drop them once no policy uses them.

## Access rules

No table ends up more open to users than it was. When the command cannot
translate a policy exactly, it lists the policy with its SQL and closes the
table (`rls: "admin-only"`): administrators and the server's own code reach it,
and nobody else does until you write its rules.

A table is closed when:

- a policy reads a token claim Corabase does not carry, such as `app_metadata`;
- a policy calls a function that is held back, or reads a table whose rows its
  callers can no longer see;
- its privileges are granted column by column;
- row-level security was off, or on with no policy;
- its schema was not served by the API, and `--expose-schema` does not name it.

When a trigger that guards a table is not carried, the operations it guarded
are left out of the table's rules.

Administrators are new: Corabase's `admin` role reads and writes every table,
the closed ones included. No imported account is given that role.

A policy that uses `auth.email()` admits a caller only once their address is
verified, and never a guest: anybody can register with an address that is not
theirs. An imported account keeps the state it had.

When the source does not say which schemas its API served, the command assumes
`public` and the report says so.

## What needs a person

- **Functions** that use Supabase's own schemas (`auth.users`, `net`, `vault`),
  test the database role with `current_user`, or read other token claims.
- **Triggers on `auth.users`**, such as the one that creates a profile. Turn it on
  after the accounts are imported, or write it as an
  [auth hook](/docs/backend/hooks/).
- **Functions the app called with `supabase.rpc()`**. Declare each with
  [`defineRpc`](/docs/backend/rpc/).
- **Views, scheduled jobs and edge functions.** They are listed, not converted.
- **Storage policies** that test more than the bucket and a folder named after
  the caller. What they allowed is for administrators only.
- **Private buckets with files under `public/`.** Corabase serves a key that
  starts with `public/` to anyone, in every bucket. Move those files before you
  copy them. The report counts them when it reads a live database.
- **Accounts that are banned, deleted, guests or without an email.** The report's
  steps bring these in switched off, so the rows that point at them load. One
  with no email gets a placeholder address. `cora users update <id> --enable`
  switches one on.
- **Second factors**, which are not imported: such an account signs in without
  one until its owner sets it up again.
- **Tables people may add to and not read**, such as a contact form, need one
  option in your app. Add the row with `returning: false`
  ([`Prefer: return=minimal`](/docs/backend/writes/#tables-a-caller-may-add-to-and-not-read)
  over REST). Asked for the new row, the API refuses the insert, because the
  caller may not read it. On Supabase this is `.insert()` without `.select()`.
- **Bucket size and file type limits**, and foreign keys that are deferrable.

Values that look like credentials are removed from every file and from the
report: known key formats, and what follows a header, variable or URL parameter
named after one (`Authorization`, `apikey`, `…_token`, `…_secret`). A credential
that looks like an ordinary word can get past this, so read the report before you
share it.

These are listed as not carried: tables with no primary key, partitions, a table
called `index`, the second of two tables whose names differ only by schema or by
case, and policies on `realtime.messages`.

## After it

Read "Needs a person" in the report, install the dependencies, and push to a
new database:

```bash
cora db push
```

Use `cora db push` the first time, not `cora db generate` and `cora db migrate`.
A migration does not run `backend/sql`, and policies can call functions from it.

Then follow "Next steps" in the report. It has the commands for the accounts and
the rows, with every schema that has tables. The rows load in one transaction
with the carried triggers off. The commands work on the managed development
database too, and `cora db url` prints the address they need.

Never point `DATABASE_URL` at the Supabase database: a push changes the database
it is given.

## Next steps

- **[Migrating from Supabase](/docs/recipes/migrate-from-supabase/)**: copy the accounts, rows and files (step 4 on), port edge functions, deploy
- **[Row-level security](/docs/collections/security-rules/)**: write the rules of a table the migration closed
- **[Remote procedures](/docs/backend/rpc/)**: call a carried SQL function from the app
