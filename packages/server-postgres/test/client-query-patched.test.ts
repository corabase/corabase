/**
 * Tracing and monitoring libraries put their own `query` on the prototype of
 * pg's `Client`, some after the first connection was taken from the pool. What
 * this package watches a client's statements with must not hide it.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import pg, { type Pool } from "pg";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { logger } from "@corabase/server";
import { createPostgresDatabaseConnection } from "../src/connection";
import { inTransaction } from "../src/pipelined-transaction";
import { fakePostgres, type FakePostgres } from "./helpers/fake-postgres";

const TIMEOUT_MS = 150;
const original = pg.Client.prototype.query;

let server: FakePostgres;
let pool: Pool;
let db: NodePgDatabase<Record<string, unknown>>;
/** The statements the patch saw. */
let seen: string[];

const textOf = (statement: unknown): unknown => typeof statement === "object" && statement !== null ? Reflect.get(statement, "text") : statement;

function patch(): void {
    Object.defineProperty(pg.Client.prototype, "query", {
        configurable: true,
        writable: true,
        value: function patched(this: pg.Client, ...args: unknown[]): unknown {
            seen.push(String(textOf(args[0])));
            return Reflect.apply(original, this, args);
        }
    });
}
function unpatch(): void {
    Object.defineProperty(pg.Client.prototype, "query", { configurable: true, writable: true, value: original });
}

beforeEach(async () => {
    for (const level of ["error", "warn", "debug"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
    seen = [];
    server = await fakePostgres();
    ({ pool, db } = createPostgresDatabaseConnection({
        connectionString: server.url,
        poolConfig: { max: 1, queryTimeout: TIMEOUT_MS, connectionTimeoutMillis: TIMEOUT_MS },
        env: {}
    }));
    // The one connection, taken once before anybody patches.
    await pool.query("select 0");
});
afterEach(async () => {
    unpatch();
    await server.close();
    await pool.end();
    jest.restoreAllMocks();
});

/** Every way pg takes a statement. */
const forms: Record<string, (client: pg.PoolClient) => Promise<unknown>> = {
    "a promise": (client) => client.query("select 1"),
    "values": (client) => client.query("select 1", []),
    "a prepared statement": (client) => client.query({ name: "one", text: "select 1", values: [] }),
    "a callback": (client) => new Promise((resolve, reject) => {
        client.query("select 1", (error, result) => { if (error) reject(error); else resolve(result); });
    }),
    "a callback after the values": (client) => new Promise((resolve, reject) => {
        client.query("select 1", [], (error, result) => { if (error) reject(error); else resolve(result); });
    }),
    "a submittable": (client) => new Promise((resolve, reject) => {
        const statement = new pg.Query("select 1");
        statement.on("end", resolve);
        statement.on("error", reject);
        expect(client.query(statement)).toBe(statement);
    })
};

describe("pg's Client patched after its first checkout", () => {
    it.each(Object.keys(forms))("sees %s, and it is answered", async (form) => {
        patch();
        const client = await pool.connect();
        try {
            await forms[form](client);
            expect(seen).toEqual(["select 1"]);
            unpatch();
            await forms[form](client);
            expect(seen).toEqual(["select 1"]);
        } finally {
            client.release();
        }
    });

    it.each<[string, () => Promise<unknown>]>([
        ["the pool's own query", () => pool.query("select 1")],
        ["a drizzle statement", () => db.execute(sql`select 1`)],
        ["a drizzle transaction", () => db.transaction((tx) => tx.execute(sql`select 1`))],
        ["a pipelined transaction", () => inTransaction(db, (tx) => tx.execute(sql`select 1`))]
    ])("sees %s", async (_name, run) => {
        patch();
        await run();
        expect(seen).not.toEqual([]);
    });

    it("still has its connection closed with a statement nobody answers", async () => {
        patch();
        server.fail("select", "silent");
        await expect(db.transaction((tx) => tx.execute(sql`select 1`))).rejects.toMatchObject({ code: "DATABASE_UNAVAILABLE" });
        expect(pool.totalCount).toBe(0);
    });
});

it("a client that has a query of its own keeps it", async () => {
    await pool.end();
    ({ pool, db } = createPostgresDatabaseConnection({ connectionString: server.url, poolConfig: { max: 1 }, env: {} }));
    pool.on("connect", (client) => {
        const inherited = client.query;
        Object.defineProperty(client, "query", {
            configurable: true,
            writable: true,
            value: (...args: unknown[]): unknown => {
                seen.push(String(textOf(args[0])));
                return Reflect.apply(inherited, client, args);
            }
        });
    });
    await pool.query("select 1");
    expect(seen).toContain("select 1");
});
