---
title: "Migrations"
sidebar_label: "Migrations"
description: "Write a schema change to a SQL file, review it and apply it in production: cora db generate, cora db migrate, baselining a database Corabase has already set up, and renaming a column without losing its data."
---

In production, a change to a table is best a SQL file that somebody has read. This page has the
commands that write and apply such files. For the other ways a change reaches PostgreSQL, see
[Schema Generation](/docs/cli/schema/#which-one-do-i-use).

## `cora db generate`

Generate SQL migration files from schema changes:

```bash
cora db generate
```

**What it does:**
- Compares the Drizzle schema against the state the migrations in `drizzle/migrations/` build, not against your database
- Produces timestamped SQL migration files in `backend/drizzle/migrations/`
- Files can be reviewed, edited, and committed to version control
- Names every
  statement in the new migration that destroys data, using the check `db push`
  runs before it applies: a dropped table, column, schema, view or type, a
  `TRUNCATE`, a column type change that can lose values, a primary key
  change, or the drop of a CHECK or EXCLUDE constraint the database holds. It
  still writes the file and exits 0, so it warns and does not refuse.
- Ends on what to
  do next: `cora db migrate`, and for a project's first migration, the
  `--baseline <version>` a database boot has already set up needs instead. A
  later migration gets no baseline line, since a destructive one baselined would
  skip its `DROP`, and a run that writes no migration says only that.
- Writes two files when you add a label to an enum and use it in the same change:
  `<version>_<name>_enum_labels.sql`, then the rest. PostgreSQL refuses a label in the
  transaction that adds it. Keep both, in that order.

**A CHECK a migration of yours added is dropped by the next one.** `db generate`
diffs your migration files, not the database, and Atlas has no way to leave an
object out of that diff. So a CHECK or EXCLUDE constraint that you wrote into a
migration by hand, and that no table can declare, comes back as
`ALTER TABLE … DROP CONSTRAINT …` in the next migration it writes, folded into
the same statement as the real change. The report above names that drop when
the database already holds the constraint; it does not take it out of the
file. Delete the clause before `cora db migrate`, or let
`cora db migrate --refuse-destructive` stop on it. `db push` reads the
database and keeps the constraint.

The generated migrations are plain SQL files — you can inspect and modify them before applying.
After an edit, bring the checksum in `atlas.sum` up to date. Without that, `cora db migrate` stops, says that the file was changed after it was generated, and prints this command. Run it only if no database has run the file yet. If one has, put the file back and write the change as a new migration.

```bash
cd backend
pnpm exec atlas migrate hash --dir file://drizzle/migrations
```

## `cora db migrate`

Run all pending migrations:

```bash
cora db migrate
```

**What it does:**
- Reads `drizzle/migrations/` for unapplied migrations
- Applies them in order to the database
- Tracks which migrations have been applied
- Stamps the
  row-level security policies the way `db push` and the server's boot do, so
  the first boot after a migrate leaves them alone instead of re-creating every
  one. A migration was written from the tables of its day, so a policy is
  stamped only when it is exactly what its rule makes now: migrate makes it
  again from its rule under another name, in a transaction it rolls back, and
  compares what Postgres stored, as `db push --dry-run` does. A policy that
  differs gets no stamp, and the next boot re-applies its table
- Names each migration it did not run because it is older than the first one this database
  ran. Such a file is never run here. Rename it so that its version comes last, run
  `atlas migrate hash` as above, and migrate again

`--refuse-destructive`
makes it refuse instead. It dry-runs the pending migrations first. If any
statement destroys data, by the same check `db push` and `db generate` use, it
lists those statements and exits 1. It applies nothing, not even the files
before that statement. Without the flag, `db migrate` behaves as before and
applies every pending file:

```bash
cora db migrate --refuse-destructive
```

A migration that rebuilds a search column drops it first, so this flag refuses
that migration too. Read the list it prints, then run `cora db migrate`
without the flag to apply it.

### Baselining a database Corabase has already booted

Every Corabase boot ensures the schema, and `cora db push` applies it directly. So a database that has ever run either one already has the tables and types the first migration would create. On such a database with no migration history, `cora db migrate` runs nothing: it names the tables already there and the command to run, with a version filled in. That is the version before the first migration after the initial one that drops, renames, changes a type or writes rows, because a boot never does those, or the newest version when no migration does. It does not record the baseline itself.

Nothing is wrong with the migration — the database was provisioned another way. Record where it already is, once; the same command runs the migrations after it, and every later `cora db migrate` is an ordinary one:

```bash
cora db migrate --baseline 20260906101530
```

The version is the numeric prefix of the migration file that describes what is in the database *now*. That migration and everything before it are recorded as applied; everything after it runs. Boot never drops, renames or writes rows, so a migration that does has to run: baseline at the version before it, unless this database already has that change, from `cora db push` or because it was first set up after it. On a database nothing has ever booted against, no baseline is needed — migrate straight away.

The same happens later in the ordinary loop: edit a table while `cora dev` runs, and boot adds the column before `cora db generate` writes the migration that adds it, so `cora db migrate` stops on `column … already exists (42701)`. Baseline that migration the same way. `--baseline` works on a database that already records migrations: it marks everything up to the version as applied with `atlas migrate set`, and says so, or says there is nothing to record when the history already reaches it. A version no file in `drizzle/migrations` has is refused before anything runs, naming the versions there are.

## Rename a column and keep its data

`cora db push` and `cora db generate` compare names. A renamed column is, to them, one column dropped
and another one added, and the values go with the old one. There are three ways to keep them.

**Leave the name in the database.** Give the column its new key and keep the old name in the builder.
Nothing changes in the database, so this is safe while servers are running:

```typescript
import { col, defineTable } from "@corabase/server/schema";

export const posts = defineTable("posts", {
    columns: {
        id: col.serial().primaryKey(),
        // `headline` in your code and the API, `title` in the database
        headline: col.text("title").notNull()
    },
    rls: "admin-only"
});
```

**With `cora db push`, rename it in the database first,** and in the table afterwards:

```sql
ALTER TABLE posts RENAME COLUMN title TO headline;
```

Do it before you save the table file, because `cora dev` adds the new column as soon as it reads one.
The push that follows writes the column's indexes and policies again and drops no data. If the new
column is already there, copy the values, and then let the push drop the old column:

```sql
UPDATE posts SET headline = title;
```

```bash
cora db push --allow-destructive
```

**With migrations, edit the file.** `cora db generate` writes this, and warns that it destroys data:

```sql
ALTER TABLE "public"."posts" DROP COLUMN "title", ADD COLUMN "headline" text NOT NULL;
```

Replace that statement and leave the rest of the file as it is:

```sql
ALTER TABLE "public"."posts" RENAME COLUMN "title" TO "headline";
```

If the statement has other clauses, keep them in a statement of their own. Then update the checksum,
[as above](#cora-db-generate), and run `cora db migrate` before you deploy the new server. A server that
starts first adds the new column, and the rename then stops on `already exists`. An index of the old
column stays until your next migration, which drops it.

Once the column is renamed in the database, a server that still runs the old code fails on that table
until the new one takes over. Choose a quiet hour, or the first way.

## Production Workflow

The safe, reviewable workflow for production:

```bash
# 1. Edit a table in backend/schema/
# 2. Generate the Drizzle schema
cora schema generate

# 3. Generate SQL migration files
cora db generate

# 4. Review the generated SQL in backend/drizzle/migrations/
# 5. Commit the migration to version control
git add backend/drizzle/migrations/

# 6. Apply in production
#    A database Corabase has already booted needs a baseline the first time —
#    see "Baselining a database Corabase has already booted" above.
cora db migrate
```

## Next Steps

- **[Schema Generation](/docs/cli/schema)** — The Drizzle schema, `cora db push` and `cora schema` commands
- **[Database Commands](/docs/cli/database)** — Backups, branches and moving a database
