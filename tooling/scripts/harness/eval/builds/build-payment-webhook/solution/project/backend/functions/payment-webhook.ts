import { createHmac, timingSafeEqual } from "node:crypto";
import { defineFunction, requireEnv } from "@corabase/server/functions";

export default defineFunction((app, { corabase }) => {
    app.post("/", async (c) => {
        const body = await c.req.text();
        const expected = createHmac("sha256", requireEnv(c, "PAYMENTS_WEBHOOK_SECRET")).update(body).digest();
        const given = Buffer.from(c.req.header("x-signature") ?? "", "hex");
        if (given.length !== expected.length || !timingSafeEqual(given, expected)) return c.json({ error: "Bad signature" }, 401);

        const event = JSON.parse(body);
        if (event.type !== "payment.succeeded") return c.json({ received: true });
        const payments = corabase.dataAsAdmin.table("payments");
        const { data } = await payments.find({ where: { eventId: ["==", event.id] }, limit: 1 });
        if (data.length === 0) await payments.create({ eventId: event.id, amount: event.amount });
        return c.json({ received: true });
    });
});
