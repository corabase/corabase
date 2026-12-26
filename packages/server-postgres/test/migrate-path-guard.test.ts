/**
 * `cora db migrate` stops before Atlas runs on a database boot or `db push`
 * set up without migrations, and names the `--baseline` to run; `db push` says
 * so in one line on a database that records migrations.
 *
 * Without the guard, the first migration failed part-way through on
 * `type "posts_status" already exists (42710)`.
 */
import { PGlite } from "@electric-sql/pglite";
import {
    bootStoppedBefore,
    existingTables,
    provisionedWithoutHistoryProblem,
    pushOnMigratedDatabaseNote,
    tablesCreatedBy,
    type TableQueryable
} from "../src/schema/migrate-path-guard";

const INIT = [
    "-- Create enum type \"posts_status\"",
    "CREATE TYPE \"public\".\"posts_status\" AS ENUM ('draft', 'published');",
    "-- Create \"authors\" table",
    "CREATE TABLE \"public\".\"authors\" (\"id\" uuid NOT NULL, PRIMARY KEY (\"id\"));",
    "CREATE TABLE \"public\".\"posts\" (\"id\" uuid NOT NULL);",
    "CREATE TABLE IF NOT EXISTS \"public\".\"tags\" (\"id\" uuid NOT NULL);",
    "create table rebase.Audit (id int);",
    "CREATE UNLOGGED TABLE \"Weird\"\"Name\" (id int);",
    "ALTER TABLE \"public\".\"posts\" ADD COLUMN \"title\" text;"
].join("\n");

describe("tablesCreatedBy", () => {
    it("reads each plain CREATE TABLE, qualified or not, and skips IF NOT EXISTS", () => {
        expect(tablesCreatedBy(INIT)).toEqual([
            { schema: "public", table: "authors" },
            { schema: "public", table: "posts" },
            { schema: "rebase", table: "audit" },
            { schema: "public", table: "Weird\"Name" }
        ]);
    });

    it("finds nothing in a migration that only alters", () => {
        expect(tablesCreatedBy("ALTER TABLE \"public\".\"posts\" ADD COLUMN \"x\" text;")).toEqual([]);
    });
});

describe("provisionedWithoutHistoryProblem", () => {
    const posts = { schema: "public", table: "posts" };
    const authors = { schema: "public", table: "authors" };

    it("refuses, and names the baseline, on a provisioned database with no history", () => {
        const problem = provisionedWithoutHistoryProblem({
            latestRecorded: null,
            existing: [authors, posts],
            newestVersion: "20261122101530"
        });
        expect(problem).not.toBeNull();
        const lines = (problem ?? "").split("\n");
        expect(lines[0]).toBe(
            "This database already has the tables your migrations create, and records no migration as applied. Nothing was run."
        );
        expect(lines[1]).toContain("\"authors\" and \"posts\" are there");
        expect(lines).toContain("  cora db migrate --baseline 20261122101530");
    });

    it("names the version before the first migration boot cannot have made", () => {
        // It named the newest, which records a rename as done that never ran.
        const migrations = [
            { version: "1", sql: INIT },
            { version: "2", sql: "ALTER TABLE \"public\".\"posts\" ADD COLUMN \"note\" text NULL DEFAULT 'rename to';" },
            { version: "3", sql: "ALTER TABLE \"public\".\"posts\" RENAME COLUMN \"title\" TO \"headline\";" },
            { version: "4", sql: "CREATE TABLE \"public\".\"pages\" (\"id\" uuid NOT NULL);" }
        ];
        const problemOf = (list: typeof migrations) => provisionedWithoutHistoryProblem({
            latestRecorded: null, existing: [posts], newestVersion: list[list.length - 1].version, bootStopped: bootStoppedBefore(list)
        }) ?? "";
        expect(problemOf(migrations)).toContain("  cora db migrate --baseline 2\n");
        expect(problemOf(migrations)).toContain("baseline at 4 instead");
        expect(problemOf([migrations[0], { version: "3", sql: "ALTER TABLE \"public\".\"posts\" DROP COLUMN \"title\";" }])).toContain("--baseline 1\n");
        expect(problemOf(migrations.slice(0, 2))).toContain("--baseline 2\n");
        // Nothing before it to record.
        expect(problemOf(migrations.slice(2))).toContain("--baseline 4\n");
    });

    // Each was recorded as applied without ever running, and nothing said so.
    it.each([
        ["a backfill", "-- fill it\nUPDATE posts SET title = 'x';"],
        ["rows written after another statement", "ALTER TABLE posts ADD COLUMN n int; insert into posts values (1);"],
        ["rows deleted", "DELETE FROM posts WHERE title IS NULL;"],
        ["a rename without COLUMN", "ALTER TABLE posts RENAME title TO headline;"],
        ["a renamed enum label", "ALTER TYPE posts_status RENAME VALUE 'draft' TO 'new';"],
        ["rows merged", "MERGE INTO posts USING drafts ON posts.id = drafts.id WHEN MATCHED THEN DELETE;"],
        ["a backfill in a block", "DO $$\nBEGIN\n  UPDATE posts SET title = 'x' WHERE title IS NULL;\nEND $$;"],
        ["a backfill in a loop", "DO LANGUAGE plpgsql $fill$ DECLARE r record; BEGIN FOR r IN SELECT id FROM posts LOOP DELETE FROM posts WHERE id = r.id; END LOOP; END $fill$;"],
        ["a backfill a block runs from a string", "DO $$ BEGIN EXECUTE format('UPDATE %I SET n = 1', 'posts'); END $$;"],
        ["a rename in a block", "do $$ begin alter table posts rename title to headline; end $$;"],
        ["a block written as a string", "DO 'BEGIN INSERT INTO posts VALUES (1); END';"],
        ["a backfill after WITH", "WITH old AS (SELECT id FROM posts)\nUPDATE posts SET n = 1 FROM old WHERE old.id = posts.id;"],
        ["rows moved by a WITH", "with gone as (delete from posts returning *) select count(*) from gone;"]
    ])("stops before %s", (_, sql) => {
        expect(bootStoppedBefore([{ version: "1", sql: INIT }, { version: "2", sql }])).toEqual({ version: "1", next: "2" });
    });

    it("does not stop at what boot does too, or at words in a body or a string", () => {
        for (const sql of [
            "ALTER TABLE posts ADD COLUMN title text DEFAULT '; UPDATE posts';",
            "CREATE TRIGGER t BEFORE UPDATE ON posts FOR EACH ROW EXECUTE FUNCTION f();",
            "DO $cora$ BEGIN PERFORM 1; UPDATE posts SET n = 1; END $cora$;",
            "ALTER TABLE posts ADD FOREIGN KEY (a) REFERENCES b (id) ON UPDATE CASCADE;",
            "ALTER TABLE posts RENAME CONSTRAINT a TO b;",
            "DO $cora_rollup$\nBEGIN\nUPDATE posts SET n = 1;\nEND $cora_rollup$;",
            "CREATE FUNCTION f() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN UPDATE posts SET n = 1; RETURN NEW; END $$;",
            "DO $$ BEGIN CREATE ROLE app; EXCEPTION WHEN duplicate_object THEN NULL; END $$;",
            "DO $$ BEGIN\n-- UPDATE posts by hand\nGRANT SELECT, UPDATE ON posts TO app; CREATE POLICY p ON posts FOR UPDATE TO app USING (true); END $$;",
            "WITH busy AS (SELECT id FROM posts WHERE title = 'update it' FOR UPDATE) SELECT count(*) FROM busy;",
            "CREATE VIEW v AS WITH a AS (SELECT 1 AS n) SELECT n FROM a;"
        ]) expect(bootStoppedBefore([{ version: "1", sql: INIT }, { version: "2", sql }])).toBeNull();
    });

    it("stops at a drop when the first migration holds one too", () => {
        const drop = "DROP TABLE old;";
        expect(bootStoppedBefore([{ version: "1", sql: drop + INIT }, { version: "2", sql: "SELECT 1;" }, { version: "3", sql: drop }]))
            .toEqual({ version: "2", next: "3" });
    });

    it("names three tables and counts the rest", () => {
        const many = ["a", "b", "c", "d", "e"].map(table => ({ schema: "public", table }));
        const problem = provisionedWithoutHistoryProblem({ latestRecorded: null, existing: many, newestVersion: "1" });
        expect(problem).toContain("\"a\", \"b\", \"c\" and 2 more are there");
    });

    it("says nothing on a database that records migrations", () => {
        expect(provisionedWithoutHistoryProblem({ latestRecorded: "1", existing: [posts], newestVersion: "2" })).toBeNull();
    });

    it("says nothing on an empty database", () => {
        expect(provisionedWithoutHistoryProblem({ latestRecorded: null, existing: [], newestVersion: "2" })).toBeNull();
    });
});

describe("pushOnMigratedDatabaseNote", () => {
    it("is one sentence naming the migration path on a migrated database", () => {
        const note = pushOnMigratedDatabaseNote("20261122101530");
        expect(note).toContain("newest recorded: 20261122101530");
        expect(note).toContain("`cora db generate` and `cora db migrate`");
        expect(note?.split(". ").length).toBe(1);
    });

    it("is nothing on a database with no migration history", () => {
        expect(pushOnMigratedDatabaseNote(null)).toBeNull();
    });
});

describe("existingTables", () => {
    let db: PGlite;
    const client: TableQueryable = {
        query: async <R extends Record<string, unknown>>(text: string, params?: unknown[]) => {
            const result = await db.query<R>(text, params);
            return { rows: result.rows };
        }
    };

    beforeAll(async () => {
        db = new PGlite();
        await db.exec("CREATE SCHEMA rebase; CREATE TABLE public.posts (id int); CREATE TABLE rebase.audit (id int); CREATE TABLE \"Weird\"\"Name\" (id int);");
    });

    afterAll(async () => {
        await db.close();
    });

    it("returns the ones the database already has, in order, case and quotes kept", async () => {
        const found = await existingTables(client, tablesCreatedBy(INIT));
        expect(found).toEqual([
            { schema: "public", table: "posts" },
            { schema: "rebase", table: "audit" },
            { schema: "public", table: "Weird\"Name" }
        ]);
    });

    it("queries nothing for no tables", async () => {
        expect(await existingTables(client, [])).toEqual([]);
    });
});
