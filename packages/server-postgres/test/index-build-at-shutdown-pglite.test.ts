/**
 * A background index build does not outlive the backend that scheduled it.
 *
 * The builds start seconds after the boot, on the application's own pool. A
 * backend shut down before then left the timer running, so the build began on
 * a pool already closed, and one that had begun held a client the pool's
 * `end()` waits for.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { col, defineTable, type InitializedDriver } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

const authors = defineTable("authors", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    indexes: [{ columns: ["title"] }],
    rls: "admin-only"
});

let pglite: PGlite;
beforeEach(() => { pglite = new PGlite(); });
afterEach(async () => {
    jest.useRealTimers();
    if (!pglite.closed) await pglite.close();
});

const indexes = async (): Promise<string[]> =>
    (await pglite.query<{ name: string }>("SELECT indexname AS name FROM pg_indexes ORDER BY 1")).rows.map(row => row.name);

/** The indexes once the 5 s start delay and the 60 s fallback have both passed. */
async function indexesMinutesLater(): Promise<string[]> {
    await jest.advanceTimersByTimeAsync(120_000);
    // A build is a dozen statements, one after another on this same database.
    let last = await indexes();
    for (let round = 0; round < 40; round++) {
        await new Promise(resolve => setImmediate(resolve));
        last = await indexes();
    }
    return last;
}

async function open() {
    const tables = compileSchema([authors, posts]);
    const bootstrapper = createPostgresBootstrapper({ connection: pgliteNodePg(pglite) });
    const driver = await bootstrapper.initializeDriver({ tables, introspectCollections: false, provision: true, realtime: false });
    const realtime = await bootstrapper.initializeRealtime!({}, driver);
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "performance"] });
    return { bootstrapper, driver, tables, shutdown: async () => { await realtime!.destroy!(); } };
}

const HISTORY_INDEX = "idx_history_updated_at";

describe("the background index builds of a backend", () => {
    /** Both kinds left to build: the history sweep's, and one a live table is missing. */
    async function booted() {
        const { bootstrapper, driver, tables, shutdown } = await open();
        await pglite.exec("CREATE TABLE public.authors (id integer PRIMARY KEY); CREATE TABLE public.posts (id integer PRIMARY KEY, title text)");
        await bootstrapper.ensureTableSchema!(tables, driver);
        await bootstrapper.initializeHistory!(true, driver);
        const before = await indexes();
        expect(before).not.toContain(HISTORY_INDEX);
        expect(before.filter(name => name.startsWith("posts_title"))).toEqual([]);
        return { before, shutdown };
    }

    it("run some seconds after its boot", async () => {
        const { shutdown } = await booted();
        const after = await indexesMinutesLater();
        expect(after).toContain(HISTORY_INDEX);
        expect(after.filter(name => name.startsWith("posts_title"))).toHaveLength(1);
        await shutdown();
    });

    it("do not run once it has shut down", async () => {
        const { before, shutdown } = await booted();
        await shutdown();
        expect(await indexesMinutesLater()).toEqual(before);
    });

    // A server's boot adds the missing tables, columns and indexes before it
    // opens the driver. The managed runtime hands that step the connection it
    // opened and nothing else; a server of your own hands it nothing.
    it.each([
        ["the connection alone", (connection: ReturnType<typeof pgliteNodePg>) => ({ internals: { db: connection } } as InitializedDriver)],
        ["no driver at all", () => undefined]
    ])("belong to the driver opened after them, when the schema step was given %s", async (_name, before) => {
        const tables = compileSchema([authors, posts]);
        const connection = pgliteNodePg(pglite);
        const bootstrapper = createPostgresBootstrapper({ connection });
        await pglite.exec("CREATE TABLE public.authors (id integer PRIMARY KEY); CREATE TABLE public.posts (id integer PRIMARY KEY, title text)");
        jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "queueMicrotask", "performance"] });
        await bootstrapper.ensureTableSchema!(tables, before(connection));
        const driver = await bootstrapper.initializeDriver({ tables, introspectCollections: false, provision: true, realtime: false });
        const realtime = await bootstrapper.initializeRealtime!({}, driver);
        const atBoot = await indexes();
        expect(atBoot.filter(name => name.startsWith("posts_title"))).toEqual([]);
        await realtime!.destroy!();
        expect(await indexesMinutesLater()).toEqual(atBoot);
    });
});
