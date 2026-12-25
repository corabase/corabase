/**
 * E2E: the lock a write takes before its UPDATE is the UPDATE's own.
 *
 * A row pointing at another holds a key-share lock on it until its
 * transaction ends. An UPDATE that gives the other row a new value under a
 * unique index waits for that; one that does not goes past it. A write that
 * locks its rows first has to know which of the two it is:
 *
 * - too weak, and the UPDATE after it waits for the transaction that added the
 *   child, which waits for the lock already held when it goes on to write the
 *   same row (a rollup): a deadlock;
 * - too strong for a value sent back unchanged, as a form sends the whole
 *   row, and it waits for that whole transaction where Postgres alone would not.
 *
 * A `.rollup()` locks the parent after the child's own key-share lock on it,
 * and is held to the same.
 *
 * Two connections are needed to see it, which PGlite does not have. Nothing
 * here waits for a length of time: the write is watched until it has answered
 * or waits for a lock.
 *
 * Requires Docker.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { buildSdkData, compileSchema } from "@corabase/common";
import { col, defineTable, rel, type AnyTableDef, type SDKTableClient } from "@corabase/types";

import { PostgresBackendDriver } from "../../src/PostgresBackendDriver.js";
import { PostgresTableRegistry } from "../../src/model/PostgresTableRegistry.js";
import { readCatalogueSchema } from "../../src/schema/catalogue-schema.js";
import { generatePostgresTriggersDdl } from "../../src/schema/generate-postgres-ddl-logic.js";
import { planSchema } from "../../src/schema/plan/plan-schema.js";
import { renderPostgresDdl } from "../../src/schema/plan/render-ddl.js";
import { RealtimeService } from "../../src/services/realtimeService.js";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";

const posts: AnyTableDef = defineTable("lock_posts", {
    columns: { id: col.integer().primaryKey(), slug: col.varchar({ length: 40 }).unique(), price: col.numeric({ precision: 10, scale: 2 }).unique(), title: col.text(), replies: col.integer().notNull().default(0) },
    rls: "admin-only"
});
const replies: AnyTableDef = defineTable("lock_replies", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity() },
    relations: { post: rel.belongsTo(() => posts, { localKey: "post_id" }) },
    rls: "admin-only"
});

const carts: AnyTableDef = defineTable("lock_carts", {
    columns: { id: col.integer().primaryKey(), itemCount: col.integer().notNull().default(0).rollup("items", { count: true }) },
    relations: { items: rel.hasMany(() => items, { foreignKey: "cart_id" }) },
    rls: "admin-only"
});
const items: AnyTableDef = defineTable("lock_items", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity() },
    relations: { cart: rel.belongsTo(() => carts, { localKey: "cart_id" }) },
    rls: "admin-only"
});

let container: PgContainer;
let pool: pg.Pool;
let repliers: pg.Pool;
let watcher: pg.Pool;
let realtime: RealtimeService;
let table: SDKTableClient;
let listen: () => () => void;
let stopListening: (() => void) | undefined;

beforeAll(async () => {
    container = await startPgContainer();
    pool = new pg.Pool({ connectionString: container.connectionString, max: 4, application_name: "lock_writers" });
    repliers = new pg.Pool({ connectionString: container.connectionString, max: 2 });
    watcher = new pg.Pool({ connectionString: container.connectionString, max: 1 });
    const compiled = compileSchema([posts, replies, carts, items]);
    await pool.query("CREATE SCHEMA IF NOT EXISTS cora");
    await pool.query(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    await pool.query(generatePostgresTriggersDdl(compiled));
    const catalogue = await readCatalogueSchema({
        client: { query: async (statement: string, values?: unknown[]) => ({ rows: (await pool.query(statement, values)).rows }) },
        tables: compiled.map(({ descriptor }) => descriptor),
        defaultSchema: "public"
    });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, pgTable] of Object.entries(catalogue.tables)) registry.registerPgTable(pgTable, name);
    const orm = drizzle({ client: pool, schema: catalogue.tables });
    realtime = new RealtimeService(orm, registry);
    const driver = new PostgresBackendDriver(orm, realtime, registry);
    table = buildSdkData(driver).table("lock_posts");
    listen = () => driver.listenCollection({ path: "lock_posts", filter: { title: ["==", "a"] }, onUpdate: () => undefined });
}, 180_000);

beforeEach(async () => {
    await pool.query("TRUNCATE lock_posts, lock_replies; INSERT INTO lock_posts (id, slug, price, title) VALUES (1, 'one', 1.50, 'a'), (2, 'two', 2.50, 'a')");
});

afterAll(async () => {
    stopListening?.();
    await realtime?.destroy();
    await pool?.end();
    await repliers?.end();
    await watcher?.end();
    if (container) await stopPgContainer(container.containerName);
}, 60_000);

/** Until `work` waits for a lock, or has ended without; says which. */
async function waitsForALock(work: Promise<unknown>): Promise<boolean> {
    let ended = false;
    const end = () => { ended = true; };
    work.then(end, end);
    while (!ended) {
        const { rows } = await watcher.query("SELECT 1 FROM pg_stat_activity WHERE application_name = 'lock_writers' AND wait_event_type = 'Lock'");
        if (rows.length > 0) return true;
    }
    return false;
}

/**
 * Runs `write` beside a transaction that has added a reply to post 1 and then
 * writes that post, as a rollup does. Says whether it waited for it.
 */
async function besideAReply(write: () => Promise<unknown>): Promise<"went past" | "waited"> {
    const other = await repliers.connect();
    try {
        await other.query("BEGIN; INSERT INTO lock_replies (post_id) VALUES (1)");
        const writing = write();
        const waited = await waitsForALock(writing);
        await other.query("UPDATE lock_posts SET replies = replies + 1 WHERE id = 1; COMMIT");
        await writing;
        return waited ? "waited" : "went past";
    } finally {
        await other.query("ROLLBACK");
        other.release();
    }
}

const writes: [string, (data: Record<string, unknown>) => Promise<unknown>][] = [
    ["PATCH", data => table.update(1, data)],
    ["an update by filter", data => table.updateWhere({ where: { id: ["==", 1] } }, data)],
    ["a bulk PATCH", data => table.updateMany([{ id: 1, data }, { id: 2, data: { slug: "two", title: "a" } }])]
];

describe.each([["with a filtered list open", true], ["with none", false]])("a write beside a row being added that points at its row, %s", (_name, open) => {
    beforeAll(() => { if (open) stopListening = listen(); else { stopListening?.(); stopListening = undefined; } });

    it.each(writes)("%s that sends unchanged unique values back goes past it", async (_write, run) => {
        expect(await besideAReply(() => run({ slug: "one", price: "1.5", title: "b" }))).toBe("went past");
        expect((await pool.query("SELECT slug, title, replies FROM lock_posts WHERE id = 1")).rows).toEqual([{ slug: "one", title: "b", replies: 1 }]);
    }, 30_000);

    it.each(writes)("%s with a new unique value waits for it, and is no deadlock", async (_write, run) => {
        expect(await besideAReply(() => run({ slug: "new", title: "b" }))).toBe("waited");
        expect((await pool.query("SELECT slug, title, replies FROM lock_posts WHERE id = 1")).rows).toEqual([{ slug: "new", title: "b", replies: 1 }]);
    }, 30_000);
});

it("two rows added at once under one parent with a rollup are no deadlock", async () => {
    await pool.query("INSERT INTO lock_carts (id) VALUES (1)");
    const adds = await Promise.all([repliers.connect(), repliers.connect()]);
    try {
        // An INSERT checks its foreign key and then runs the rollup. Taking the
        // check's lock by hand puts each of the two between those steps.
        for (const add of adds) await add.query("BEGIN; SELECT 1 FROM lock_carts WHERE id = 1 FOR KEY SHARE");
        await Promise.all(adds.map(add => add.query("INSERT INTO lock_items (cart_id) VALUES (1)").then(() => add.query("COMMIT"))));
    } finally {
        await Promise.all(adds.map(async add => {
            await add.query("ROLLBACK");
            add.release();
        }));
    }
    expect((await pool.query("SELECT item_count FROM lock_carts")).rows).toEqual([{ item_count: 2 }]);
}, 30_000);
