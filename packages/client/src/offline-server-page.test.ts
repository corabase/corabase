import { describe, expect, it } from "@jest/globals";

import { createMemoryStorage } from "./auth";
import { createCorabaseClient } from "./index";
import { MemoryOfflineStore } from "./offline-store";

/**
 * With `offline` on, a page the server just answered is that page: the local
 * database adds what was written here and changes nothing else about it.
 */

type Json = Record<string, unknown>;
const json = (body: unknown): Response =>
    new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
const page = (data: Json[], meta: Json = {}): Response =>
    json({ data, meta: { total: data.length, limit: 50, offset: 0, hasMore: false, ...meta } });

function clientFor(respond: (url: string) => Response) {
    let down = false;
    const fetch: typeof globalThis.fetch = async input => {
        if (down) throw new TypeError("Failed to fetch");
        return respond(String(input));
    };
    const client = createCorabaseClient({
        baseUrl: "http://h", realtime: false, anonymous: true, fetch,
        auth: { storage: createMemoryStorage(), autoRefresh: false },
        offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0 }
    });
    return { client, goOffline: () => { down = true; } };
}
const idsOf = (result: { data: Json[] }): unknown[] => result.data.map(row => row.id);

describe("a table whose key is not `id`", () => {
    const rows = [{ sku: "a", n: 1 }, { sku: "b", n: 2 }];

    it("lists, walks and reads its rows, and lists them again offline", async () => {
        const { client, goOffline } = clientFor(url => /products\/a/.test(url) ? json(rows[0]) : page(rows));
        const products = client.table("products");
        expect((await products.find()).data).toEqual(rows);
        expect(await products.findAll()).toEqual(rows);
        expect(await products.findById("a")).toEqual(rows[0]);
        goOffline();
        expect((await products.find()).data).toEqual(rows);
        client.close();
    });

    it("observes one of them", async () => {
        const { client } = clientFor(() => json(rows[0]));
        const seen = await new Promise(resolve => {
            client.table("products").observeById?.("a", row => resolve(row), undefined, { realtime: false });
        });
        expect(seen).toEqual(rows[0]);
        client.close();
    });
});

describe("the page's meta", () => {
    it("keeps the cursor that continues it", async () => {
        const { client } = clientFor(() => page([{ id: "1" }], { nextCursor: "C", hasMore: true }));
        expect((await client.table("t").find({ limit: 1 })).meta.nextCursor).toBe("C");
        client.close();
    });

    it("claims no total the server did not count", async () => {
        const { client } = clientFor(() => json({ data: [{ id: "1" }, { id: "2" }], meta: { limit: 2, offset: 0, hasMore: true } }));
        const { meta } = await client.table("t").find({ limit: 2, count: "none" });
        expect(meta).toEqual({ limit: 2, offset: 0, hasMore: true });
        client.close();
    });
});

describe("the page's order", () => {
    it("honours where the query puts nulls, with a local row placed among them", async () => {
        const { client, goOffline } = clientFor(() => page([{ id: 1, rank: 9 }, { id: 2, rank: 3 }, { id: 3, rank: null }]));
        const t = client.table("t");
        const query = { orderBy: [["rank", "desc", "last"]] } satisfies Parameters<typeof t.find>[0];
        expect(idsOf(await t.find(query))).toEqual([1, 2, 3]);
        goOffline();
        const made = await t.create({ rank: 5 });
        expect(idsOf(await t.find(query))).toEqual([1, made.id, 2, 3]);
        client.close();
    });

    it("leaves ties where the server's collation put them", async () => {
        const { client } = clientFor(() => page([{ id: "a", n: 1 }, { id: "B", n: 1 }]));
        expect(idsOf(await client.table("t").find({ orderBy: ["n", "asc"] }))).toEqual(["a", "B"]);
        client.close();
    });
});

describe("a page read from a cursor", () => {
    const server = (url: string): Response => url.includes("after=")
        ? page([{ id: "3", s: "x" }, { id: "4", s: "x" }], { total: 4 })
        : page([{ id: "1", s: "x" }, { id: "2", s: "x" }], { total: 4, hasMore: true, nextCursor: "C" });

    it("does not repeat a row created here, which is on the first page", async () => {
        const { client, goOffline } = clientFor(server);
        const t = client.table("t");
        const query = { where: { s: ["==", "x"] }, limit: 4 } satisfies Parameters<typeof t.find>[0];
        await t.find(query);
        await t.find({ ...query, after: "C" });
        goOffline();
        const made = await t.create({ s: "x" });
        expect(idsOf(await t.find(query))).toContain(made.id);
        expect(idsOf(await t.find({ ...query, after: "C" }))).toEqual(["3", "4"]);
        client.close();
    });

    it("is refused offline when the server never answered it, not answered with the first page", async () => {
        const { client, goOffline } = clientFor(server);
        await client.table("t").find({ limit: 2 });
        goOffline();
        await expect(client.table("t").find({ limit: 2, after: "C" })).rejects.toMatchObject({ code: "OFFLINE" });
        client.close();
    });
});

it("a filter on a timestamp matches a row holding the same instant spelled another way", async () => {
    const { client, goOffline } = clientFor(() => page([]));
    const t = client.table("t");
    goOffline();
    const made = await t.create({ at: "2024-01-01T00:00:00.000Z", day: "2024-01-01" });
    expect(idsOf(await t.find({ where: { at: ["==", "2024-01-01T01:00:00+01:00"] } }))).toEqual([made.id]);
    expect(idsOf(await t.find({ where: { day: ["==", "2024-01-01T00:00:00Z"] } }))).toEqual([]);
    client.close();
});
