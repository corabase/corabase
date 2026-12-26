/**
 * E2E: SQL run as the caller (`DataDriver.sql`, `openCorabase().withAuth().sql`).
 *
 * What is pinned:
 *
 * - it runs under the tables' row-level security, as the caller: a query
 *   that asks for every row gets the caller's, aggregates included;
 * - it is read-only unless asked to write, and a write still passes the
 *   insert/update policies;
 * - the statements that could change whose rows these are — `RESET ROLE`,
 *   `set_config`, a second statement — are refused before they run;
 * - a column its table has and does not declare comes out, and a column of
 *   that name from anywhere else stays;
 * - the owner-level `sql` beside it still sees everything.
 *
 * Requires Docker.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresBootstrapper, createPostgresDatabaseConnection, openCorabase, type OpenedCorabase } from "../../src/index.js";
import { setValueFormatsOnPool } from "../../src/connection.js";
import { scopeDataDriver } from "../../../server/src/auth/rls-scope.js";
import { tablesFromCollections } from "../helpers/tables.js";

const songs: LegacyCollectionConfig = {
    name: "Songs",
    slug: "songs",
    table: "songs",
    securityRules: [
        { name: "owner_select", operation: "select", ownerField: "ownerId" },
        { name: "owner_insert", operation: "insert", ownerField: "ownerId" },
        { name: "owner_update", operation: "update", ownerField: "ownerId" }
    ],
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        ownerId: { name: "Owner", type: "string", columnName: "owner_id", validation: { required: true } },
        artist: { name: "Artist", type: "string" }
    }
};

const notes: LegacyCollectionConfig = {
    name: "Notes",
    slug: "notes",
    table: "notes",
    tenant: { field: "orgId", from: { claim: "org_id" } },
    securityRules: [{ name: "members", operation: "all", access: "public" }],
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        orgId: { name: "Org", type: "string", columnName: "org_id", validation: { required: true } },
        body: { name: "Body", type: "string" }
    }
};

const people: LegacyCollectionConfig = {
    name: "People",
    slug: "people",
    table: "people",
    securityRules: [{ name: "readable", operation: "select", access: "public" }],
    properties: {
        id: { name: "ID", type: "number", isId: "increment" },
        name: { name: "Name", type: "string" },
        passwordHash: { name: "Hash", type: "string", columnName: "password_hash", excludeFromApi: true },
        salary: { name: "Salary", type: "number", access: { read: ["hr"] } }
    }
};

/** No rule on any column, and nothing undeclared: read without a look at its columns' rules. */
const notesLog: LegacyCollectionConfig = {
    name: "Notes log",
    slug: "notes_log",
    table: "notes_log",
    securityRules: [{ name: "log_members", operation: "all", access: "public" }],
    properties: { id: { name: "ID", type: "number", isId: "increment" }, line: { name: "Line", type: "string" } }
};

async function provision(url: string, collections: LegacyCollectionConfig[]): Promise<void> {
    const conn = createPostgresDatabaseConnection({ connectionString: url });
    try {
        const bootstrapper = createPostgresBootstrapper({ connectionString: url, connection: conn.db });
        const driverResult = await bootstrapper.initializeDriver({ tables: tablesFromCollections(collections).tables, realtime: { subscribe: false, provision: false } });
        await bootstrapper.ensureTableSchema!(tablesFromCollections(collections).tables, driverResult);
        await bootstrapper.ensureRlsRuntime!(driverResult);
        await bootstrapper.ensureTablePolicies!(tablesFromCollections(collections).tables, driverResult);
        await bootstrapper.finalizeSecurityPosture!(driverResult);
        // Columns the database alone has, there before the tables are read.
        // `artist` is one that `songs` declares.
        await conn.pool.query(`
            ALTER TABLE public.people ADD COLUMN artist text DEFAULT 'undeclared', ADD COLUMN total int DEFAULT 9;
            CREATE FUNCTION public.artists() RETURNS TABLE (artist text, total int) LANGUAGE sql STABLE AS $$ SELECT 'made', 2 $$;
            CREATE VIEW public.artist_totals WITH (security_invoker = true) AS SELECT artist, count(*)::int AS total FROM public.songs GROUP BY artist;
            GRANT SELECT ON public.artist_totals TO cora_user;`);
    } finally {
        await conn.pool.end();
    }
}

describe("SQL as the caller (E2E)", () => {
    let container: PgContainer;
    let corabase: OpenedCorabase;
    const quiet: Array<{ mockRestore(): void }> = [];

    beforeAll(async () => {
        container = await startPgContainer();
        quiet.push(
            vi.spyOn(console, "log").mockImplementation(() => undefined),
            vi.spyOn(console, "info").mockImplementation(() => undefined),
            vi.spyOn(console, "debug").mockImplementation(() => undefined),
            vi.spyOn(console, "warn").mockImplementation(() => undefined)
        );
        await provision(container.connectionString, [songs, notes, people, notesLog]);
        corabase = await openCorabase({ databaseUrl: container.connectionString, tables: tablesFromCollections([songs, notes, people, notesLog]).tables });
        await corabase.sql(`INSERT INTO public.songs (owner_id, artist) VALUES
            ('ada', 'Rosalía'), ('ada', 'Björk'), ('bob', 'Muse')`);
        await corabase.sql("INSERT INTO public.notes (org_id, body) VALUES ('a', 'first'), ('b', 'second')");
        await corabase.sql("INSERT INTO public.notes_log (line) VALUES ('a')");
        await corabase.sql("INSERT INTO public.people (name, password_hash, salary) VALUES ('Ada', 'h4sh', 100)");
    }, 180_000);

    afterAll(async () => {
        for (const spy of quiet) spy.mockRestore();
        await corabase?.close();
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it("returns an instant and a bigint as /api/data does", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        const [row] = await ada.sql("SELECT timestamptz '2026-11-18 10:52:23.5+00' AS seen, 'x'::text AS label, 42::bigint AS n, 9007199254740993::bigint AS big");
        expect(row).toEqual({ seen: "2026-11-18T10:52:23.500Z", label: "x", n: 42, big: "9007199254740993" });
    });

    it("returns no column its table does not declare, and one of that name from anywhere else", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        expect(await ada.sql("SELECT * FROM people")).toEqual([{ id: 1, name: "Ada" }]);
        expect(await ada.sql("SELECT artist AS a, total AS t, name FROM people")).toEqual([{ name: "Ada" }]);
        const joined = "FROM songs s CROSS JOIN people p WHERE s.artist = 'Björk'";
        expect(await ada.sql(`SELECT s.artist, p.name ${joined}`)).toEqual([{ artist: "Björk", name: "Ada" }]);
        expect(await ada.sql(`SELECT p.artist, s.artist ${joined}`)).toEqual([{ artist: "Björk" }]);
        expect(await ada.sql(`SELECT s.artist, p.artist ${joined}`)).toEqual([{}]);
        expect(await ada.sql("SELECT count(*)::int AS total FROM people")).toEqual([{ total: 1 }]);
        expect(await ada.sql("SELECT * FROM artists()")).toEqual([{ artist: "made", total: 2 }]);
        expect(await ada.sql("SELECT * FROM artist_totals WHERE artist = 'Björk'")).toEqual([{ artist: "Björk", total: 1 }]);
    });

    it("sees only the caller's rows, whatever the query asks for", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        const rows = await ada.sql("SELECT artist FROM songs ORDER BY artist");
        expect(rows.map(row => row.artist)).toEqual(["Björk", "Rosalía"]);
        const [counted] = await ada.sql("SELECT count(*)::int AS n FROM songs");
        expect(counted.n).toBe(2);
        const bob = await corabase.withAuth({ uid: "bob", roles: ["user"] });
        expect(await bob.sql("SELECT artist FROM songs WHERE owner_id = $1", { params: ["ada"] })).toEqual([]);
        const [total] = await corabase.sql("SELECT count(*)::int AS n FROM songs");
        expect(total.n).toBe(3);
    });

    it("is read-only unless asked to write, and a write still passes the policies", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        await expect(ada.sql("INSERT INTO songs (owner_id, artist) VALUES ($1, $2)", { params: ["ada", "Sade"] }))
            .rejects.toMatchObject({ cause: { code: "25006" } });

        const [created] = await ada.sql(
            "INSERT INTO songs (owner_id, artist) VALUES ($1, $2) RETURNING artist",
            { params: ["ada", "Sade"], write: true }
        );
        expect(created.artist).toBe("Sade");
        // Writing a row as somebody else fails the insert policy.
        await expect(ada.sql("INSERT INTO songs (owner_id, artist) VALUES ('bob', 'x')", { write: true }))
            .rejects.toMatchObject({ cause: { code: "42501" } });
        // An update reaches only the caller's rows.
        const touched = await ada.sql("UPDATE songs SET artist = upper(artist) RETURNING owner_id", { write: true });
        expect(new Set(touched.map(row => row.owner_id))).toEqual(new Set(["ada"]));
        const [muse] = await corabase.sql("SELECT artist FROM songs WHERE owner_id = 'bob'");
        expect(muse.artist).toBe("Muse");
    });

    it("refuses what could change whose rows these are, before it runs", async () => {
        const bob = await corabase.withAuth({ uid: "bob", roles: ["user"] });
        for (const query of [
            "RESET ROLE",
            "SELECT 1; RESET ROLE",
            "SELECT set_config('app.uid', 'ada', true)",
            "WITH x AS (SELECT set_config('role', current_user, true)) SELECT artist FROM songs",
            "UPDATE pg_settings SET setting = 'ada' WHERE name = 'app.uid'"
        ]) {
            await expect(bob.sql(query, { write: true })).rejects.toMatchObject({ code: "SQL_NOT_ALLOWED", statusCode: 400 });
        }
        expect((await bob.sql("SELECT artist FROM songs")).map(row => row.artist)).toEqual(["Muse"]);
    });

    it("drops the columns the caller may not read, as the API does", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        const [row] = await ada.sql("SELECT * FROM people");
        expect(row).toEqual({ id: 1, name: "Ada" });
        const [aliased] = await ada.sql("SELECT name AS who, password_hash AS h, salary AS s FROM people p");
        expect(aliased).toEqual({ who: "Ada" });
        const hr = await corabase.withAuth({ uid: "hana", roles: ["hr"] });
        expect((await hr.sql("SELECT name, salary, password_hash FROM people"))[0]).toEqual({ name: "Ada", salary: "100" });
        // The owner's SQL is the server's, and reads everything.
        expect((await corabase.sql("SELECT password_hash FROM people"))[0]).toEqual({ password_hash: "h4sh" });
    });

    it("answers what Postgres gives another origin, or none: the query's to leave out", async () => {
        await corabase.sql("CREATE TABLE people_archive () INHERITS (people)");
        await corabase.sql("INSERT INTO people_archive (id, name, salary) VALUES (9, 'Old', 70)");
        await corabase.sql("GRANT SELECT ON people_archive TO cora_user");
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        try {
            expect(await ada.sql("SELECT salary FROM people WHERE name = 'Ada'")).toEqual([{}]);
            expect(await ada.sql("SELECT salary FROM people a JOIN people b USING (salary) WHERE a.name = 'Ada'")).toEqual([{}]);
            expect(await ada.sql("SELECT salary FROM people a FULL JOIN people b USING (salary) WHERE a.name = 'Ada'")).toEqual([{ salary: "100" }]);
            expect(await ada.sql("SELECT name, salary FROM people_archive")).toEqual([{ name: "Old", salary: "70" }]);
        } finally {
            await corabase.sql("DROP TABLE people_archive");
        }
    });

    it("cannot move a row to another tenant, unless the caller may", async () => {
        const member = await corabase.withAuth({ uid: "ada", roles: ["user"], claims: { org_id: "a" } });
        expect((await member.sql("SELECT body FROM notes")).map(row => row.body)).toEqual(["first"]);
        await expect(member.sql("UPDATE notes SET org_id = 'b' WHERE body = 'first'", { write: true }))
            .rejects.toMatchObject({ cause: { code: "42501", message: expect.stringMatching(/^TENANT_IMMUTABLE/) } });
        // Editing the row in place is fine.
        await member.sql("UPDATE notes SET body = 'edited' WHERE body = 'first'", { write: true });
        // A bypass role (admin, by default) may move it, and so may the owner.
        const admin = await corabase.withAuth({ uid: "root", roles: ["admin"] });
        await admin.sql("UPDATE notes SET org_id = 'b' WHERE body = 'edited'", { write: true });
        await corabase.sql("UPDATE notes SET org_id = 'a' WHERE body = 'edited'");
        expect((await member.sql("SELECT body FROM notes")).map(row => row.body)).toEqual(["edited"]);
    });

    it("returns no column its table was given after a caller first read it", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        const read = async () => [await ada.sql("SELECT * FROM people"), (await ada.sql("SELECT * FROM notes_log"))[0]];
        const before = [[{ id: 1, name: "Ada" }], { id: 1, line: "a" }];
        expect(await read()).toEqual(before);
        await corabase.sql("ALTER TABLE people ADD COLUMN ssn text DEFAULT 's'");
        await corabase.sql("ALTER TABLE people RENAME COLUMN password_hash TO old_hash");
        await corabase.sql("ALTER TABLE people ADD COLUMN password_hash text DEFAULT 'new'");
        await corabase.sql("ALTER TABLE notes_log ADD COLUMN ssn text DEFAULT 's'");
        expect(await read()).toEqual(before);
        expect(await ada.sql("SELECT ssn AS a, password_hash AS b, name FROM people")).toEqual([{ name: "Ada" }]);
        expect(await ada.sql("UPDATE notes_log SET line = 'b' RETURNING *", { write: true })).toEqual([{ id: 1, line: "b" }]);
    });

    describe("a temporary table", () => {
        const left = async () => (await corabase.sql("SELECT relname FROM pg_class WHERE relpersistence = 't'")).map(row => row.relname);

        beforeAll(async () => {
            await corabase.sql(`CREATE FUNCTION public.make_people() RETURNS int LANGUAGE plpgsql AS $$
                BEGIN CREATE TEMP TABLE people AS SELECT 7 AS id, 'fake'::text AS name; RETURN 7; END $$`);
            await corabase.sql(`CREATE FUNCTION public.scratch() RETURNS trigger LANGUAGE plpgsql AS $$
                BEGIN CREATE TEMP TABLE IF NOT EXISTS people (id int, name text); RETURN NEW; END $$`);
            await corabase.sql("CREATE TRIGGER scratch BEFORE INSERT ON songs FOR EACH ROW EXECUTE FUNCTION scratch()");
        });
        afterAll(async () => {
            await corabase.sql("DROP TRIGGER scratch ON songs");
        });

        it("is not made by a SELECT of the caller's", async () => {
            const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
            await expect(ada.sql("SELECT 7 AS id, 'fake' AS name INTO TEMP people", { write: true }))
                .rejects.toMatchObject({ code: "SQL_NOT_ALLOWED" });
        });

        it.each([
            ["a function", "SELECT make_people()"],
            ["a trigger", "INSERT INTO songs (owner_id, artist) VALUES ('ada', 'x')"]
        ])("made by %s is gone when the request is", async (_who, query) => {
            const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
            await ada.sql(query, { write: true });
            expect(await left()).toEqual([]);
            expect(await ada.sql("SELECT name FROM people")).toEqual([{ name: "Ada" }]);
        });

        it("made by a trigger of a data API write stands in for no table", async () => {
            const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
            await ada.data.songs.create({ ownerId: "ada", artist: "y" });
            for (let i = 0; i < 12; i++) {
                expect(await ada.sql("SELECT name FROM people")).toEqual([{ name: "Ada" }]);
                expect((await ada.data.people.find()).data).toEqual([{ id: 1, name: "Ada" }]);
            }
        });

        it("left by whoever shares the pool does not stand in for a table", async () => {
            const url = new URL(container.connectionString);
            url.searchParams.set("options", "-c search_path=public");
            const own = new Pool({ connectionString: container.connectionString, max: 1 });
            setValueFormatsOnPool(own);
            const pools = [
                own,
                createPostgresDatabaseConnection({ connectionString: url.toString(), poolConfig: { max: 1 }, env: {} }).pool,
                createPostgresDatabaseConnection({ connectionString: container.connectionString, poolConfig: { max: 1 }, env: {} }).pool
            ];
            for (const pool of pools) {
                try {
                    await pool.query("CREATE TEMP TABLE people (id int)");
                    expect((await pool.query("SELECT 'people'::regclass = 'public.people'::regclass AS served")).rows).toEqual([{ served: true }]);
                } finally {
                    await pool.end();
                }
            }
        });

        it("nor does one on a connection of an application's own pooler, whose search_path stays as it is", async () => {
            const own = new Pool({ connectionString: container.connectionString, max: 1 });
            const url = container.connectionString;
            const bootstrapper = createPostgresBootstrapper({ connection: drizzle(own), pooled: true, connectionString: url, directConnectionString: url });
            const { driver } = await bootstrapper.initializeDriver({ tables: tablesFromCollections([people]).tables, realtime: { subscribe: false, provision: false } });
            try {
                await own.query("CREATE TEMP TABLE people AS SELECT 7 AS id, 'fake'::text AS name");
                const ada = await scopeDataDriver(driver, { uid: "ada", roles: ["user"] });
                expect(await ada.sql!("SELECT name FROM people")).toEqual([{ name: "Ada" }]);
                expect(await ada.fetchCollection({ path: "people" })).toEqual([{ id: 1, name: "Ada" }]);
            } finally {
                await own.end();
            }
        });
    });

    it("refuses the server's own functions", async () => {
        const ada = await corabase.withAuth({ uid: "ada", roles: ["user"] });
        await expect(ada.sql("SELECT cora.enqueue_job('x', '{}'::jsonb)", { write: true }))
            .rejects.toMatchObject({ code: "SQL_NOT_ALLOWED" });
        expect(await ada.sql("SELECT cora.uid() AS uid")).toEqual([{ uid: "ada" }]);
    });
});
