import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import { Hono } from "hono";
import { createIdempotencyStore } from "../src/api/rest/idempotency";
import { errorHandler } from "../src/api/errors";
import type { HonoEnv } from "../src/api/types";
import { logger } from "../src/utils/logger";
import { fakeDataDriver } from "./helpers/server-a-fakes";

/**
 * A key nobody could ask about is not a free one. The write may be the second
 * sending of one already stored, so it is refused, to be sent again, and never
 * made without its key — unless the database said there is no table for keys.
 */
const failedQuery = (cause: Error) => Object.assign(new Error("Failed query: …", { cause }), { query: "…" });
const pgError = (code: string, message = "…") => failedQuery(Object.assign(new Error(message), { code }));

const UNANSWERED: [name: string, error: Error, code: string][] = [
    ["the connection lost", failedQuery(new Error("Connection terminated unexpectedly")), "DATABASE_UNAVAILABLE"],
    ["the server shutting down", pgError("57P01"), "DATABASE_UNAVAILABLE"],
    ["every pooled connection busy", failedQuery(new Error("timeout exceeded when trying to connect")), "DB_POOL_EXHAUSTED"],
    ["a connection too slow to open", failedQuery(new Error("Connection terminated due to connection timeout")), "DB_CONNECT_TIMEOUT"],
    ["the server out of connections", pgError("53300"), "DB_CONNECTIONS_EXHAUSTED"],
    ["a database that takes no writes now", pgError("25006"), "DATABASE_READ_ONLY"],
    ["the server out of memory", pgError("53200"), "DATABASE_UNAVAILABLE"],
    ["a pooler that is full", pgError("XX000"), "DATABASE_UNAVAILABLE"],
    ["a disk that fails", pgError("58030"), "DATABASE_UNAVAILABLE"],
    ["a login refused", pgError("28000"), "DATABASE_UNAVAILABLE"],
    ["a password changed first there", pgError("28P01"), "DATABASE_UNAVAILABLE"],
    ["a database that is not there", pgError("3D000"), "DATABASE_UNAVAILABLE"],
    ["a database closed to connections", pgError("55000", 'database "app" is not currently accepting connections'), "DATABASE_UNAVAILABLE"],
    ["a pooled connection left in a failed transaction", pgError("25P02"), "DATABASE_UNAVAILABLE"],
    ["a statement prepared on another pooled connection", pgError("26000"), "DATABASE_UNAVAILABLE"],
    ["a statement a pooled connection has already", pgError("42P05"), "DATABASE_UNAVAILABLE"],
    ["no answer in the client's time limit", failedQuery(new Error("Query read timeout")), "DATABASE_UNAVAILABLE"],
    ["a connection closed under it", failedQuery(new Error("Connection terminated")), "DATABASE_UNAVAILABLE"],
    ["a client that was closed", failedQuery(new Error("Client was closed and is not queryable")), "DATABASE_UNAVAILABLE"],
    ["a failure nobody named", failedQuery(new Error("…")), "DATABASE_UNAVAILABLE"]
];

/** A store whose first statement matching `failing` fails as given, `times` over; one that fails to create has no table yet. */
function storeFailing(failing: RegExp, error: Error, { provision, times = 1 }: { provision?: boolean; times?: number } = {}) {
    let left = times;
    let there = !failing.source.startsWith("CREATE");
    const driver = fakeDataDriver({
        admin: {
            executeSql: jest.fn(async (sql: string) => {
                if (failing.test(sql) && left-- > 0) throw error;
                if (/^\s*CREATE TABLE/.test(sql)) there = true;
                if (/WHERE false/.test(sql) && !there) throw pgError("42P01");
                return /^\s*INSERT/i.test(sql) ? [{ lease: "2026-01-01 00:00:00+00" }] : [];
            })
        }
    });
    const store = createIdempotencyStore(driver, { provision })!;
    const app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.post("/", async c => c.json(await store.claim("k", "u", "fp")));
    const claim = async () => {
        const response = await app.request("/", { method: "POST" });
        const body = await response.json() as { status?: string; lease?: string; error?: { code: string } };
        return { status: response.status, said: body.error?.code ?? body.status, keyed: body.lease !== undefined, retryAfter: response.headers.has("Retry-After") };
    };
    return { claim, store };
}

const KEYED = { status: 200, said: "claimed", keyed: true, retryAfter: false };
const UNKEYED = { status: 200, said: "claimed", keyed: false, retryAfter: false };

beforeEach(() => { for (const level of ["warn", "error"] as const) jest.spyOn(logger, level).mockImplementation(() => undefined); });
afterEach(() => { jest.restoreAllMocks(); });

describe("a table for keys that is there already", () => {
    it.each(["42501", "P0001"])("is used by a server whose schema changes are refused with %s", async (code) => {
        const { claim } = storeFailing(/^\s*(?:CREATE|ALTER|REVOKE|DO)\b/, pgError(code), { times: Infinity });
        expect(await claim()).toEqual(KEYED);
        expect(await claim()).toEqual(KEYED);
    });

    it("is not made again", async () => {
        const sent: string[] = [];
        const executeSql = jest.fn(async (sql: string) => { sent.push(sql.trim()); return /^\s*INSERT|pg_class/.test(sql) ? [{ lease: "now" }] : []; });
        await createIdempotencyStore(fakeDataDriver({ admin: { executeSql } }))!.claim("k", "u", "fp");
        expect(sent.filter(sql => /^(?:CREATE|ALTER)/.test(sql))).toEqual([]);
    });
});

describe("a key the database did not answer about", () => {
    describe.each([
        ["making its table", /CREATE TABLE/, {}],
        ["reading a table it may not make", /WHERE false/, { provision: false }],
        ["claiming it", /^\s*INSERT/, {}]
    ])("while %s", (_step, statement, options) => {
        it.each(UNANSWERED)("refuses the write for %s, and honours the key when it is sent again", async (_name, error, code) => {
            const { claim } = storeFailing(statement, error, options);
            expect(await claim()).toEqual({ status: 503, said: code, keyed: false, retryAfter: true });
            expect(await claim()).toEqual(KEYED);
        });

        it.each(["42P01", "42501", "42P10", "3F000", "55000", "P0001"])("lets the write through unkeyed for %s, which no retry changes, and says so once", async (code) => {
            const { claim } = storeFailing(statement, pgError(code), { ...options, times: Infinity });
            jest.useFakeTimers({ now: 0 });
            for (let i = 0; i < 3; i++) {
                expect(await claim()).toEqual(UNKEYED);
                jest.setSystemTime(Date.now() + 60_000);
            }
            jest.useRealTimers();
            expect(logger.warn).toHaveBeenCalledTimes(1);
            expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Idempotency-Key is ignored"), expect.objectContaining({ detail: expect.stringContaining(code) }));
        });
    });

    describe("once a key was kept here", () => {
        /** A store that keeps keys until `refuse` says with what it stops, for good unless `heals`. */
        function keptThen(code: string, heals: RegExp | undefined, options: { provision?: boolean } = {}) {
            let refusing = false;
            const executeSql = jest.fn(async (sql: string) => {
                if (heals?.test(sql)) refusing = false;
                if (refusing && /WHERE false|^\s*INSERT/.test(sql)) throw pgError(code);
                return /^\s*INSERT/.test(sql) ? [{ lease: "now" }] : [];
            });
            const store = createIdempotencyStore(fakeDataDriver({ admin: { executeSql } }), options)!;
            const claim = () => store.claim("k", "u", "fp");
            return { claim, refuse: () => { refusing = true; }, answer: () => { refusing = false; } };
        }

        it.each(["42501", "P0001", "42P10"])("does not take %s for a place that keeps none", async (code) => {
            const { claim, refuse, answer } = keptThen(code, undefined);
            expect(await claim()).toMatchObject({ lease: "now" });
            refuse();
            for (let i = 0; i < 2; i++) await expect(claim()).rejects.toMatchObject({ statusCode: 503, code: "DATABASE_UNAVAILABLE" });
            // The operator is told why.
            expect(logger.warn).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ error: expect.objectContaining({ cause: expect.objectContaining({ code }) }) }));
            answer();
            expect(await claim()).toMatchObject({ lease: "now" });
        });

        it("makes a table that was dropped again", async () => {
            const { claim, refuse } = keptThen("42P01", /^\s*CREATE TABLE/);
            await claim();
            refuse();
            await expect(claim()).rejects.toMatchObject({ statusCode: 503 });
            expect(await claim()).toMatchObject({ lease: "now" });
        });
    });

    it("asks once per wait for a table it may not have, not once per request", async () => {
        const { claim } = storeFailing(/CREATE SCHEMA/, pgError("42501"));
        expect(await claim()).toEqual(UNKEYED);
        expect(await claim()).toEqual(UNKEYED);
    });

    it("makes the table again when another instance was making it", async () => {
        const { claim } = storeFailing(/CREATE TABLE/, pgError("23505", "duplicate key value violates unique constraint \"pg_type_typname_nsp_index\""));
        expect(await claim()).toEqual(KEYED);
    });

    it("does not take a key given back between two looks at it for its own", async () => {
        const executeSql = jest.fn(async () => []);
        const store = createIdempotencyStore(fakeDataDriver({ admin: { executeSql } }))!;
        expect(await store.claim("k", "u", "fp")).toEqual({ status: "in-flight" });
    });

    it("tells a provisioning run the table is not there", async () => {
        const { store } = storeFailing(/CREATE TABLE/, UNANSWERED[0][1]);
        expect(await store.ensureTable()).toBe(false);
        expect(await store.ensureTable()).toBe(true);
    });
});
