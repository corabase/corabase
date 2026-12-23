/**
 * How a connection's values are spelled is set by a statement of its own when
 * the connection is new. That statement can fail like any other: what it costs
 * then, and whom, is held here.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { Pool } from "pg";
import { logger } from "@corabase/server";
import { createPostgresDatabaseConnection, keepPoolThroughLostConnections, servePooled, setValueFormatsOnPool, VALUE_FORMATS_STATEMENT } from "../src/connection";
import { fakePostgres, type FakePostgres } from "./helpers/fake-postgres";

const CONNECT_MS = 200;
const SET = VALUE_FORMATS_STATEMENT;

let server: FakePostgres;
let pool: Pool;

beforeEach(async () => {
    for (const level of ["error", "warn", "debug"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
    server = await fakePostgres();
});
afterEach(async () => {
    server.heal();
    await pool.end();
    await server.close();
    jest.restoreAllMocks();
});

const pools: Record<string, () => Pool> = {
    "the server's pool": () => createPostgresDatabaseConnection({
        connectionString: server.url, poolConfig: { max: 1, connectionTimeoutMillis: CONNECT_MS }, env: {}
    }).pool,
    "a pool the application made": () => {
        const own = new Pool({ connectionString: server.url, max: 1, connectionTimeoutMillis: CONNECT_MS });
        keepPoolThroughLostConnections(own);
        setValueFormatsOnPool(own);
        return own;
    }
};

describe.each(Object.keys(pools))("a new connection of %s", (which) => {
    beforeEach(() => { pool = pools[which](); });

    it("is told once, before anything is asked of it", async () => {
        await pool.query("select 1");
        await pool.query("select 2");
        const client = await pool.connect();
        await client.query("select 3");
        client.release();
        expect(server.received).toEqual([SET, "select 1", "select 2", "select 3"]);
    });

    it.each(["reset", "ended", "silent"] as const)("is not handed out when that fails, and leaves its place to the next (%s)", async (how) => {
        server.fail("settings", how);
        const started = performance.now();
        // Nothing of the caller's was sent: the database could not be reached.
        await expect(pool.query("update a set b = 1")).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE", statusCode: 503 });
        await expect(pool.connect()).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE", statusCode: 503 });
        // Waited for as long as a connection is, not as long as a statement may take.
        expect(performance.now() - started).toBeLessThan(CONNECT_MS * 2 + 1_500);
        expect(server.received.filter(statement => statement !== SET)).toEqual([]);
        server.heal();
        await pool.query("select 1");
        expect(server.received.at(-1)).toBe("select 1");
    });
});

describe("a pool the application made", () => {
    it("needs nothing of its pg-pool that an older one lacks: `onConnect` came with pg 8.20", async () => {
        pool = pools["a pool the application made"]();
        expect(pool.options.onConnect).toBeUndefined();
    });

    it("has the connection it was already using told too, once it is given back", async () => {
        pool = new Pool({ connectionString: server.url, max: 1 });
        const held = await pool.connect();
        await held.query("select 1");
        setValueFormatsOnPool(pool);
        held.release();
        await pool.query("select 2");
        expect(server.received).toEqual(["select 1", SET, "select 2"]);
    });

    it("is told nothing for a session when a pooler hands its sessions to other programs", async () => {
        pool = new Pool({ connectionString: server.url, max: 1 });
        servePooled(pool);
        setValueFormatsOnPool(pool);
        await pool.query("select 1");
        expect(server.received).toEqual(["select 1"]);
    });
});
