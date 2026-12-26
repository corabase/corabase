import { expect, it } from "@jest/globals";

import { createMemoryStorage } from "./auth";
import { createCorabaseClient } from "./index";
import type { CreateCorabaseClientOptions } from "./index";
import { MemoryOfflineStore } from "./offline-store";
import { restoreNavigator, setNavigatorOnLine } from "../test/support/offline-fake-server";

/**
 * What the queue does when an answer does not say whether a write happened, or
 * is about the token rather than the write.
 */

const json = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tick = (ms = 30): Promise<void> => new Promise(resolve => setTimeout(resolve, ms));

type Sent = { method: string; url: string; key: string | null; body: string };

function clientFor(respond: (request: Sent) => Response, options: Partial<CreateCorabaseClientOptions> = {}) {
    const fetch: typeof globalThis.fetch = async (input, init) => respond({
        method: init?.method ?? "GET",
        url: String(input),
        key: new Headers(init?.headers).get("Idempotency-Key"),
        body: String(init?.body ?? "")
    });
    const client = createCorabaseClient({
        baseUrl: "http://h", realtime: false, anonymous: true, fetch,
        auth: { storage: createMemoryStorage(), autoRefresh: false },
        offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0 },
        ...options
    });
    if (!client.offline) throw new Error("offline is on");
    return { client, offline: client.offline };
}

/** A server that runs every write it has no stored answer for, and loses the first answer. */
function losesFirstAnswer() {
    const writes: Sent[] = [];
    const answered = new Set<string>();
    let applied = 0;
    const respond = (request: Sent): Response => {
        if (request.method === "GET") return json({ data: [{ id: "p1", views: 1 }], meta: { total: 1, hasMore: false } });
        writes.push(request);
        if (!request.key || !answered.has(request.key)) applied++;
        if (request.key) answered.add(request.key);
        if (writes.length === 1) throw new TypeError("Failed to fetch");
        return json({ data: [{ id: "p1", views: 2 }] });
    };
    return { writes, respond, applied: () => applied };
}

it.each(["updateMany", "upsert", "deleteMany"] as const)("%s whose answer was lost replays under the key it was sent with", async method => {
    const server = losesFirstAnswer();
    const { client, offline } = clientFor(server.respond);
    const posts = client.table("posts");
    await posts.find();
    if (method === "updateMany") await posts.updateMany([{ id: "p1", data: { views: 2 } }]);
    else if (method === "upsert") await posts.upsert({ id: "p1", views: 2 });
    else await posts.deleteMany(["p1"]);
    await offline.sync();
    client.close();
    expect(server.writes).toHaveLength(2);
    expect(server.writes[0].key).not.toBeNull();
    expect(server.writes[1]).toEqual(server.writes[0]);
    expect(server.applied()).toBe(1);
});

it("updateMany with a field operation is not queued, and hands back the key when it may have run", async () => {
    const server = losesFirstAnswer();
    const { client, offline } = clientFor(server.respond);
    await client.table("posts").find();
    const batch = [{ id: "p1", data: { views: { $inc: 1 } } }];
    const error: unknown = await client.table("posts").updateMany(batch).catch((e: unknown) => e);
    expect(error).toMatchObject({ code: "NETWORK_ERROR", details: { idempotencyKey: server.writes[0].key } });
    expect(await offline.pending()).toEqual([]);
    client.close();
});

it("updateMany with a field operation behind a queued write is refused, and says it was not sent", async () => {
    const { client, offline } = clientFor(losesFirstAnswer().respond);
    await client.table("posts").update("p1", { title: "queued" });
    await expect(client.table("posts").updateMany([{ id: "p1", data: { views: { $inc: 1 } } }]))
        .rejects.toMatchObject({ code: "OFFLINE_FIELD_OP_UNSUPPORTED" });
    expect(await offline.pending()).toHaveLength(1);
    client.close();
});

// `UNAUTHORIZED` is what the data routes answer an expired token with.
it.each([
    ["UNAUTHORIZED", "only failed for now", 429, "a"],
    ["UNAUTHORIZED", "was refused for good", 401, undefined],
    ["SESSION_REVOKED", "was refused for good", 401, undefined],
    ["ACCOUNT_DISABLED", "was refused for good", 401, undefined]
])("a queued write survives a token refused as %s whose refresh %s", async (code, _name, refreshStatus, uid) => {
    let down = false;
    let fresh = false;
    let landed = 0;
    const errors: unknown[] = [];
    const { client, offline } = clientFor(({ url, method }) => {
        if (down) throw new TypeError("Failed to fetch");
        if (url.endsWith("/login")) {
            return json({ tokens: { accessToken: "t", refreshToken: "r", accessTokenExpiresAt: Date.now() + 60_000 }, user: { uid: "a" } });
        }
        if (url.endsWith("/refresh")) return json({ error: { message: "no", code: refreshStatus === 429 ? "RATE_LIMITED" : "INVALID_TOKEN" } }, refreshStatus);
        if (method === "POST" && url.includes("/data/")) {
            if (!fresh) return json({ error: { message: "expired", code } }, 401);
            landed++;
            return json({ data: { id: "1", title: "mine" } });
        }
        return json({ data: [], meta: { total: 0, hasMore: false } });
    }, { offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0, onSyncError: error => { errors.push(error); } } });
    await client.auth.signInWithEmail("a", "p");
    await tick();
    down = true;
    await client.table("posts").create({ title: "mine" });
    down = false;
    await offline.sync();
    expect(errors).toEqual([]);
    expect(client.auth.getSession()?.user.uid).toBe(uid);

    // Whoever made it signs in with a token the server takes: it lands.
    fresh = true;
    await client.auth.signInWithEmail("a", "p");
    await tick();
    await offline.sync();
    expect(landed).toBe(1);
    expect(await offline.pending()).toEqual([]);
    client.close();
});

it("keepLastUser: a rate-limited check of who is signed in is not a sign-out", async () => {
    const store = new MemoryOfflineStore();
    let mode: "ok" | "down" | "limited" = "ok";
    const respond = ({ url }: Sent): Response => {
        if (mode === "down") throw new TypeError("Failed to fetch");
        if (url.endsWith("/refresh")) {
            return mode === "limited"
                ? json({ error: { message: "slow", code: "RATE_LIMITED" } }, 429)
                : json({ tokens: { accessToken: "t", refreshToken: "", accessTokenExpiresAt: Date.now() + 3_600_000 }, user: { uid: "a" } });
        }
        return json({ data: [{ id: "1", t: "x" }], meta: { total: 1, hasMore: false } });
    };
    const options: Partial<CreateCorabaseClientOptions> = {
        auth: { authFlowMode: "cookie", autoRefresh: false }, offline: { store, syncIntervalMs: 0, keepLastUser: true }
    };
    const first = clientFor(respond, options);
    await first.client.auth.isInitialized();
    await first.client.table("posts").find();
    await tick();
    first.client.close();

    mode = "down";
    const { client, offline } = clientFor(respond, options);
    await client.auth.isInitialized();
    await tick();
    expect(offline.status().unverifiedUser).toBe(true);
    mode = "limited";
    await offline.sync();
    await client.table("posts").findById("1").catch(() => undefined);
    await tick(60);
    mode = "down";
    expect(offline.status().unverifiedUser).toBe(true);
    expect((await client.table("posts").find()).data).toHaveLength(1);
    client.close();
});

/** A device with no room left for the queue. */
class FullStore extends MemoryOfflineStore {
    override async enqueue(): Promise<void> { throw new DOMException("full", "QuotaExceededError"); }
}

it.each(["create", "createMany", "upsert", "update", "updateMany", "delete", "deleteMany"] as const)(
    "%s whose answer was lost, and that the device has no room to queue, is not said to have failed", async method => {
        const server = losesFirstAnswer();
        const { client } = clientFor(server.respond, { offline: { store: new FullStore(), syncIntervalMs: 0 } });
        const posts = client.table("posts");
        await posts.find();
        const write = (options?: { idempotencyKey: string }): Promise<unknown> => {
            switch (method) {
                case "create": return posts.create({ views: 2 }, undefined, options);
                case "createMany": return posts.createMany([{ views: 2 }], options);
                case "upsert": return posts.upsert({ id: "p1", views: 2 }, options);
                case "update": return posts.update("p1", { views: 2 }, options);
                case "updateMany": return posts.updateMany([{ id: "p1", data: { views: 2 } }], options);
                case "delete": return posts.delete("p1", options);
                case "deleteMany": return posts.deleteMany(["p1"], options);
            }
        };
        const error: unknown = await write().then(() => undefined, (reason: unknown) => reason);
        expect(error).toMatchObject({ code: "NETWORK_ERROR", details: { idempotencyKey: server.writes[0].key }, cause: { name: "QuotaExceededError" } });

        // As the message says: once more under that key, and it is there once.
        await tick(1_100);
        await write({ idempotencyKey: String(server.writes[0].key) });
        expect(server.writes.map(({ key }) => key)).toEqual([server.writes[0].key, server.writes[0].key]);
        expect(server.applied()).toBe(1);
    });

it("a write that was never sent, and that the device has no room to queue, says so", async () => {
    setNavigatorOnLine(false);
    try {
        const { client } = clientFor(() => json({}), { offline: { store: new FullStore(), syncIntervalMs: 0 } });
        await expect(client.table("posts").create({ views: 2 })).rejects.toMatchObject({ name: "QuotaExceededError" });
    } finally {
        restoreNavigator();
    }
});
