import { beforeEach, describe, expect, it } from "@jest/globals";
import type { SQLAdmin } from "@corabase/types";
import { createWebhooksStore, type WebhooksStore } from "../src/baas/webhooks-store";
import { WebhookDispatcher } from "../src/services/webhook-service";

/**
 * A webhook no request can be made for is refused when it is saved.
 *
 * It used to be stored, and every write then queued a delivery that failed and
 * was tried again for a day.
 */
let rows: Record<string, unknown>[];
let store: WebhooksStore;
const base = { name: "ci", table: "orders", events: ["*"], url: "https://hooks.example.test/x" };

beforeEach(() => {
    rows = [];
    const admin: SQLAdmin = {
        async executeSql(sql, options) {
            const p = options?.params ?? [];
            if (/^\s*(INSERT|UPDATE)/.test(sql)) {
                rows = [{ id: p[0], name: p[1], table_slug: p[2], events: p[3], url: p[4], secret: p[5], headers: JSON.parse(String(p[6])), enabled: p[7] }];
                return rows;
            }
            return /FROM "cora"\."webhooks"/.test(sql) ? rows : [];
        }
    };
    store = createWebhooksStore(admin, new WebhookDispatcher());
});

const undeliverable: [string, Partial<typeof base> & { headers?: Record<string, string> }, RegExp][] = [
    ["a user and password in the address", { url: "https://ci:hunter2@hooks.example.test/x" }, /Authorization/],
    ["a header name with a space", { headers: { "X Token": "hunter2" } }, /X Token/],
    ["a header value over two lines", { headers: { "X-Token": "hunter2\nX-Other: 1" } }, /X-Token/],
    ["a header value outside Latin-1", { headers: { "X-Token": "hunter2 😀" } }, /X-Token/]
];

describe("a webhook that can never be delivered", () => {
    it.each(undeliverable)("is refused on create and on update: %s", async (_name, part, message) => {
        const refusal = { statusCode: 400, code: "INVALID_INPUT", message: expect.stringMatching(message) };
        await expect(store.create({ ...base, ...part })).rejects.toMatchObject(refusal);
        // The refusal is shown and logged; what was typed may be a secret.
        await expect(store.create({ ...base, ...part })).rejects.not.toThrow(/hunter2/);
        const { id } = await store.create(base);
        await expect(store.update(id, part)).rejects.toMatchObject(refusal);
    });

    it("can still be switched off when it was stored before", async () => {
        const { id } = await store.create(base);
        Object.assign(rows[0], { url: "https://ci:hunter2@hooks.example.test/x", headers: { "X Token": "a" } });
        const [stored] = await store.list();
        expect((await store.update(id, { enabled: false })).enabled).toBe(false);
        // The panel sends the whole webhook back, not only what changed.
        expect((await store.update(id, { url: stored.url, headers: stored.headers, enabled: false })).enabled).toBe(false);
    });

    it("leaves what can be sent alone", async () => {
        const headers = { Authorization: "Basic Y2k6eA==", "X-Name": "José" };
        expect((await store.create({ ...base, url: "https://hooks.example.test/ñ?a=1@2", headers })).headers).toEqual(headers);
    });
});
