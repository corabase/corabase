/**
 * A connection of the application's own need not be node-postgres: a mock, a
 * serverless driver, PGlite. What the server listens to on a pg-pool, to keep
 * a lost connection from ending the process, some of them do not have.
 */
import { describe, expect, it } from "@jest/globals";
import { EventEmitter } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { drizzle as drizzlePglite } from "drizzle-orm/pglite";
import { keepPoolThroughLostConnections } from "../src/connection";
import type { DrizzleClient } from "../src/interfaces";
import { inTransaction } from "../src/pipelined-transaction";
import { returnClientsOfTransactions } from "../src/transaction-clients";

const empty = { rows: [], rowCount: 0, command: "", oid: 0, fields: [] };
let sent: string[] = [];
let released = 0;

const query = async (statement: string | { text: string }) => {
    sent.push(typeof statement === "string" ? statement : statement.text);
    return empty;
};
const client = (own: object = {}) => ({ query, release: () => { released += 1; }, ...own });

/** A pool as drizzle takes one, with nothing on it but `own`. */
const poolOf = (own: Record<string, unknown>): Pool => Object.create(Pool.prototype,
    Object.fromEntries(Object.entries({ totalCount: 0, query, ...own }).map(([name, value]) => [name, { value }])));

/** One that says which client it hands out, as a pg-pool does. */
const announcing = (make: () => object): Pool => {
    const events = new EventEmitter();
    return poolOf({
        on: events.on.bind(events),
        listenerCount: events.listenerCount.bind(events),
        connect: async () => {
            const taken = make();
            events.emit("acquire", taken);
            return taken;
        }
    });
};

const pools: Record<string, () => Pool> = {
    "a pool with no events": () => poolOf({ connect: async () => client(), on: undefined, listenerCount: undefined }),
    "a pool whose clients have none": () => announcing(() => client()),
    "a pool whose clients' connections have none": () => announcing(() => client({ on: () => undefined, connection: {} }))
};

describe.each(Object.keys(pools))("%s", (which) => {
    it("runs transactions as it did, and gets each client back once", async () => {
        sent = [];
        released = 0;
        const pool = pools[which]();
        const db = drizzle(pool);
        keepPoolThroughLostConnections(pool);
        returnClientsOfTransactions(db);
        await db.transaction((tx) => tx.execute(sql`select 1`));
        await expect(db.transaction(async () => { throw new Error("out of stock"); })).rejects.toThrow("out of stock");
        expect(sent.map((statement) => statement.trim())).toEqual(["begin", "select 1", "commit", "begin", "rollback"]);
        expect(released).toBe(2);
    });
});

it("PGlite runs transactions as it did", async () => {
    const pglite = new PGlite();
    const db: DrizzleClient = drizzlePglite(pglite);
    keepPoolThroughLostConnections(pglite);
    returnClientsOfTransactions(db);
    const { rows } = await inTransaction(db, (tx) => tx.execute(sql`select 1 AS one`));
    expect(rows).toEqual([{ one: 1 }]);
    await expect(db.transaction(async () => { throw new Error("out of stock"); })).rejects.toThrow("out of stock");
    await pglite.close();
});
