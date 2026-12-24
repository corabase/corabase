/**
 * What one write by id costs the lists that are open on its table.
 *
 * `listen({ where: { owner: ["==", me] } })` open for thousands of people is
 * one read when one of them edits a row: the write says which row it replaced
 * and which it left, and only the lists either can be in look again. A PATCH
 * that stopped reading the row first stopped saying the former, and every one
 * of those lists was read for every edit.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { PG_NOTIFY_CHANNEL, RealtimeService } from "../src/services/realtimeService";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { testUser } from "./helpers/spg-b-fixtures";

const columns = { id: col.integer().primaryKey(), ownerId: col.text().notNull(), title: col.text() };
const RLS = [{ operation: "all", using: "true" }] as const;
const plain = defineTable("plain", { columns, rls: [...RLS] });
const kept = defineTable("kept", { columns, rls: [...RLS], history: true });
const binned = defineTable("binned", { columns: { ...columns, deletedAt: col.timestamp({ withTimezone: true }) }, rls: [...RLS], softDelete: true });
const TABLES = ["plain", "kept", "binned"] as const;

const LISTS = 30;
const user = (i: number) => `u${i}`;
const u1 = testUser({ uid: "u1", roles: ["user"] });

let s: PgliteStand;
/** Whose lists each instance read since the last write. */
let read: Map<RealtimeService, string[]>;

/** `LISTS` people, each with the list of their own rows of `table` open on `on`. */
async function openLists(on: RealtimeService, table: string) {
    const readers: string[] = [];
    read.set(on, readers);
    for (let i = 0; i < LISTS; i++) {
        on.addClient(`c${i}`, fakeRealtimeSocket());
        await on.handleClientMessage(`c${i}`,
            { type: "subscribe_collection", payload: { path: table, subscriptionId: "s", filter: { ownerId: ["==", user(i)] } } },
            { uid: user(i), roles: ["user"] });
    }
    const fetch = on["fetchCollectionWithAuth"].bind(on);
    on["fetchCollectionWithAuth"] = (...args) => {
        readers.push(String(args[2]?.uid));
        return fetch(...args);
    };
}
/** Past the debounce, and the reads it starts. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 900));
const readersOn = (on: RealtimeService) => [...read.get(on) ?? []].sort();

beforeEach(async () => {
    read = new Map();
    s = await pgliteStand([plain, kept, binned], TABLES.map(table =>
        `INSERT INTO ${table} (id, owner_id, title) SELECT i, 'u' || (i % ${LISTS}), 't' FROM generate_series(1, 60) i;`).join("\n"), { policies: true });
}, 60_000);
afterEach(async () => {
    jest.restoreAllMocks();
    await s.close();
});

describe.each(TABLES)("one row of %s, with a list open for each of many owners", (table) => {
    beforeEach(() => openLists(s.realtime, table), 60_000);

    it("a PATCH reads the list the row is in, and no other", async () => {
        expect((await s.rest(u1, `${table}/1`, "PATCH", { title: "new" })).status).toBe(200);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);

    it("a PATCH that moves the row reads the list it left and the one it joined", async () => {
        expect((await s.rest(u1, `${table}/1`, "PATCH", { ownerId: "u7" })).status).toBe(200);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1", "u7"]);
    }, 60_000);

    it("a DELETE reads the list the row was in, and no other", async () => {
        expect((await s.rest(u1, `${table}/1`, "DELETE")).status).toBe(204);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);
});

describe("with change capture on", () => {
    it.each([["PATCH", "UPDATE"], ["DELETE", "DELETE"]] as const)("a %s and its echo from a capture trigger, which names the key alone, read one list", async (method, op) => {
        s.realtime["cdcActive"] = true;
        await openLists(s.realtime, "plain");
        await s.rest(u1, "plain/1", method, method === "PATCH" ? { title: "new" } : undefined);
        await s.realtime["handleCdcEvent"]({ schema: "public", table: "plain", op, row: { id: 1 } });
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);
});

describe("on two instances", () => {
    it.each(["PATCH", "DELETE"])("a %s reads one list where it was made; the other is told the row's address, and asks each of its lists", async (method) => {
        const other = new RealtimeService(s.realtime["db"], s.registry);
        other.setDataDriver(s.driver);
        await openLists(s.realtime, "plain");
        await openLists(other, "plain");
        s.realtime["broadcasting"] = true;
        await s.db.listen(PG_NOTIFY_CHANNEL, (payload) => { void other["handleCrossInstanceNotification"](payload); });
        try {
            await s.rest(u1, "plain/1", method, method === "PATCH" ? { title: "new" } : undefined);
            await settle();
            await settle();
            expect(readersOn(s.realtime)).toEqual(["u1"]);
            expect(new Set(readersOn(other)).size).toBe(LISTS);
        } finally {
            await other.destroy();
        }
    }, 60_000);
});
