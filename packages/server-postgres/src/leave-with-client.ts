/**
 * A request whose client has gone gives up its place in line for a connection.
 *
 * One locked table is enough to hold every connection of the pool, and then
 * everybody waits: those who closed the tab or gave up too, whose retries stand
 * in line behind them. Served in turn, each did its work for nobody first.
 *
 * Only a request that waits leaves, and only before its first write has a
 * connection. From then on it is finished whoever is there to hear of it, so
 * no write is cut half way: not the statement, nor what follows its commit. A
 * request that finds a connection free is served as ever, so a write sent and
 * not waited for is still made.
 */
import type { Pool, PoolClient } from "pg";
import { ApiError } from "@corabase/server";

/**
 * The method a driver scoped to one request has for the server to say whose
 * client it serves. By its global name and not an import: a bundle's driver may
 * run on a server older than this.
 */
export const LEAVES_WITH_CLIENT: unique symbol = Symbol.for("corabase.db.leavesWithClient");

/** The client a driver works for. */
export interface ServedClient {
    /** Aborted once it has gone. Asked for only when the request has to wait. */
    signal(): AbortSignal;
    /** Set once a write has a connection: from then on nothing is left undone. */
    writing: boolean;
}

/** Tell `driver`, scoped to one frame of a socket, how to learn that the socket has closed. */
export function leaveWithClient(driver: object, signal: () => AbortSignal): void {
    const told: unknown = Reflect.get(driver, LEAVES_WITH_CLIENT);
    if (typeof told === "function") Reflect.apply(told, driver, [signal]);
}

/** Nobody is left to read this answer; it is here for the request log. */
const clientHasGone = (): ApiError =>
    new ApiError(499, "CLIENT_CLOSED_REQUEST", "The client went away while its request waited for a database connection, so nothing was read or written.", undefined, true);

/** Whether `pool` has no connection to give now. */
function isFull(pool: Pool): boolean {
    return pool.idleCount <= pool.waitingCount && pool.totalCount >= pool.options.max;
}

/** Those waiting in `pool`, a list of its own: without it one who left is handed a connection, and hands it back. */
function lineOf(pool: Pool): unknown[] {
    const line: unknown = Reflect.get(pool, "_pendingQueue");
    return Array.isArray(line) ? line : [];
}

/** `pool.connect()`, until `signal` says that nobody waits for it any more. */
function connectUnlessGone(pool: Pool, signal: AbortSignal): Promise<PoolClient> {
    if (signal.aborted) return Promise.reject(clientHasGone());
    return new Promise((resolve, reject) => {
        const line = lineOf(pool);
        const before = line.length;
        const connecting = pool.connect();
        const place = line.length > before ? line[before] : undefined;
        let left = false;
        const leave = () => {
            left = true;
            const at = place === undefined ? -1 : line.indexOf(place);
            if (at >= 0) line.splice(at, 1);
            reject(clientHasGone());
        };
        signal.addEventListener("abort", leave, { once: true });
        connecting.then((client) => {
            // Handed over in the moment it left.
            if (left) return client.release();
            signal.removeEventListener("abort", leave);
            resolve(client);
        }, (error: unknown) => {
            signal.removeEventListener("abort", leave);
            reject(error);
        });
    });
}

/** A connection of `pool` for a transaction of the request `served` is the client of; for anybody else, `pool.connect()`. */
export async function connectionFor(pool: Pool, served: ServedClient | undefined, writes: boolean): Promise<PoolClient> {
    const client = await (served && !served.writing && isFull(pool) ? connectUnlessGone(pool, served.signal()) : pool.connect());
    if (served && writes) served.writing = true;
    return client;
}
