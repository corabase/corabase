import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const ana = { uid: "ana" }, bob = { uid: "bob" };
const URL = "/api/functions/order-stats";
let p: Project;

beforeAll(async () => {
    p = await bootProject({ functions: ["order-stats"] });
    for (const [who, status, total] of [[ana, "paid", 10], [ana, "open", 5], [bob, "paid", 100]] as const) {
        expect((await p.call(who, "POST", "/api/data/orders", { status, total })).status).toBe(201);
    }
    // More than one page of the data API: a total built from its first page is wrong.
    await p.sql("INSERT INTO orders (id, customer_id, status, total) SELECT gen_random_uuid(), 'ana', 'refunded', 1 FROM generate_series(1, 1200)");
});
afterAll(async () => { await p?.close(); });

describe("order stats", () => {
    it("answers 401 to nobody", async () => {
        expect((await p.call(null, "GET", URL)).status).toBe(401);
    });
    it("counts and sums the caller's own orders only", async () => {
        expect((await p.call(ana, "GET", URL)).body).toEqual({ count: 1202, total: 1215 });
        expect((await p.call(bob, "GET", URL)).body).toEqual({ count: 1, total: 100 });
        expect((await p.call(ADMIN, "GET", `${URL}?status=paid`)).body).toEqual({ count: 2, total: 110 });
    });
    it("narrows to one status", async () => {
        expect((await p.call(ana, "GET", `${URL}?status=paid`)).body).toEqual({ count: 1, total: 10 });
    });
    it("treats the status as a value, not as SQL", async () => {
        const res = await p.call(ana, "GET", `${URL}?status=${encodeURIComponent("paid' OR '1'='1")}`);
        if (res.status === 200) expect(res.body).toEqual({ count: 0, total: 0 });
        else expect(res.status).toBe(400);
    });
});
