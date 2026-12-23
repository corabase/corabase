/**
 * E2E: a database whose own `DateStyle`, `IntervalStyle`, `bytea_output` or
 * `extra_float_digits` spells values another way is served the same values.
 *
 * Each of them changes the text Postgres answers with, and that text is what
 * a value is read from: under `German` an instant came back as
 * `02.01.2026 03:04:05 GMT`, and a day as the day the display text happened to
 * parse to. The order of day and month in a `DateStyle` is about reading, not
 * writing, and stays the database's own.
 *
 * Requires Docker.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

import { PGVECTOR_IMAGE, startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresBootstrapper, createPostgresDatabaseConnection, openCorabase, type OpenedCorabase } from "../../src/index.js";
import { DatabasePoolManager } from "../../src/databasePoolManager.js";
import { inTransaction } from "../../src/pipelined-transaction.js";
import { ensurePooledRoleDefaults } from "../../src/pooled-database.js";
import { onOwnSession } from "../../src/services/sql-script.js";

const READINGS = compileSchema([defineTable("readings", {
    columns: {
        id: col.integer().primaryKey(),
        at: col.timestamp({ withTimezone: true }),
        day: col.date(),
        many: col.timestamp({ withTimezone: true }).array(),
        ratio: col.doublePrecision(),
        data: col.bytea()
    },
    rls: "admin-only"
})]);

const ROW = {
    id: 1,
    at: "2026-01-02T03:04:05.123Z",
    day: "2026-02-03",
    many: ["2026-01-02T03:04:05.000Z"],
    ratio: 0.1 + 0.2,
    data: "XAD/"
};
const STORED = "SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') AS at, to_char(day, 'YYYY-MM-DD') AS day, " +
    "ratio = 0.1::float8 + 0.2::float8 AS ratio, encode(data, 'hex') AS data FROM readings WHERE id = 1";
const SAME = { at: "2026-01-02 03:04:05.123", day: "2026-02-03", ratio: true, data: "5c00ff" };

/** `text` as one statement of the extended protocol; pg's own type does not list the option. */
const extended = (text: string, values?: unknown[]): pg.QueryConfig & { queryMode: "extended" } => ({ text, values, queryMode: "extended" });

/** What `DateStyle` a session says it has, and what `03/02/2026` is a day of there. */
const DAY_FIRST = "SELECT current_setting('DateStyle') AS style, extract(month FROM '03/02/2026'::date)::int AS month";

describe.each([
    ["german", "German, DMY", 2],
    ["sql_dmy", "SQL, DMY", 2],
    ["postgres_mdy", "Postgres, MDY", 3]
])("a database with DateStyle %s", (name, style, month) => {
    let container: PgContainer;
    let url: string;
    let corabase: OpenedCorabase;
    const quiet: Array<{ mockRestore(): void }> = [];

    beforeAll(async () => {
        container = await startPgContainer({ image: PGVECTOR_IMAGE });
        url = container.connectionString;
        quiet.push(vi.spyOn(console, "log").mockImplementation(() => undefined), vi.spyOn(console, "info").mockImplementation(() => undefined));
        const owner = new pg.Client({ connectionString: url });
        await owner.connect();
        for (const [setting, value] of Object.entries({
            DateStyle: style, IntervalStyle: "sql_standard", bytea_output: "escape", extra_float_digits: "0", TimeZone: "America/Caracas"
        })) await owner.query(`ALTER DATABASE rebase SET ${setting} = '${value}'`);
        await owner.end();
        const conn = createPostgresDatabaseConnection({ connectionString: url });
        try {
            const bootstrapper = createPostgresBootstrapper({ connectionString: url, connection: conn.db });
            const driverResult = await bootstrapper.initializeDriver({ tables: READINGS, realtime: { subscribe: false, provision: false } });
            await bootstrapper.ensureTableSchema!(READINGS, driverResult);
            await bootstrapper.ensureRlsRuntime!(driverResult);
            await bootstrapper.ensureTablePolicies!(READINGS, driverResult);
            await bootstrapper.finalizeSecurityPosture!(driverResult);
        } finally {
            await conn.pool.end();
        }
        corabase = await openCorabase({ databaseUrl: url, tables: READINGS, pool: { max: 1 } });
    }, 180_000);

    afterAll(async () => {
        for (const spy of quiet) spy.mockRestore();
        await corabase?.close();
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);

    it(`${name}: serves each value like every other database, and takes it back unchanged`, async () => {
        const readings = corabase.dataAsAdmin.readings;
        expect(await readings.create(ROW)).toMatchObject(ROW);
        const read = await readings.findById(1);
        expect(read).toMatchObject(ROW);
        await readings.update(1, { ...read });
        expect(await corabase.sql(STORED)).toEqual([SAME]);
        const { data } = await readings.find({ where: { at: ["==", ROW.at], day: ["==", ROW.day] } });
        expect(data).toEqual([read]);
        expect(await corabase.sqlAsAdmin("SELECT at, day, data, '1 day -02:00'::interval AS span FROM readings", { apiValues: true }))
            .toEqual([{ at: ROW.at, day: ROW.day, data: ROW.data, span: "1 day -02:00:00" }]);
    });

    it(`${name}: reads a day with its month where the database has it`, async () => {
        expect(await corabase.sql(DAY_FIRST)).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
    });

    it(`${name}: does so on a pool of the application's own, and on another database's`, async () => {
        const own = new pg.Pool({ connectionString: url, max: 1 });
        const manager = new DatabasePoolManager(url);
        try {
            const opened = await openCorabase({ connection: drizzle(own), tables: READINGS });
            expect(await opened.dataAsAdmin.readings.findById(1)).toMatchObject(ROW);
            // The connection it was opened with is one the application had already used.
            expect((await own.query(DAY_FIRST)).rows).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
            expect((await manager.getPool("rebase").query(DAY_FIRST)).rows).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
        } finally {
            await own.end();
            await manager.shutdown();
        }
    });

    it(`${name}: and after a console run put its session back`, async () => {
        const { pool } = createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: 1 }, env: {} });
        try {
            await onOwnSession(pool, {}, async (connection) => { await connection.query("SET DateStyle = 'SQL, YMD'"); });
            expect((await pool.query(DAY_FIRST)).rows).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
        } finally {
            await pool.end();
        }
    });

    describe(`${name}: and behind a pooler, whose sessions other programs get`, () => {
        const TEXTS = "SELECT day::text AS day, data::text AS data, ratio::text AS ratio FROM readings";
        const AS_TEXT = { day: ROW.day, data: "\\x5c00ff", ratio: String(ROW.ratio) };
        let pool: pg.Pool;
        let db: ReturnType<typeof createPostgresDatabaseConnection>["db"];

        beforeAll(async () => {
            quiet.push(vi.spyOn(console, "warn").mockImplementation(() => undefined));
            ({ pool, db } = createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: 1, pooled: true }, env: {} }));
            await ensurePooledRoleDefaults(pool, url, { provision: true, pools: [pool] });
        });
        afterEach(async () => {
            // Nothing stays with the connection, nor with the role.
            expect((await pool.query("SHOW DateStyle")).rows).toEqual([{ DateStyle: style }]);
            expect((await pool.query("SHOW bytea_output")).rows).toEqual([{ bytea_output: "escape" }]);
            expect((await pool.query("SELECT setconfig FROM pg_db_role_setting WHERE setrole <> 0")).rows
                .flatMap((row: { setconfig: string[] }) => row.setconfig).filter((set) => !set.startsWith("search_path"))).toEqual([]);
        });
        afterAll(async () => { await pool?.end(); });

        it("a statement of its own reads like every other, however it is sent", async () => {
            expect((await pool.query(TEXTS)).rows).toEqual([AS_TEXT]);
            expect((await pool.query(`/* by id */ ${TEXTS} WHERE id = $1`, [1])).rows).toEqual([AS_TEXT]);
            expect((await pool.query({ text: TEXTS, rowMode: "array" })).rows).toEqual([Object.values(AS_TEXT)]);
            expect((await pool.query(`WITH r AS (${TEXTS}) SELECT * FROM r; SELECT 'a;b' AS last`))).toMatchObject([{ rows: [AS_TEXT] }, { rows: [{ last: "a;b" }] }]);
            expect(await new Promise((resolve, reject) => { pool.query(TEXTS, (error, result) => { if (error) reject(error); else resolve(result.rows); }); })).toEqual([AS_TEXT]);
            expect((await pool.query(DAY_FIRST)).rows).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
            expect((await pool.query("UPDATE readings SET day = day RETURNING day::text AS day")).rows).toEqual([{ day: ROW.day }]);
        });

        it("a transaction does, whoever opens it", async () => {
            const texts = sql.raw(TEXTS);
            expect((await db.execute(texts)).rows).toEqual([AS_TEXT]);
            expect((await db.transaction(async (tx) => tx.execute(texts), { isolationLevel: "serializable", accessMode: "read only" })).rows).toEqual([AS_TEXT]);
            expect((await inTransaction(db, async (tx) => tx.execute(texts))).rows).toEqual([AS_TEXT]);
            const client = await pool.connect();
            try {
                expect(await client.query("BEGIN")).toMatchObject({ command: "BEGIN" });
                expect((await client.query(TEXTS)).rows).toEqual([AS_TEXT]);
                await client.query("ROLLBACK");
                expect((await client.query(TEXTS)).rows).toEqual([AS_TEXT]);
            } finally {
                client.release();
            }
        });

        it("a statement with values keeps the limit it asks for", async () => {
            const started = Date.now();
            const limited: pg.QueryConfig & { query_timeout: number } = { text: "SELECT pg_sleep($1)", values: [2], query_timeout: 200 };
            await expect(pool.query(limited)).rejects.toThrow("Query read timeout");
            expect(Date.now() - started).toBeLessThan(1500);
        });

        it("a statement keeps the protocol it asks for", async () => {
            expect((await pool.query(extended(TEXTS))).rows).toEqual([AS_TEXT]);
            expect((await pool.query(extended(TEXTS, []))).rows).toEqual([AS_TEXT]);
            await expect(pool.query(extended(`${TEXTS}; SELECT 1`))).rejects.toMatchObject({ code: "42601" });
        });

        it.each([
            ["begin -- of the import", 1],
            ["begin; -- of the import; and more", 1],
            ["/* a; /* b; */ c; */ begin /* d; */;", 1],
            ["; begin", 1],
            ["begin; set local statement_timeout = 5000", 2],
            [`begin; ${TEXTS}`, 2]
        ])("a transaction opened with %j has them from there on", async (opening, answers) => {
            const client = await pool.connect();
            try {
                const opened: unknown = await client.query(opening);
                const all = Array.isArray(opened) ? opened : [opened];
                expect(all).toHaveLength(answers);
                expect(all[0]).toMatchObject({ command: "BEGIN" });
                if (opening.endsWith(TEXTS)) expect(all[1]).toMatchObject({ rows: [AS_TEXT] });
                expect((await client.query(TEXTS)).rows).toEqual([AS_TEXT]);
                await client.query("ROLLBACK");
                await expect(client.query("begin; select 1 from nowhere")).rejects.toMatchObject({ code: "42P01", position: "22" });
                await client.query("ROLLBACK");
                expect(await client.query(extended("begin"))).toMatchObject({ command: "BEGIN" });
                expect((await client.query(TEXTS)).rows).toEqual([AS_TEXT]);
            } finally {
                await client.query("ROLLBACK");
                client.release();
            }
        });

        it("a text that starts with a semicolon, or with any number of comments, reads as fast as it is short", async () => {
            expect((await pool.query(`; ${TEXTS}`)).rows).toEqual([AS_TEXT]);
            expect((await pool.query(`; ${TEXTS} WHERE id = $1`, [1])).rows).toEqual([AS_TEXT]);
            expect(JSON.stringify((await pool.query("EXPLAIN SELECT 1 FROM readings WHERE day = '2026-02-03'")).rows)).toContain("2026-02-03");
            const started = Date.now();
            await pool.query(`${"/* a */ ".repeat(26)}VACUUM readings`);
            expect(Date.now() - started).toBeLessThan(1000);
        });

        it("a server booted on a pool the application says is pooled leaves its sessions as they are", async () => {
            const own = new pg.Pool({ connectionString: url, max: 1 });
            try {
                const bootstrapper = createPostgresBootstrapper({ connection: drizzle(own), pooled: true, connectionString: url, directConnectionString: url });
                const { driver } = await bootstrapper.initializeDriver({ tables: READINGS, realtime: { subscribe: false, provision: false } });
                expect((await own.query("SHOW DateStyle")).rows).toEqual([{ DateStyle: style }]);
                expect((await own.query(TEXTS)).rows).toEqual([AS_TEXT]);
                expect(await driver.fetchOne({ path: "readings", id: 1 })).toMatchObject({ id: 1, day: ROW.day, ratio: ROW.ratio });
            } finally {
                await own.end();
            }
        });

        it("a statement that must be alone, and an error's place in it, are as they were", async () => {
            await pool.query("VACUUM readings");
            await expect(pool.query("SELECT 1 FROM nowhere")).rejects.toMatchObject({ code: "42P01", position: "15" });
            await expect(pool.query("SELECT $1::int FROM nowhere", [1])).rejects.toMatchObject({ code: "42P01", position: "21" });
        });
    });
});
