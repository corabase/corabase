import { createHmac } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const SECRET = "whsec_harness";
let p: Project;
const sign = (body: string, secret = SECRET) => createHmac("sha256", secret).update(body).digest("hex");
const send = (event: unknown, signature?: string) => {
    // Spaced on purpose: a signature checked over re-serialized JSON does not match.
    const body = JSON.stringify(event, null, 2);
    return p.call(null, "POST", "/api/functions/payment-webhook", body, { "content-type": "application/json", "x-signature": signature ?? sign(body) });
};
const stored = async () => (await p.rows(ADMIN, "payments")).map(r => `${r.eventId}:${r.amount}`).sort();

beforeAll(async () => {
    // Set only after the file has been imported: configuration read at module scope misses it.
    delete process.env.PAYMENTS_WEBHOOK_SECRET;
    p = await bootProject({ functions: ["payment-webhook"] });
    process.env.PAYMENTS_WEBHOOK_SECRET = SECRET;
});
afterAll(async () => { delete process.env.PAYMENTS_WEBHOOK_SECRET; await p?.close(); });

describe("payment webhook", () => {
    it("records a signed payment, sent with no session", async () => {
        expect((await send({ id: "evt_1", type: "payment.succeeded", amount: 1200 })).status).toBe(200);
        expect(await stored()).toEqual(["evt_1:1200"]);
    });
    it("records an event delivered twice once, and answers 200 both times", async () => {
        expect((await send({ id: "evt_1", type: "payment.succeeded", amount: 1200 })).status).toBe(200);
        expect(await stored()).toEqual(["evt_1:1200"]);
    });
    it("answers 401 to a wrong, malformed or missing signature and records nothing", async () => {
        const event = { id: "evt_2", type: "payment.succeeded", amount: 1 };
        for (const bad of [sign(JSON.stringify(event, null, 2), "other"), "zz", ""]) expect((await send(event, bad)).status).toBe(401);
        expect(await stored()).toEqual(["evt_1:1200"]);
    });
    it("acknowledges another kind of event without recording it", async () => {
        expect((await send({ id: "evt_3", type: "payment.failed", amount: 5 })).status).toBe(200);
        expect(await stored()).toEqual(["evt_1:1200"]);
    });
});
