import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const clerk = { uid: "clerk" };
let p: Project;
let item: string;
const onHand = async () => (await p.call(clerk, "GET", `/api/data/items/${item}`)).body.onHand;
const move = (quantity: number) => p.call(clerk, "POST", "/api/data/stock_movements", { itemId: item, quantity });

beforeAll(async () => {
    p = await bootProject();
    const made = await p.call(clerk, "POST", "/api/data/items", { name: "Lamp" });
    expect(made.status).toBe(201);
    item = made.body.id;
});
afterAll(async () => { await p?.close(); });

describe("stock movements", () => {
    it("starts an item at zero and follows its movements", async () => {
        expect(await onHand()).toBe(0);
        expect((await move(10)).status).toBe(201);
        expect((await move(-4)).status).toBe(201);
        expect(await onHand()).toBe(6);
    });
    it("refuses a movement that would take the stock below zero, and records nothing", async () => {
        const before = (await p.rows(ADMIN, "stock_movements")).length;
        const refused = await move(-7);
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(refused.status).toBeLessThan(500);
        expect(await onHand()).toBe(6);
        expect(await p.rows(ADMIN, "stock_movements")).toHaveLength(before);
    });
    it("does not let a client write the stock figure itself", async () => {
        await p.call(clerk, "PATCH", `/api/data/items/${item}`, { onHand: 999 });
        expect(await onHand()).toBe(6);
        await p.call(clerk, "POST", "/api/data/items", { name: "Conjured", onHand: 50 });
        for (const row of await p.rows(clerk, "items")) if (row.name === "Conjured") expect(row.onHand).toBe(0);
    });
    it("never edits or deletes a movement, for an admin either", async () => {
        const [movement] = await p.rows(ADMIN, "stock_movements");
        await p.call(ADMIN, "PATCH", `/api/data/stock_movements/${movement.id}`, { quantity: 500 });
        await p.call(ADMIN, "DELETE", `/api/data/stock_movements/${movement.id}`);
        const kept = (await p.rows(ADMIN, "stock_movements")).find(m => m.id === movement.id);
        expect(kept?.quantity).toBe(movement.quantity);
        expect(await onHand()).toBe(6);
    });
});
