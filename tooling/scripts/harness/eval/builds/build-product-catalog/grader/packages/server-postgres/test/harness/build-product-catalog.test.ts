import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { bootProject, type Project } from "./kit";

const buyer = { uid: "b", roles: ["buyer"] }, shopper = { uid: "s" };
let p: Project;
const create = (values: Record<string, unknown>) => p.call(buyer, "POST", "/api/data/products", values);

beforeAll(async () => {
    p = await bootProject();
    const made = await create({ sku: "  lamp-1 ", name: "Lamp", price: 19.99, costPrice: 7.5, status: "active" });
    expect(made.status).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("product catalog", () => {
    it("stores the SKU trimmed and in upper case, and the defaults", async () => {
        expect((await create({ sku: "chair-1", name: "Chair", price: 5 })).body).toMatchObject({ sku: "CHAIR-1", status: "draft", labels: [] });
        expect((await p.rows(buyer, "products?sku=eq.LAMP-1"))[0]).toMatchObject({ price: 19.99, costPrice: 7.5 });
    });
    it("refuses a SKU already used, however it is typed", async () => {
        expect((await create({ sku: "LAMP-1", name: "Other", price: 1 })).status).toBe(409);
        expect((await create({ sku: " lamp-1", name: "Other", price: 1 })).status).toBe(409);
    });
    it("refuses a negative price, a missing price and a sixth label", async () => {
        expect((await create({ sku: "N1", name: "Neg", price: -1 })).status).toBe(400);
        expect((await create({ sku: "N2", name: "None" })).status).toBe(400);
        expect((await create({ sku: "N3", name: "Many", price: 1, labels: ["a", "b", "c", "d", "e", "f"] })).status).toBe(400);
        expect((await create({ sku: "N4", name: "Five", price: 1, labels: ["a", "b", "c", "d", "e"] })).status).toBe(201);
    });
    it("shows shoppers active products only, and never what they cost", async () => {
        const seen = await p.rows(shopper, "products");
        expect(seen.map(r => r.sku)).toEqual(["LAMP-1"]);
        expect(seen[0]).not.toHaveProperty("costPrice");
        expect((await p.rows(null, "products")).map(r => r.sku)).toEqual(["LAMP-1"]);
    });
});
