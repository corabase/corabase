/**
 * A request whose client has gone does not stay in line for a connection.
 *
 * One locked table holds every connection of the pool, and then everybody
 * waits. Those who gave up waited on, and were served one after another once
 * the lock went, ahead of the people still there: 60 of 100 places in line
 * belonged to nobody.
 *
 * A write is another matter: whoever sends one and hangs up, a webhook, a tab
 * closed right after Save, has asked for it to be stored, and nobody could tell
 * them that it was not. It waits its turn whoever is there to hear of it.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { createAdaptorServer } from "@hono/node-server";
import { Hono } from "hono";
import type { Pool, PoolClient } from "pg";
import WebSocket from "ws";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { pgTable, text } from "drizzle-orm/pg-core";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { logger } from "@corabase/server";
import { RestApiGenerator } from "../../server/src/api/rest/api-generator";
import { errorHandler } from "../../server/src/api/errors";
import type { HonoEnv } from "../../server/src/api/types";
import { createPostgresDatabaseConnection, VALUE_FORMATS_STATEMENT } from "../src/connection";
import { connectionFor, LEAVES_WITH_CLIENT } from "../src/leave-with-client";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { createPostgresWebSocket } from "../src/websocket";
import { fakePostgres, type FakePostgres } from "./helpers/fake-postgres";
import { testUser } from "./helpers/spg-a-driver";

const MAX = 2;
const notes = defineTable("notes", { columns: { id: col.text().primaryKey(), body: col.text() }, rls: [{ operation: "all", access: "public" }] });

let database: FakePostgres;
let pool: Pool;
let db: NodePgDatabase<Record<string, unknown>>;
let driver: PostgresBackendDriver;
let server: http.Server;
let port: number;
/** The connections a locked table holds. */
let held: PoolClient[];

const until = async (what: string, condition: () => boolean) => {
    for (const end = Date.now() + 3000; !condition();) {
        if (Date.now() > end) throw new Error(`never happened: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 2));
    }
};
const inLine = (count: number) => until(`${count} in line, not ${pool.waitingCount}`, () => pool.waitingCount === count);
/** What was sent to the database for a request, without what a connection is told first. */
const sent = () => database.received.filter((statement) => statement !== VALUE_FORMATS_STATEMENT && statement !== "select 1");
const lockEverything = async () => { held = await Promise.all(Array.from({ length: MAX }, () => pool.connect())); };
const unlock = () => { for (const client of held.splice(0)) client.release(); };
/** Every connection back, and each usable. */
const poolIsWhole = async () => {
    unlock();
    await until("every connection back", () => pool.waitingCount === 0 && pool.idleCount === pool.totalCount);
    await Promise.all(Array.from({ length: MAX + 1 }, () => pool.query("select 1")));
};

/** A request over a real connection, which `leave()` closes. */
function send(method: string, path: string, body?: unknown) {
    const request = http.request({ host: "127.0.0.1", port, method, path, agent: false, headers: { "content-type": "application/json" } });
    const status = new Promise<number | undefined>((resolve) => {
        request.on("error", () => resolve(undefined));
        request.on("response", (response) => { response.resume(); response.on("end", () => resolve(response.statusCode)); });
    });
    request.end(body === undefined ? undefined : JSON.stringify(body));
    return { leave: () => { request.destroy(); }, status };
}

beforeEach(async () => {
    for (const level of ["error", "warn", "info", "debug"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined);
    held = [];
    database = await fakePostgres();
    ({ pool, db } = createPostgresDatabaseConnection({
        connectionString: database.url, poolConfig: { max: MAX, connectionTimeoutMillis: 5000 }, env: {}
    }));
    const compiled = compileSchema([notes]);
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    registry.registerPgTable(pgTable("notes", { id: text("id").primaryKey(), body: text("body") }), "notes");
    const realtime = new RealtimeService(db, registry);
    driver = new PostgresBackendDriver(db, realtime, registry);
    realtime.setDataDriver(driver);

    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/api/data/*", async (c, next) => {
        c.set("driver", await driver.withAuth(testUser()));
        await next();
    });
    app.route("/api/data", new RestApiGenerator({ descriptors: compiled.map((t) => t.descriptor) }, driver).generateRoutes());
    const listening = createAdaptorServer({ fetch: app.fetch });
    if (!(listening instanceof http.Server)) throw new Error("not an http server");
    server = listening;
    createPostgresWebSocket({ server, realtimeService: realtime, driver, auth: { requireAuth: false } });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    ({ port } = server.address() as AddressInfo);
});

afterEach(async () => {
    unlock();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await database.close();
    if (pool.idleCount === pool.totalCount) await pool.end();
    jest.restoreAllMocks();
});

describe("a request whose client goes while it waits for a connection", () => {
    it.each([["a list", "GET", "/api/data/notes", undefined], ["a row", "GET", "/api/data/notes/a", undefined],
        ["a count", "GET", "/api/data/notes/count", undefined], ["a search", "POST", "/api/data/notes/query", { limit: 1 }]
    ])("%s leaves the line and is never sent", async (_, method, path, body) => {
        const ask = () => send(method, path, body);
        await ask().status;
        const one = sent();
        expect(one).not.toEqual([]);
        database.received.length = 0;
        await lockEverything();
        const requests = Array.from({ length: 3 }, ask);
        await inLine(3);
        requests[0].leave();
        requests[1].leave();
        await inLine(1);
        expect(sent()).toEqual([]);
        unlock();
        expect(await requests[2].status).toBeDefined();
        await poolIsWhole();
        expect(sent()).toEqual(one);
    });

    it.each([["a create", "POST", "/api/data/notes", { id: "a", body: "b" }],
        ["an update, whose row is read first", "PATCH", "/api/data/notes/a", { body: "b" }],
        ["a delete", "DELETE", "/api/data/notes/a", undefined],
        ["several rows", "POST", "/api/data/notes/bulk", { rows: [{ id: "a", body: "b" }] }],
        ["a batch", "POST", "/api/data/_batch", { operations: [{ op: "create", table: "notes", values: { id: "a", body: "b" } }] }]
    ])("%s is made all the same", async (_, method, path, body) => {
        await send(method, path, body).status;
        const one = sent();
        expect(one).not.toEqual([]);
        database.received.length = 0;
        await lockEverything();
        const request = send(method, path, body);
        await inLine(1);
        request.leave();
        await request.status;
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(pool.waitingCount).toBe(1);
        unlock();
        await until("what a client that stayed had sent", () => sent().length >= one.length);
        await poolIsWhole();
        expect(sent()).toEqual(one);
    });

    it("a write by a frame of a socket that closes is made too", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
        await new Promise((resolve) => socket.on("open", resolve));
        await lockEverything();
        socket.send(JSON.stringify({ type: "SAVE", requestId: "1", payload: { path: "notes", id: "a", values: { id: "a", body: "b" }, status: "new" } }));
        await inLine(1);
        socket.terminate();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(pool.waitingCount).toBe(1);
        unlock();
        await until("the row stored", () => /insert into/i.test(sent().join("; ")));
        await poolIsWhole();
    });

    it("a read by a frame of a socket that closes leaves too, and so does what it subscribed to", async () => {
        const socket = new WebSocket(`ws://127.0.0.1:${port}/`);
        await new Promise((resolve) => socket.on("open", resolve));
        await lockEverything();
        socket.send(JSON.stringify({ type: "COUNT", requestId: "1", payload: { path: "notes" } }));
        socket.send(JSON.stringify({ type: "FETCH_COLLECTION", requestId: "2", payload: { path: "notes" } }));
        socket.send(JSON.stringify({ type: "subscribe_collection", payload: { path: "notes", subscriptionId: "s" } }));
        await inLine(3);
        socket.terminate();
        await inLine(0);
        await poolIsWhole();
        expect(sent()).toEqual([]);
    });

    it("a first read two sockets wait for stays until both have gone", async () => {
        const sockets = [1, 2].map(() => new WebSocket(`ws://127.0.0.1:${port}/`));
        await Promise.all(sockets.map((socket) => new Promise((resolve) => socket.on("open", resolve))));
        await lockEverything();
        const frames: string[] = [];
        sockets[1].on("message", (data) => frames.push(String(data)));
        for (const socket of sockets) socket.send(JSON.stringify({ type: "subscribe_collection", payload: { path: "notes", subscriptionId: "s" } }));
        await inLine(1);
        await new Promise((resolve) => setTimeout(resolve, 50));
        sockets[0].terminate();
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(pool.waitingCount).toBe(1);
        unlock();
        await until("the other's rows", () => frames.some((frame) => frame.includes("collection_update")));
        sockets[1].terminate();
        await poolIsWhole();
    });
});

describe("what is not left undone", () => {
    /** A driver for a client that is there until `gone.abort()`. */
    const scoped = async () => {
        const gone = new AbortController();
        const own = await driver.withAuth(testUser());
        own[LEAVES_WITH_CLIENT](() => gone.signal);
        return { own, gone };
    };

    it("a write that has its connection commits, and so does what comes after it", async () => {
        const { own, gone } = await scoped();
        database.slow(20);
        const write = own.sql("update notes set body = 'marker'", { write: true });
        await until("the write begun", () => pool.totalCount === 1);
        await until("its connection", () => sent().length > 0);
        gone.abort();
        await expect(write).resolves.toEqual([]);
        expect(sent().join("; ")).toMatch(/begin.*marker.*commit/is);
        database.slow(0);
        // What the request does once it has written waits its turn like anybody.
        await lockEverything();
        const after = own.sql("select 'marker 2'");
        await inLine(1);
        unlock();
        await expect(after).resolves.toEqual([]);
        await poolIsWhole();
    });

    it("a write sent and not waited for is made while there are connections", async () => {
        const { own, gone } = await scoped();
        gone.abort();
        await expect(own.sql("update notes set body = 'marker'", { write: true })).resolves.toEqual([]);
        expect(sent().join("; ")).toMatch(/begin.*marker.*commit/is);
    });

    it("the write that records its outcome ends the leaving for the whole request", async () => {
        const { own, gone } = await scoped();
        const recording = own.recordingOutcome(driver, () => []);
        if (!recording) throw new Error("records elsewhere");
        await recording.sql("update notes set body = 'marker'", { write: true });
        await lockEverything();
        const after = own.sql("select 'marker 2'");
        await inLine(1);
        gone.abort();
        unlock();
        await expect(after).resolves.toEqual([]);
        await poolIsWhole();
    });

    it("code of the application's own, which said nothing of a client, waits on", async () => {
        const own = await driver.withAuth(testUser());
        await lockEverything();
        const read = own.sql("select 'marker'");
        await inLine(1);
        unlock();
        await expect(read).resolves.toEqual([]);
        await poolIsWhole();
    });
});

describe("a place in line", () => {
    const waiting = () => {
        const gone = new AbortController();
        return { gone, connection: connectionFor(pool, { signal: () => gone.signal, writing: false }, false) };
    };
    const refused = { statusCode: 499, code: "CLIENT_CLOSED_REQUEST", expected: true };

    it("given up in the moment a connection was handed over gives that back, once", async () => {
        await lockEverything();
        const { gone, connection } = waiting();
        held.shift()!.release();
        gone.abort();
        await expect(connection).rejects.toMatchObject(refused);
        await poolIsWhole();
        expect(pool.totalCount).toBe(MAX);
    });

    it("given up before it was taken is never taken", async () => {
        await lockEverything();
        const gone = new AbortController();
        gone.abort();
        await expect(connectionFor(pool, { signal: () => gone.signal, writing: false }, false)).rejects.toMatchObject(refused);
        expect(pool.waitingCount).toBe(0);
    });

    it("leaves the others theirs, in their order", async () => {
        await lockEverything();
        const [first, second, third] = [waiting(), waiting(), waiting()];
        second.gone.abort();
        await expect(second.connection).rejects.toMatchObject(refused);
        const order: number[] = [];
        const served = [first, third].map(async ({ connection }, index) => {
            const client = await connection;
            order.push(index);
            client.release();
        });
        unlock();
        await Promise.all(served);
        expect(order).toEqual([0, 1]);
        // Gone after it was served: nothing is left to give up.
        first.gone.abort();
        await poolIsWhole();
    });

    it("asks about the client only when it has to wait", async () => {
        const signal = jest.fn(() => new AbortController().signal);
        (await connectionFor(pool, { signal, writing: false }, false)).release();
        expect(signal).not.toHaveBeenCalled();
    });
});
