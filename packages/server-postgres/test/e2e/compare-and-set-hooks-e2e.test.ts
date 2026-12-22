/**
 * E2E: a filtered write and an upsert's `where` are a compare-and-set on a
 * table with per-row work too.
 *
 * Without a hook the statement that writes is the one that checks the filter.
 * With one the rows are read first and written one by one, so two callers
 * could both read revision 1, and both be told they saved it. Two
 * connections are needed to see it, which PGlite does not have.
 *
 * Nothing here waits for a length of time. The first writer is held inside its
 * hook; the second is started and watched until it has either reached the
 * hook as well or is waiting for the first one's row lock; then both go on.
 *
 * Requires Docker.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { buildSdkData, compileSchema } from "@corabase/common";
import { col, defineTable, type SDKTableClient } from "@corabase/types";

import { PostgresBackendDriver } from "../../src/PostgresBackendDriver.js";
import { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry.js";
import { readCatalogueSchema } from "../../src/schema/catalogue-schema.js";
import { planSchema } from "../../src/schema/plan/plan-schema.js";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl.js";
import { RealtimeService } from "../../src/services/realtimeService.js";
import { testUser } from "../helpers/spg-b-fixtures.js";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";

/** Writers now inside a hook, and what each of them waits for. */
let entered = 0;
let gate: Promise<void> = Promise.resolve();

async function pauseInHook(): Promise<void> {
    entered += 1;
    await gate;
}

const saves = defineTable("cas_saves", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        player: col.text().unique(),
        rev: col.integer(),
        body: col.text()
    },
    hooks: {
        beforeSave: async ({ values }) => {
            await pauseInHook();
            return values;
        },
        beforeDelete: pauseInHook
    },
    rls: "admin-only"
});

const user = testUser({ uid: "u1", roles: ["admin"] });

let container: PgContainer;
let pool: pg.Pool;
let watcher: pg.Pool;
let realtime: RealtimeService;
let driver: PostgresBackendDriver;

const writer = async (): Promise<SDKTableClient> => buildSdkData(await driver.withAuth(user)).table("cas_saves");

beforeAll(async () => {
    container = await startPgContainer();
    pool = new pg.Pool({ connectionString: container.connectionString, max: 4, application_name: "cas_writers" });
    watcher = new pg.Pool({ connectionString: container.connectionString, max: 1 });
    const compiled = compileSchema([saves]);
    await pool.query("DROP TABLE IF EXISTS cas_saves");
    await pool.query(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({
        client: { query: async (statement: string, values?: unknown[]) => ({ rows: (await pool.query(statement, values)).rows }) },
        tables: compiled.map(table => table.descriptor),
        defaultSchema: "public"
    });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = drizzle({ client: pool, schema: catalogue.tables });
    realtime = new RealtimeService(orm, registry);
    driver = new PostgresBackendDriver(orm, realtime, registry);
}, 180_000);

beforeEach(async () => {
    entered = 0;
    await pool.query("TRUNCATE cas_saves RESTART IDENTITY");
    await pool.query("INSERT INTO cas_saves (player, rev, body) VALUES ('ada', 1, 'start')");
});

afterAll(async () => {
    await realtime?.destroy();
    await pool?.end();
    await watcher?.end();
    if (container) await stopPgContainer(container.containerName);
}, 60_000);

/** Poll until `reached` holds, or `writer` has settled without getting there. */
async function until(reached: () => boolean | Promise<boolean>, writer: Promise<unknown>): Promise<void> {
    let settled = false;
    const done = () => { settled = true; };
    writer.then(done, done);
    while (!settled && !await reached()) await new Promise(resolve => setTimeout(resolve, 5));
}

async function writerWaitsForALock(): Promise<boolean> {
    const { rows } = await watcher.query(
        "SELECT 1 FROM pg_stat_activity WHERE application_name = 'cas_writers' AND wait_event_type = 'Lock'"
    );
    return rows.length > 0;
}

/** Run `first` up to its hook, start `second` against it, and answer both. */
async function race<T>(first: () => Promise<T>, second: () => Promise<T>): Promise<[T, T]> {
    let open: () => void = () => undefined;
    gate = new Promise(resolve => { open = resolve; });
    try {
        const one = first();
        await until(() => entered === 1, one);
        const two = second();
        await until(async () => entered === 2 || await writerWaitsForALock(), two);
        open();
        return await Promise.all([one, two]);
    } finally {
        open();
    }
}

const stored = async () => (await pool.query("SELECT rev, body FROM cas_saves ORDER BY id")).rows;

describe("compare-and-set on a table with hooks (E2E)", () => {
    it("lets one of two updateWhere calls over the same revision save", async () => {
        const [ada, bo] = [await writer(), await writer()];
        const save = (table: SDKTableClient, body: string) => () =>
            table.updateWhere({ where: { rev: ["==", 1] } }, { body, rev: { $inc: 1 } });
        const [first, second] = await race(save(ada, "first"), save(bo, "second"));

        expect(first).toHaveLength(1);
        expect(second).toEqual([]);
        expect(await stored()).toEqual([{ rev: 2, body: "first" }]);
    });

    it("lets one of two upserts whose `where` names the same revision save", async () => {
        const [ada, bo] = [await writer(), await writer()];
        const save = (table: SDKTableClient, body: string) => () =>
            table.upsert({ player: "ada", rev: 2, body }, { onConflict: ["player"], where: { rev: ["==", 1] } });
        const [first, second] = await race(save(ada, "first"), save(bo, "second"));

        expect(first).toMatchObject({ body: "first" });
        expect(second).toBeUndefined();
        expect(await stored()).toEqual([{ rev: 2, body: "first" }]);
    });

    it("does not delete a row another write moved out of deleteWhere's filter", async () => {
        const [ada, bo] = [await writer(), await writer()];
        const [updated, deleted] = await race<unknown>(
            () => ada.updateWhere({ where: { rev: ["==", 1] } }, { rev: 2 }),
            () => bo.deleteWhere({ where: { rev: ["==", 1] } })
        );

        expect(updated).toHaveLength(1);
        expect(deleted).toBe(0);
        expect(await stored()).toEqual([{ rev: 2, body: "start" }]);
    });

    it("still updates and deletes every row the filter matches when nobody else writes", async () => {
        await pool.query("INSERT INTO cas_saves (player, rev, body) VALUES ('bo', 1, 'b'), ('cy', 5, 'c')");
        const table = await writer();
        expect(await table.updateWhere({ where: { rev: ["==", 1] } }, { rev: 3 })).toHaveLength(2);
        expect(await table.deleteWhere({ where: { rev: ["==", 3] } })).toBe(2);
        expect(await stored()).toEqual([{ rev: 5, body: "c" }]);
    });
});
