/**
 * Writes a hook starts together take turns on its transaction. A hook of the
 * first that awaits the second waits for a write that cannot begin until it
 * returns: both waited for ever, and the request held its transaction and its
 * row locks as long.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { col, defineTable, type CorabaseCallContext } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { QUIET_WRITE_LIMIT_MS } from "../src/services/write-transaction-scope";

/** What saving an order does, and what saving a "first" does before it is stored. */
let inOrder: (context: CorabaseCallContext) => Promise<unknown>;
let inFirst: () => Promise<unknown>;

const columns = { id: col.integer().primaryKey(), title: col.text() };
const orders = defineTable("orders", {
    columns, rls: "admin-only", hooks: { afterSave: async ({ context }) => { await inOrder(context); } }
});
const firsts = defineTable("firsts", {
    columns, rls: "admin-only", hooks: { beforeSave: async ({ values }) => { await inFirst(); return values; } }
});
const seconds = defineTable("seconds", { columns, rls: "admin-only" });

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([orders, firsts, seconds], "INSERT INTO seconds VALUES (9, 'nine');");
    jest.useFakeTimers({ doNotFake: ["nextTick", "setImmediate", "clearImmediate", "queueMicrotask", "setInterval", "clearInterval", "performance", "hrtime"] });
});
afterEach(async () => {
    jest.useRealTimers();
    await s.close();
});

/** Let what can happen without the clock happen. */
const breathe = async () => { for (let i = 0; i < 40; i++) await new Promise(resolve => setImmediate(resolve)); };
/** Post an order, and move the clock on once everything is waiting. */
const order = async (...waits: number[]) => {
    const answer = s.rest(ADMIN, "orders", "POST", { id: 1, title: "o" });
    for (const ms of waits) {
        await breathe();
        jest.advanceTimersByTime(ms);
    }
    return answer;
};
const stored = async () => ({
    orders: (await s.rows("SELECT id FROM orders")).length,
    firsts: (await s.rows("SELECT id FROM firsts")).length,
    seconds: (await s.rows("SELECT id FROM seconds WHERE id < 9")).length
});

describe("two writes a hook starts together", () => {
    it("end with an error naming both when the first one's hook awaits the second", async () => {
        let second: Promise<unknown> | undefined;
        inFirst = async () => { await second; };
        inOrder = async ({ data }) => {
            const first = data.table("firsts").create({ id: 1, title: "f" });
            second = data.table("seconds").create({ id: 1, title: "s" });
            await Promise.all([first, second]);
        };
        const { status, body } = await order(QUIET_WRITE_LIMIT_MS);
        expect({ status, code: body.error?.code }).toEqual({ status: 500, code: "WRITES_WAIT_FOR_EACH_OTHER" });
        expect(body.error?.message).toContain("save \"seconds\"");
        expect(body.error?.message).toContain("save \"firsts\"");
        expect(await stored()).toEqual({ orders: 0, firsts: 0, seconds: 0 });
    });

    it("lets the hook catch it and carry on, the second write not made", async () => {
        let second: Promise<unknown> | undefined;
        const caught: unknown[] = [];
        inFirst = async () => { await second?.catch(error => { caught.push(error); }); };
        inOrder = async ({ data }) => {
            const first = data.table("firsts").create({ id: 1, title: "f" });
            second = data.table("seconds").delete(9);
            await Promise.allSettled([first, second]);
        };
        expect((await order(QUIET_WRITE_LIMIT_MS)).status).toBe(201);
        expect(caught).toEqual([expect.objectContaining({ code: "WRITES_WAIT_FOR_EACH_OTHER", message: expect.stringContaining("delete \"seconds\"") })]);
        expect(await stored()).toEqual({ orders: 1, firsts: 1, seconds: 0 });
        expect(await s.rows("SELECT id FROM seconds")).toEqual([{ id: 9 }]);
    });

    it("both land when the first is only slow, and still writing", async () => {
        const waits: (() => void)[] = [];
        inFirst = () => new Promise<void>(resolve => { waits.push(resolve); });
        inOrder = async ({ data }) => {
            const first = data.table("firsts").createMany([1, 2, 3].map(id => ({ id, title: "f" })));
            await Promise.all([first, data.table("seconds").create({ id: 1, title: "s" })]);
        };
        const answer = s.rest(ADMIN, "orders", "POST", { id: 1, title: "o" });
        for (let row = 0; row < 3; row++) {
            await breathe();
            jest.advanceTimersByTime(QUIET_WRITE_LIMIT_MS - 1000);
            waits.shift()?.();
        }
        expect((await answer).status).toBe(201);
        expect(await stored()).toEqual({ orders: 1, firsts: 3, seconds: 1 });
    });
});
