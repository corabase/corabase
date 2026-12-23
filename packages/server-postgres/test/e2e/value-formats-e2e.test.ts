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
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

import { PGVECTOR_IMAGE, startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresBootstrapper, createPostgresDatabaseConnection, openCorabase, type OpenedCorabase } from "../../src/index.js";
import { DatabasePoolManager } from "../../src/databasePoolManager.js";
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

    it(`${name}: serves each value as any database does, and takes it back unchanged`, async () => {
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

    it(`${name}: and behind a pooler, by the role's own defaults`, async () => {
        const first = createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: 1, pooled: true }, env: {} });
        await ensurePooledRoleDefaults(first.pool, url, { provision: true });
        await first.pool.end();
        const { pool } = createPostgresDatabaseConnection({ connectionString: url, poolConfig: { max: 1, pooled: true }, env: {} });
        try {
            expect((await pool.query(DAY_FIRST)).rows).toEqual([{ style: `ISO, ${style.slice(-3)}`, month }]);
            const { rows } = await pool.query("SELECT day::text AS day, data::text AS data, ratio::text AS ratio FROM readings");
            expect(rows).toEqual([{ day: ROW.day, data: "\\x5c00ff", ratio: String(ROW.ratio) }]);
        } finally {
            await pool.end();
        }
    });
});
