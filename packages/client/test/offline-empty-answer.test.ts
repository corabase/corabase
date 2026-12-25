import { describe, expect, it } from "@jest/globals";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore } from "../src/offline-store";

/**
 * A success with nothing in it: a proxy or a sign-in page that answers every
 * request with an empty 200 or a 204. The API answers a write that asked for
 * its rows with those rows, so this is not it, and nothing was saved.
 */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type Answer = (method: string, path: string) => Response;
const rows = [{ id: "p1", title: "one" }, { id: "p2", title: "two" }];
const list: Answer = () => json({ data: rows, meta: { total: 2, limit: 50, offset: 0, hasMore: false } });
const down: Answer = () => { throw new TypeError("Failed to fetch"); };
const nothing: [string, Answer][] = [
    ["an empty 200", () => new Response("", { status: 200 })],
    ["a 204", () => new Response(null, { status: 204 })],
    ["null", () => json(null)]
];

async function open(offline: boolean) {
    let answer = list;
    const told: string[] = [];
    const client = createCorabaseClient({
        baseUrl: "http://api.test",
        anonymous: true,
        fetch: async (input, init) => answer(init?.method ?? "GET", new URL(String(input)).pathname),
        auth: { persistSession: false },
        ...(offline ? { offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0, onSyncError: (error: Error) => told.push(error.message) } } : {})
    });
    await client.auth.isInitialized();
    return { client, posts: client.data.table("posts"), told, answers: (next: Answer) => { answer = next; } };
}

describe.each(nothing)("a write answered with %s", (_name, empty) => {
    it("stays queued, and is sent once the API answers", async () => {
        const { client, posts, told, answers } = await open(true);
        await posts.find();
        answers(down);
        await posts.create({ title: "typed on the train" });
        await posts.update("p1", { title: "edited" });
        await posts.createMany([{ title: "a" }, { title: "b" }]);
        await posts.updateMany([{ id: "p2", data: { title: "edited too" } }]);

        answers(empty);
        for (let i = 0; i < 6; i++) await client.offline!.sync();
        expect(told).toEqual([]);
        expect((await client.offline!.pending()).map((write) => write.type)).toEqual(["create", "update", "createMany", "updateMany"]);

        answers((method, path) => path.endsWith("/bulk")
            ? json({ data: method === "POST" ? [{ id: "a", title: "a" }, { id: "b", title: "b" }] : [{ id: "p2", title: "edited too" }], meta: { written: 1 } })
            : json({ id: method === "POST" ? "new" : "p1", title: "edited" }));
        expect(await client.offline!.sync()).toEqual({ flushed: 4, remaining: 0 });
        client.close();
    });

    it("is an error on a client without offline support, not a row with nothing in it", async () => {
        const { client, posts, answers } = await open(false);
        answers(empty);
        const unexpected = { code: "UNEXPECTED_RESPONSE" };
        await expect(posts.create({ title: "x" })).rejects.toMatchObject(unexpected);
        await expect(posts.update("p1", { title: "x" })).rejects.toMatchObject(unexpected);
        await expect(posts.upsert({ id: "p1", title: "x" })).rejects.toMatchObject(unexpected);
        await expect(posts.createMany([{ title: "x" }])).rejects.toMatchObject(unexpected);
        await expect(posts.updateMany([{ id: "p1", data: { title: "x" } }])).rejects.toMatchObject(unexpected);
        await expect(posts.updateWhere({ where: { title: ["==", "one"] } }, { title: "x" })).rejects.toMatchObject(unexpected);
        await expect(client.batch([{ op: "update", table: "posts", id: "p1", values: { title: "x" } }])).rejects.toMatchObject(unexpected);
        client.close();
    });

    it("is what a caller who asked for no rows gets", async () => {
        const { client, posts, answers } = await open(false);
        answers(empty);
        await posts.create({ title: "x" }, undefined, { returning: false });
        await posts.update("p1", { title: "x" }, { returning: false });
        await expect(posts.createMany([{ title: "x" }], { returning: false })).resolves.toEqual([]);
        client.close();
    });
});

// An empty 200 reads as `{}`, which both have always taken for none.
it.each(nothing.slice(1))("%s is not a count of none, nor totals of nothing", async (_name, empty) => {
    const { client, posts, answers } = await open(false);
    answers(empty);
    const unexpected = { code: "UNEXPECTED_RESPONSE" };
    await expect(posts.count()).rejects.toMatchObject(unexpected);
    await expect(posts.aggregate({ select: [{ fn: "count" }] })).rejects.toMatchObject(unexpected);
    client.close();
});
