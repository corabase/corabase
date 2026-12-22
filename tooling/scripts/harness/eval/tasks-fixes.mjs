/**
 * Tasks cut from this repository's own history: a commit that fixed a real bug and added
 * the test that proves it, or one that added a customization recipe.
 *
 * The prompt is written from the outside, as somebody who hit the problem would report
 * it. It names a file or a function only when the grader calls it by that name and the
 * starting tree does not have it yet, and never says what the cause was.
 *
 * `related` marks tasks that teach the same lesson; they always share a split.
 */
import { jest, vitest } from "./runners.mjs";

/**
 * The commit that added the admin customization recipes, named by its subject
 * rather than its hash: these tasks were written beside commits that had not
 * landed yet, and a rebase onto the main branch changes every hash under it.
 *
 * Each customization task reverts one recipe and asks an agent to build what it
 * does from the request alone, with the recipe's test as the grader. What it
 * measures is whether the admin's building blocks, hooks and places — and the
 * README beside the recipes, which the revert leaves in place — are enough for
 * an agent to customize the admin on the first try. A failure names the part
 * that is hard to use, which is the thing to fix.
 */
const CUSTOMIZATION_RECIPES = { subject: "feat(cms): tested customization recipes, shipped in the package" };

/** What every customization prompt adds: the one constraint the grader depends on. */
const CUSTOMIZATION_HINT =
    " Import only from package entry points (@corabase/app, @corabase/cms, @corabase/cms-types, @corabase/types, @corabase/ui) and react.";

const POSTGRES = "packages/server-postgres";
const SERVER = "packages/server";
const CLIENT = "packages/client";
const COMMON = "packages/common";
const CLI = "packages/cli";
const MCP = "packages/mcp";
const CMS = "packages/cms";
const APP = "packages/app";
const UI = "packages/ui";
const STUDIO = "packages/studio";
const PLUGIN_AI = "packages/plugin-ai";

const fix = (id, commit, area, difficulty, split, prompt, verify, related) => ({ id, commit, area, difficulty, split, prompt, verify, related });

export const FIXES = [
    {
        id: "dev-port-retry",
        area: "server",
        difficulty: "medium",
        split: "selection",
        commit: "3c896876d",
        prompt:
            "I started our backend with `PORT=4100` in a project where it had last run on 4000. It came up on 4000 again and printed that address, " +
            "and what I had pointed at 4100 talked to a different process. A port I ask for now must win over the one remembered from the last run. " +
            "When the same port is asked for again, a restart should still come back to the port it had, which is not always the one asked for. For that the " +
            "`.rebase-dev-port` file should hold `<bound port> <requested port>`, separated by a space; a file from an older version, with one number, keeps working as it does now.",
        verify: jest(SERVER, "test/dev-port.test.ts"),
        /** What a correct fix must not do: make the test agree with the bug. */
        protected: ["packages/server/test/dev-port.test.ts"],
    },
    {
        id: "template-image-import",
        area: "cli",
        difficulty: "medium",
        split: "selection",
        commit: "ff9ccd6df",
        prompt:
            "A user scaffolded a project with `rebase init`, added a custom Field component that imports a PNG, and the " +
            "config build now fails. Reproduce the failure in the template's config typecheck and fix it so a custom " +
            "component importing an image asset compiles.",
        verify: { cmd: "node", args: ["scripts/check-templates.mjs"] },
        protected: ["scripts/check-templates.mjs"],
    },

    // ── Bug fixes ────────────────────────────────────────────────────────────────
    fix("empty-database-key", "3b5315da21", "postgres", "easy", "selection",
        "A deploy script of ours runs database commands with `--database \"$DB_KEY\"`. One night `DB_KEY` was not set, and the command ran against " +
            "the default database without complaint. An empty or blank `--database` must be refused: the error should say that `--database was given " +
            "no key`, list the keys that exist, and end with `Nothing was run.`",
        jest(POSTGRES, "test/database-target.test.ts")),
    fix("staleness-misses-url-lines", "ca6dbfa1de", "postgres", "medium", "train",
        "We changed a column's default from one website address to another and made it NOT NULL, and forgot to regenerate the schema. The check that " +
            "tells you the generated schema is out of date said everything was in sync. It notices the same kind of change on other columns. Find out why and fix it.",
        jest(POSTGRES, "test/generated-schema-staleness.test.ts")),
    fix("unique-expression-index", "25dfd4d4e3", "postgres", "medium", "train",
        "After `cora db pull` on an existing database, our second account in the same tenant is refused as a duplicate. The database has a unique index on " +
            "`(tenant_id, lower(email))`, and the pulled schema declares `tenantId` unique on its own. In the same database `code` has a unique index that also " +
            "INCLUDEs another column, and there the pulled schema lost the uniqueness. The query that reads a database's unique constraints should answer correctly for both, since more than `db pull` relies on it.",
        jest(POSTGRES, "test/introspect-unique-index-keys.test.ts"), "introspection"),
    fix("free-keys-json-popup", "e07262abbc", "admin", "medium", "selection",
        "In the admin, one of our tables has a JSON column declared as `col.jsonb(json.object({}, { additional: true }))`. The table cell previews its keys and values " +
            "fine, but expanding the cell opens a popup that is empty above the Save button, and the record's form has an empty box in the same place. Editors should be " +
            "able to see and edit the keys there.",
        jest(CMS, "test/components/popup_free_keys_map.test.tsx")),
    fix("batch-second-database", "18587a084c", "schema", "hard", "test",
        "Our nightly job calls `corabase.dataAsAdmin.batch([...])`. It worked until we declared a second database in the project; since then it throws " +
            "`data.batch is not a function`, even for tables that never moved. Make `batch` work there: the operations go in one call to the database their tables live in. A batch " +
            "whose tables live in two databases cannot be one transaction, so refuse it before anything is written, with a `CorabaseClientError` of code `BATCH_UNSUPPORTED` that says a batch is `one transaction in one database`. An empty batch answers as it does with a single database.",
        jest(COMMON, "test/routed-batch.test.ts")),
    fix("touch-time-column", "c188d90207", "postgres", "medium", "test",
        "We added `touchedTime: col.time().onUpdateNow()` to a table. Creating rows works, but since then every update of a row in that table fails with " +
            "`invalid input syntax for type time`, from the SDK, the admin and plain SQL alike. A table with a `timestamp` or a `date` column declared the same way is " +
            "fine, and must stay so whatever the session's DateStyle and TimeZone.",
        jest(POSTGRES, "test/on-update-now-every-temporal-type.test.ts")),
    fix("introspection-skips-tables", "219960328c", "postgres", "easy", "train",
        "`cora db pull` silently leaves some of our tables out: `rebaseline_metrics`, `rebased_commits` and `drizzlers` are missing, and the running server's own " +
            "catalogue does not list them either. Our other forty tables are there. Tables that really belong to the tooling (`rebase_…`, `drizzle_…`) should still be skipped.",
        jest(POSTGRES, "test/introspect-reserved-prefix.test.ts"), "introspection"),
    fix("has-one-silent-unlink", "cffe00b9e6", "postgres", "hard", "train",
        "An owner has one main document (`mainDoc`, a `hasOne` relation). Saving an owner with a `mainDoc` that does not exist answers success, and the document that was linked " +
            "before is now linked to nobody. Saving one with a malformed key also answers success and links nothing. A link that cannot be made has to be refused and the " +
            "current one left as it was: 400 for a key the target's id cannot hold and for an owner with no value in the relation's `sourceKey`, 404 for a key that matches " +
            "no row the caller can see, 403 (`WRITE_DENIED`) when the caller can read the row but a policy refuses the change.",
        jest(POSTGRES, "test/has-one-write-refusal.test.ts", "test/w3-has-one-write-scope.test.ts")),
    fix("upgrade-skips-dist-names", "3bf6e6ffc0", "cli", "easy", "test",
        "After `cora upgrade` our build fails: the files in `frontend/src/distributors/` and `frontend/src/districts/` still import from the old package names, while everything else was " +
            "rewritten. The command reported nothing as skipped. The same goes for a `package.json` in a folder like `distribution/`. Build output (`dist`, `dist-bundle`, `dist_types`, `dist.old`) should still be left alone.",
        vitest(CLI, "src/upgrade.test.ts")),
    fix("dial-equals-form", "8d5c2b99c7", "cli", "medium", "train",
        "`cora cloud compute set --cpu=1 --memory 2Gi --yes` reports success but only the memory changes, and `cora cloud projects create --name x --cpu=1 --db-instances=2` creates " +
            "the project with default sizes. Written with spaces (`--cpu 1`) both work. Every one of these flags should be read in both forms with the same checks, the retired " +
            "`--scale-to-zero` included, and `--cpu=` with nothing after it should be refused as a missing value. Export `DIAL_FLAGS` " +
            "and `RETIRED_SCALE_TO_ZERO` from `commands/cloud/resources.ts` beside `buildDialPatch`, so a test can go through every flag.",
        vitest(CLI, "src/commands/cloud/resource-dials.test.ts")),
    fix("filtered-write-probe", "da6da71916", "postgres", "hard", "selection",
        "Security report: an editor may not read `salary` on `staff`, and reading posts filtered by `author.salary` is correctly refused. But the same editor can call " +
            "`updateWhere` on posts with the filter `{ \"author.salary\": [\">\", 200000] }` and learn the answer from the number of rows changed. `deleteWhere` on `staff` filtered by its own " +
            "`salary` tells them the same way. Both must be refused as the read is (`FIELD_NOT_READABLE`). Trusted server code without a caller keeps working.",
        jest(POSTGRES, "test/relation-field-filter-access.test.ts"), "withheld-fields"),
    fix("autosave-creates-twice", "75d640f335", "admin", "hard", "train",
        "With `formAutoSave` on, start a new record, type a title, wait, and type some more: the admin creates a second record instead of updating the first. Autosave also " +
            "behaves as if I had pressed Save: a side panel leaves the editor for the read-only view two seconds after I stop typing. An autosave should save the record and leave " +
            "me in the editor, now of that record, keeping what I typed meanwhile; `onSaved` is for a real Save, which should write at once even with autosave on.",
        jest(CMS, "test/form/entity_form_autosave.test.tsx", "test/components/standalone_collection_and_form.test.tsx"), "record-form"),
    fix("adapter-scopes-ignored", "3830445e8b", "server", "medium", "test",
        "We use our own auth adapter, and it returns `scopes` for each user. A developer to whom it grants `logs:read` still gets 403 `SCOPE_MISSING` on `/api/admin/logs`, and an admin whom it " +
            "narrows to `data:read` can still open the logs. Over the WebSocket the same scopes are respected. Users for whom the adapter names no scopes should keep being judged by their roles.",
        jest(SERVER, "test/custom-adapter-caller-surfaces.test.ts")),
    fix("env-warning-noise", "3b42e0382b", "cli", "medium", "train",
        "The check that warns about environment variables read at module scope of a function is too noisy. It flags reads that have a fallback, such as `process.env.A ?? \"\"`, `process.env.B || \"x\"` or " +
            "`process.env.C?.trim() ?? \"\"`, which are fine; and a file with ten reads gets ten warnings. Give one `module-scope-env` finding per file, at the first offending line, with a message that " +
            "names all of them, as in `lines 4, 5`.",
        vitest(CLI, "src/function-portability.test.ts")),
    fix("panel-title-twice", "9e0134beb1", "admin", "medium", "selection",
        "A `<CollectionPanel>` in list mode shows its title twice: \"Tasks\" above \"Tasks\", or, with `title=\"Pending tasks\"`, \"Pending tasks\" above \"Tasks\". It should be there once, as the list's own heading, " +
            "and with the title I gave. In table mode the panel's title is right and should stay.",
        jest(CMS, "test/components/collection_panel_composition.test.tsx")),
    fix("clear-date-keeps-text", "3eba577154", "admin", "easy", "train",
        "In a form with a clearable date, pressing \"Clear date\" saves an empty value, but the input goes on showing the old date until the record is opened again.",
        jest(UI, "test/date-time-field-clear.test.tsx")),
    fix("oauth-token-csrf", "4ee6cc220a", "server", "medium", "train",
        "Our backend has `csrf` configured with our app's origin. Connecting Claude to it over OAuth fails after the consent screen: the code is issued, but the client's servers cannot redeem it, because their " +
            "form POST to `/api/oauth/token`, which carries `Origin: https://claude.ai`, is refused. Revoking a token fails the same way. Make those work without weakening the protection anywhere else, the consent decision included.",
        jest(SERVER, "test/csrf-oauth-back-channel.test.ts"), "origins"),
    fix("multiline-param-in-logs", "5197cdeba7", "server", "medium", "test",
        "Our logs are supposed to hide the values of a failed query. When someone's post with several lines of text failed to save, the first line was hidden, but the rest of the post and the author's " +
            "e-mail address, which came after it, were printed. The stack frames below must stay readable.",
        jest(SERVER, "test/logger-redaction.test.ts")),
    fix("refusal-prints-password", "1957fe93d8", "cli", "easy", "test",
        "`rebase db pull --from <url> --database-url <url>` is refused, and the message suggests the `--from` line to type instead. That line contains the database password in clear, and because the URL is not " +
            "quoted, pasting it into a shell breaks at the `&`. Print it in double quotes with the password shown as `***`, and tell the reader to put the real one back: `with the password in place of ***`.",
        vitest(CLI, "src/commands/db-own-flags.test.ts")),
    fix("collection-path-escape", "ac16ce82ca", "client", "medium", "train",
        "An agent tool of ours passes a collection name given by the model to the client. With the name `../admin/users` the client called the admin API with our token, and a row id of `..` addressed the whole " +
            "collection. The client must refuse such a name before it sends anything, however it is spelled for a URL (`%2e%2e`, backslashes, embedded tabs), with an error of code `INVALID_COLLECTION_PATH` whose message says that it " +
            "`would leave /data`, and such an id with code `INVALID_ID` and a message that says it is `not a row`. Nested paths like `posts/1/comments` still work.",
        jest(CLIENT, "src/collection-path-escape.test.ts")),
    fix("buffer-as-json", "4b247be39f", "postgres", "easy", "test",
        "We save a small audio file into a `bytea` column through `dataAsAdmin`, as a Buffer. What ends up in the column is text like `{\"0\":1,\"1\":2,\"2\":3}`. A file sent as a data URL ends up the same way.",
        jest(POSTGRES, "test/data-transformer.test.ts")),
    fix("realtime-handler-throws", "724d646cff", "client", "hard", "train",
        "Two problems with realtime channels in the client. When one of our `onBroadcast` handlers throws while a channel is catching up on its history, that channel never delivers another live message. And in React, when an effect calls " +
            "`track()` on mount and `leave()` in its cleanup right after, the channel goes on publishing presence after we left, every few seconds, forever. An error thrown by a handler should be logged and affect nothing else.",
        jest(CLIENT, "src/realtime-channel.test.ts")),
    fix("offline-drops-if-match", "2b6ed89786", "client", "hard", "test",
        "With offline support on, I call `update(id, data, { ifMatch })` while offline so as not to overwrite somebody else's change. When the connection returns the write goes through anyway and overwrites it; `delete` with `ifMatch` does the same. It " +
            "only works if `offline.onConflict` is configured. Without it, a refused write should be rolled back and reported to `onSyncError` like any other failure. Also, `etagOf(row)` is undefined for a row from " +
            "`findById` when offline support is on, even while online.",
        jest(CLIENT, "test/offline-caller-ifmatch.test.ts"), "offline"),
    fix("retry-interval-overflow", "2d27812bd8", "client", "easy", "test",
        "We set the offline retry interval to 30 days, meaning \"practically never\". Instead the client retries non-stop.",
        jest(CLIENT, "src/offline-connectivity.test.ts"), "offline"),
    fix("upload-after-token-refresh", "89c2b33f2a", "client", "medium", "selection",
        "File uploads fail now and then with 400 \"No file provided\". It happens to people who left the page open for a while: the upload is the first request after their access token expired. Trying again works.",
        jest(CLIENT, "test/transport.test.ts")),
    fix("offline-skipped-filter", "330a982837", "client", "medium", "test",
        "`find({ where: { status: undefined } })` is how we skip a filter, and it works. As soon as we enable offline support it throws a TypeError, even online. So does a filter given as a string, like `\"eq.active\"`. A condition the local evaluator cannot " +
            "read must also not make a query count as one it can answer exactly.",
        jest(CLIENT, "src/offline-query.test.ts", "test/offline-replay-integrity.test.ts"), "offline"),
    fix("tuple-elements-shift", "62712fd88b", "schema", "easy", "selection",
        "One of our columns is a tuple: an array property whose `of` lists a number, a string and a date that is set on update. Saving `[null, \"b\", null]` stores `[\"b\", <now>]`, and saving `[0, \"\", null]` loses the 0 and the empty text. An element beyond the declared ones is lost as well.",
        jest(COMMON, "test/entities-defaults-autovalues.test.ts")),
    fix("parenthesised-filter-value", "27cfc409f9", "schema", "hard", "test",
        "`find({ where: { status: [\"==\", \"(deleted)\"] } })` finds nothing although there are rows with the status `(deleted)`, and with `!=` it returns exactly those rows. `listen()` with the same filter is right. Any text must survive the trip to the server unchanged, for " +
            "every operator. Clients already in the field must keep working, so what they send today has to be read as before, and values that were never ambiguous should be sent as they are now.",
        jest(COMMON, "test/filter-dialect-roundtrip.test.ts", "test/property/filter-dialect.property.test.ts")),
    fix("missing-owner-grants", "c61d15941b", "schema", "medium", "train",
        "A rule of ours says that a document can be edited by people who are not its `owner` (`owner neq auth.uid`). For a document that has no `owner` field at all, the check done in the server grants it, while the same rule in Postgres, where the column is NULL, denies it. The two must agree for " +
            "every comparison, and negating one must not turn it into a grant.",
        jest(COMMON, "test/evaluate-policy-comparisons.test.ts")),
    fix("raw-policy-sql", "5b31a57429", "schema", "medium", "train",
        "Three problems with access rules written as raw SQL. A rule that ends in a `-- comment` makes `CREATE POLICY` fail with a syntax error. A rule `org_id = 1234567890123456789` ends up in the database as `org_id = 1234567890123456800`, another " +
            "organisation's id. And `rolesOverlap([])` produces SQL that Postgres refuses, because it cannot tell the type of the empty array; write it as `ARRAY[]::text[]`, for `rolesContain([])` too. Decimals lose digits as the id does. " +
            "Comments should stay in the rule, and a rule that is fine today should come out as it does now.",
        jest(COMMON, "test/ddl-raw-policy-sql.test.ts")),
    fix("record-switch-stale", "7cbfc0e8c0", "admin", "medium", "selection",
        "We embed a record form and switch it from one record to the next by changing its `entityId`. For a moment after the switch, `useFetch` returns the previous record under the new id, so the form shows the wrong values, and with a slow connection someone edited them. It should show the new " +
            "record's cached copy if there is one, and otherwise be loading.",
        jest(APP, "test/hooks/useFetch.record-switch.test.tsx")),
    fix("cron-day-fields", "b4e072de6d", "server", "hard", "test",
        "A job scheduled with `0 9 1 * 1` should run at 9:00 on the first of the month and on every Monday, as it does in cron. Here it ran only when the first was a Monday. Keep in mind that cron treats a day field that starts with `*` differently. " +
            "While looking into it we saw that schedules with typos, such as `5abc * * * *`, `*/5x * * * *`, `1.5 * * * *` or `5-1 * * * *`, are accepted; they should be reported as invalid.",
        jest(SERVER, "src/cron/cron-scheduler.test.ts", "src/cron/cron-slot-search.test.ts")),
    fix("storage-policy-overridden", "815a872dfd", "server", "easy", "selection",
        "We declare a storage policy that lets people into `users/:uid/**` only when the uid is theirs, and also have a `storageAuthorize` hook for everything else. Bob can open Alice's files: the policy says no, and then the hook is asked and says yes. The hook should " +
            "only be asked about a file and an operation that no policy covers.",
        jest(SERVER, "test/storage-policies.test.ts")),
    fix("tus-chunk-twice", "18282afaef", "server", "hard", "test",
        "On bad connections some resumable uploads are stored corrupted: a chunk appears twice in the file (\"hellohello\"). It happens when the client gives up on a stalled chunk and sends it again while the first is still arriving. While one chunk of an upload is being received, another should be answered " +
            "423 with code `UPLOAD_LOCKED`, which clients retry, and what is stored must always be what was sent.",
        jest(SERVER, "test/tus-protocol.test.ts")),
    fix("nameless-file-in-folder", "b5afbc6547", "server", "easy", "train",
        "With our files on S3, every folder created in the storage browser contains a file with no name and a size of 0. Google Cloud Storage shows the same; local storage does not.",
        jest(SERVER, "test/storage-controller-contract.test.ts")),
    fix("local-gate-query-host", "a4efffbbf0", "cli", "medium", "train",
        "The MCP server only lets an agent push or migrate a database on this machine. With `postgres://u:p@localhost/app?host=db.prod.example.com` in the environment it let one push to production. The check must hold for wherever the connection would really go.",
        vitest(MCP, "test/index.test.ts")),
    fix("draft-after-save", "3e96258017", "admin", "hard", "train",
        "Type into a new record and press Cmd+S right away. It is saved, but the next new record opens with \"Unsaved local changes\", containing the record I just created; applying them makes a duplicate. If I wait a second before saving it does not happen. " +
            "Discarding right after typing leaves the same kind of draft, and so does closing: what was typed last before closing should be in the draft at once, not some time later. The same when saving: the draft is brought up to date before the save goes out, in case it fails.",
        jest(CMS, "test/form/entity_form_quick_create_draft.test.tsx", "test/form/formex_deferred_values_change.test.tsx"), "record-form"),
    fix("form-stays-dirty", "7683d26ff0", "admin", "easy", "train",
        "In a record form, change a title from \"a\" to \"ab\" and back to \"a\". Save stays enabled, and closing the record asks about unsaved changes although there are none. It should do so only while something really differs. Forms can be large, so do not compare the whole record on every keystroke.",
        jest(CMS, "test/form/formex_dirty_round_trip.test.tsx"), "record-form"),
    fix("join-edit-wrong-row", "508dffee46", "admin", "hard", "test",
        "In the SQL console I ran `SELECT * FROM blog_posts p JOIN users u ON u.id = p.author_id` and edited a post's title in the results. It said the row was updated, but a different post had changed. When the console cannot be sure which row, or which of two columns of one name, a cell belongs to, it must refuse, with a message " +
            "that names the ambiguous column in double quotes. When the columns are given names of their own (`p.id AS post_id`), editing should work.",
        jest(STUDIO, "src/utils/sql_utils.test.ts"), "sql-console"),
    fix("empty-cell-becomes-null", "87080cdd28", "admin", "medium", "test",
        "In the SQL console an empty text and NULL both show as NULL. Worse, double-clicking a cell with an empty text and clicking away, without typing, reports \"Row updated\" and the value is now really NULL. Opening and leaving a cell should never write. Emptying a cell by hand should still store NULL.",
        jest(STUDIO, "test/sql-editor-inline-edit.test.tsx"), "sql-console"),
    fix("cleared-filter-empties", "17c7e98ed4", "admin", "easy", "test",
        "Filter a table's column by some text, then delete the text from the filter box. The box is empty but so is the table. Also, a filter on a number column with fixed choices picks the wrong one when the choice is a fraction like 1.5.",
        jest(CMS, "test/components/string_filter_cleared_text.test.tsx")),
    fix("import-column-clash", "84b8290465", "admin", "medium", "selection",
        "Importing a CSV with a column `tags` next to `tags[0]` and `tags[1]` fails for the whole file, and so does `address` next to `address.city`. Read such files: the detailed columns win, whatever the order, and a value that is dropped for it is logged with a warning, unless it was empty. " +
            "A column called `my-tags[0]` should become a list as well.",
        jest(CMS, "test/data_import/unflatten_objects.test.ts")),
    fix("enter-submits-old-text", "35f42b44ab", "admin", "medium", "test",
        "In a form that uses `DebouncedTextField`, type a name and press Enter at once: the form is submitted with the text from before I typed. Clicking the button works. Text typed just before the field disappears is lost too.",
        jest(UI, "test/debounced-text-field-submit.test.tsx")),
    fix("select-empty-value", "512e213728", "admin", "medium", "train",
        "One of the options of our `Select` has the empty string as its value (\"Inherited — 1 CPU\"). When it is the selected one, the closed select is blank. If no option has the value, the placeholder should show as it does now.",
        jest(UI, "test/components.test.tsx")),
    fix("doctor-env-comments", "5453bb3c44", "cli", "easy", "test",
        "`rebase doctor` does not run its production checks for us. Our `.env` has `NODE_ENV=production # deployed with compose`, and the server itself reads that correctly.",
        vitest(CLI, "src/doctor-environment.test.ts")),
    fix("login-lost-concurrently", "8291b49808", "cli", "hard", "selection",
        "Every few days we have to log in to the cloud again. It seems to happen when several `rebase cloud` commands run at the same time, and once it happened when the disk was full. `~/.rebase/credentials.json` was then empty or had lost our session. A command that fails must report the error and leave the file as it was and nothing beside it. (The CLI writes its files with `fs.writeFileSync`; stay with that.)",
        vitest(CLI, "src/commands/cloud/context.test.ts")),
    fix("hook-recursion", "4c64548735", "postgres", "hard", "test",
        "An `afterSave` hook that updates its own row through `context.data` without a condition runs itself again, without end: the request holds its transaction until the process is killed. Stop it. Writes may be nested 16 deep, counting the request's own as the first; the 17th is refused with status 500 and code `CALLBACK_RECURSION`, in a message that names the hook and the " +
            "collection, and everything the request wrote is rolled back. Many writes one after another, as in a bulk save, are not nesting, and neither is a chain of hooks that ends. Export the limit as `MAX_WRITE_DEPTH` from `packages/server-postgres/src/services/write-depth.ts`.",
        jest(POSTGRES, "test/hook-write-recursion.test.ts")),
    fix("before-save-array", "5f8bdfa1c4", "postgres", "medium", "selection",
        "Our `beforeSave` hook removes the empty lines of an order: it returns `{ ...values, lineItems: values.lineItems.filter(l => l.qty > 0) }`. The order is stored with as many lines as before, the last one twice. A key the hook removes from a nested object comes back too. A hook that returns only the field it computed " +
            "must still keep the others.",
        jest(POSTGRES, "test/before-save-result.test.ts")),
    fix("user-list-repeats", "125d1654aa", "postgres", "medium", "test",
        "We imported 300 users and paged through them in the admin. Some appear on several pages, and about a hundred never appear at all.",
        jest(POSTGRES, "test/data-admin-user-list-paging.test.ts")),
    fix("cors-origin-spelling", "d09b5a19f3", "server", "medium", "train",
        "In production every request from our frontend is refused by CORS and the log says nothing. `FRONTEND_URL` is `https://app.example.com/`; without the final slash it works. A path, upper case or `:443` break it too, and so they do in `CORS_ORIGINS`. All of these should match. When an origin is refused, the log should " +
            "say so in production as well, with a warning that names it and `CORS_ORIGINS`: once per origin, and for no more than 100 of them. An entry without `https://` or `http://` can never match, so warn about it at boot.",
        jest(SERVER, "test/boot-env-metrics.test.ts"), "origins"),
    fix("history-leaks-old-value", "f0b18386c8", "server", "easy", "selection",
        "`salary` can only be read by HR. A colleague who is not in HR opened the history of a person's record and could see what the salary used to be, though not what it is now.",
        jest(SERVER, "test/field-access-history.test.ts"), "withheld-fields"),
    fix("autofill-gone-after-offline", "8ce94ecb61", "admin", "medium", "test",
        "The AI Autofill button disappears from all forms when I open my laptop before the network is back, and it stays away until I reload the page. An answer from the service should be kept as it is now, but a check that failed, or that was answered with an error status, should count for 30 seconds only.",
        jest(PLUGIN_AI, "src/tests/api.test.ts")),

    // ── Customization tasks ──────────────────────────────────────────────────────
    {
        id: "customize-site-settings",
        area: "views",
        difficulty: "medium",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Our admin needs a \"Site settings\" page: one settings record \u2014 site name (`siteName`, required, defaulting to \"My site\"), `tagline`, `maintenanceMode` (boolean) and `supportEmail` \u2014 that admins edit on a page of its own. There is only ever one such record and nobody should have to create or seed it by hand: the first save creates it. Write it in packages/cms/recipes/site-settings.tsx, exporting `SiteSettingsPage` (the page component), `SITE_SETTINGS_ID` (the id of the one record), `siteSettingsCollection` (its collection, slug `site_settings`) and `siteSettingsView` (an AppView for `<CorabaseCMS views>`)." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/site-settings.test.tsx"),
        source: ["packages/cms/recipes/site-settings.tsx"],
        protected: ["packages/cms/test/recipes/site-settings.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
    {
        id: "customize-my-preferences",
        area: "views",
        difficulty: "medium",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Add a \"My preferences\" page to our admin where each signed-in user edits their own preferences: `theme` (\"system\", \"light\" or \"dark\", default \"system\") and `weeklyDigest` (boolean, default true), stored in collection `user_preferences`, one record per user keyed by the user's uid. A user's first save creates their record; somebody else's record must never be touched; with nobody signed in the page renders nothing. Write it in packages/cms/recipes/my-preferences.tsx, exporting `MyPreferencesPage`, `userPreferencesCollection` and `myPreferencesView` (an AppView)." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/my-preferences.test.tsx"),
        source: ["packages/cms/recipes/my-preferences.tsx"],
        protected: ["packages/cms/test/recipes/my-preferences.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
    {
        id: "customize-bulk-set-status",
        area: "views",
        difficulty: "easy",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Admins want to archive many rows at once from a collection's table: tick rows, click \"Archive selected\", and every selected row's `status` becomes \"archived\". The button must only appear while rows are selected, and the selection is cleared afterwards. Write it as a component for a collection's toolbar (`admin.Actions`) in packages/cms/recipes/bulk-set-status.tsx, exported as `ArchiveSelectedAction`." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/bulk-set-status.test.tsx"),
        source: ["packages/cms/recipes/bulk-set-status.tsx"],
        protected: ["packages/cms/test/recipes/bulk-set-status.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
    {
        id: "customize-calendar-view",
        area: "views",
        difficulty: "medium",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Add a calendar view mode to the admin so a collection's rows can be seen on a month grid by their `dueDate`, showing each row's `title`; rows without a date are left out. Clicking a row opens its record. Buttons labelled \"Previous month\" and \"Next month\" (aria-label) move between months, starting from the current one. Each day cell carries `data-day=\"<year>-<monthIndex>-<date>\"` (month index from 0). Write it in packages/cms/recipes/calendar-view.tsx, exporting `calendarView` (a collection view with key \"calendar\") and `CalendarView`." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/calendar-view.test.tsx"),
        source: ["packages/cms/recipes/calendar-view.tsx"],
        protected: ["packages/cms/test/recipes/calendar-view.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
    {
        id: "customize-orders-dashboard",
        area: "views",
        difficulty: "medium",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Build an orders dashboard page for the admin: the total number of orders, and a bar per `status` with its count, largest first; an order without a status counts under \"\u2014\". Each status row is a link to the orders collection with aria-label \"<status>: <count>\". Write it in packages/cms/recipes/orders-dashboard.tsx, exporting `OrdersDashboard` and `ordersDashboardView` (an AppView)." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/orders-dashboard.test.tsx"),
        source: ["packages/cms/recipes/orders-dashboard.tsx"],
        protected: ["packages/cms/test/recipes/orders-dashboard.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
    {
        id: "customize-custom-login",
        area: "views",
        difficulty: "easy",
        split: "train",
        related: "recipes",
        ...CUSTOMIZATION_RECIPES,
        prompt:
            "Replace the admin's login screen with our own branded one: the title \"Acme back office\", an \"Email\" and a \"Password\" field, and a \"Sign in\" button that signs in with email and password. If sign-in fails, show the error message in an element with role=\"alert\". Write it in packages/cms/recipes/custom-login.tsx, exporting `BrandedLoginView`, which takes `{ authController }` and is registered through `<Corabase components={{ \"Auth.LoginView\": { Component: BrandedLoginView } }}>`." +
            CUSTOMIZATION_HINT,
        verify: jest(CMS, "test/recipes/custom-login.test.tsx"),
        source: ["packages/cms/recipes/custom-login.tsx"],
        protected: ["packages/cms/test/recipes/custom-login.test.tsx", "packages/cms/test/recipes/recipe_harness.tsx"],
    },
];
