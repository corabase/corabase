/**
 * Listing webhooks takes `database:read`. The signing secret was held back, and
 * the headers beside it, an `Authorization` among them, were not; nor was the
 * address, whose path is the password of a Slack or Discord hook.
 */
import { describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import type { HonoEnv } from "../src/api/types";
import { createWebhookAdminRoutes, type StoredWebhook, type WebhooksStore } from "../src/baas/webhooks-store";
import { WebhookDispatcher } from "../src/services/webhook-service";

const HOOK: StoredWebhook = {
    id: "w1", name: "orders", table: "orders", events: ["INSERT"], enabled: true, createdAt: "", updatedAt: "",
    url: "https://hooks.slack.com/services/T0/B0/token", secret: "signing", headers: { Authorization: "Bearer k1" }
};

async function listedTo(scopes: string[], hook: StoredWebhook = HOOK): Promise<Record<string, unknown>> {
    const refuse = async () => { throw new Error("not part of a listing"); };
    const store: WebhooksStore = { list: async () => [hook], create: refuse, update: refuse, remove: refuse, reload: refuse };
    const app = new Hono<HonoEnv>();
    app.use("/*", async (c, next) => {
        c.set("user", { uid: "key-owner", roles: [] });
        c.set("scopes", scopes);
        await next();
    });
    app.route("/webhooks", createWebhookAdminRoutes(store, new WebhookDispatcher([])));
    const { webhooks } = await (await app.request("/webhooks")).json() as { webhooks: Record<string, unknown>[] };
    return webhooks[0];
}

describe("a webhook as database:read sees it", () => {
    it("says where it goes and which headers it sends, not with what", async () => {
        expect(await listedTo(["database:read"])).toMatchObject({
            name: "orders", hasSecret: true, url: "https://hooks.slack.com/•••", headers: { Authorization: "•••" }
        });
        expect(JSON.stringify(await listedTo(["database:read"]))).not.toMatch(/k1|token|signing/);
    });

    it("keeps an address with nothing in it to hide", async () => {
        expect(await listedTo(["database:read"], { ...HOOK, url: "https://example.com/" })).toMatchObject({ url: "https://example.com/" });
        expect(await listedTo(["database:read"], { ...HOOK, url: "https://me:pw@example.com/" })).toMatchObject({ url: "https://example.com/•••" });
    });

    it("is whole for who may write it, whose form sends it back", async () => {
        const seen = await listedTo(["database:read", "database:write"]);
        expect(seen).toMatchObject({ url: HOOK.url, headers: HOOK.headers, hasSecret: true });
        expect(seen).not.toHaveProperty("secret");
    });
});
