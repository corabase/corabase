import { describe, expect, it } from "@jest/globals";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore, type PendingMutation } from "../src/offline-store";

/**
 * Answers to a queued write from something that is not the API: a hotel's
 * sign-in page, an `index.html` or a proxy's error page while a deploy is wrong.
 * None of them has read the write, so none of them refused it.
 */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const signInPage = () => new Response("<!doctype html><title>Welcome to the Grand Hotel</title>", { status: 200, headers: { "Content-Type": "text/html" } });
const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

type Answer = (request: { method: string; path: string }) => Response;

async function open(first: Answer) {
    let answer = first;
    const sent: string[] = [];
    const told: { error: Error; mutation: PendingMutation }[] = [];
    const client = createCorabaseClient({
        baseUrl: "http://api.test",
        anonymous: true,
        fetch: async (input, init) => {
            const method = init?.method ?? "GET";
            const path = new URL(String(input)).pathname;
            sent.push(`${method} ${path}`);
            return answer({ method, path });
        },
        auth: { persistSession: false },
        offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0, onSyncError: (refusal, mutation) => told.push({ error: refusal, mutation }) }
    });
    await client.auth.isInitialized();
    return { client, posts: client.data.table("posts"), sent, told, answers: (next: Answer) => { answer = next; } };
}
const down: Answer = () => { throw new TypeError("Failed to fetch"); };
const rows = [{ id: "p1", title: "one" }, { id: "p2", title: "two" }];
const list: Answer = () => json({ data: rows, meta: { total: 2, limit: 20, offset: 0, hasMore: false } });

describe("a queued write answered by something that is not the API", () => {
    it("is kept, however often, and sent once the API answers", async () => {
        const { client, posts, told, sent, answers } = await open(list);
        await posts.find();
        answers(down);
        await posts.create({ title: "typed on the train" });
        await posts.update("p1", { title: "edited" });
        await posts.delete("p2");

        answers(signInPage);
        for (let i = 0; i < 8; i++) await client.offline!.sync();
        expect(told).toEqual([]);
        expect(await client.offline!.pending()).toHaveLength(3);
        expect(client.offline!.status().lastError).toContain("not JSON");

        sent.length = 0;
        answers(({ method }) => method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "p1", title: "edited" }));
        expect(await client.offline!.sync()).toEqual({ flushed: 3, remaining: 0 });
        expect(sent.map((line) => line.split(" ")[0])).toEqual(["POST", "PATCH", "DELETE"]);
        await tick();
        client.close();
    });

    it.each([403, 404, 405, 429, 500, 502])("is kept through a proxy's %d, however often", async (status) => {
        const { client, posts, told, sent, answers } = await open(list);
        await posts.find();
        answers(down);
        await posts.update("p1", { title: "edited" });
        await posts.delete("p2");
        answers(() => new Response("<html><h1>nginx</h1></html>", { status, headers: { "Content-Type": "text/html" } }));
        for (let i = 0; i < 12; i++) await client.offline!.sync();
        expect(told).toEqual([]);
        expect(await client.offline!.pending()).toHaveLength(2);

        sent.length = 0;
        answers(({ method }) => method === "DELETE" ? new Response(null, { status: 204 }) : json({ id: "p1", title: "edited" }));
        expect(await client.offline!.sync()).toEqual({ flushed: 2, remaining: 0 });
        client.close();
    });

    it("is given up on when a proxy says each time that it is too large", async () => {
        const { client, posts, told, answers } = await open(list);
        await posts.find();
        answers(down);
        await posts.update("p1", { title: "very long" });
        answers((request) => request.method === "GET"
            ? list(request)
            : new Response("<html><h1>413</h1></html>", { status: 413, headers: { "Content-Type": "text/html" } }));
        for (let i = 0; i < 5; i++) await client.offline!.sync();
        expect(told).toHaveLength(1);
        client.close();
    });

    it("is refused at once when it is the API that refuses it", async () => {
        const { client, posts, told, answers } = await open(list);
        await posts.find();
        answers(down);
        await posts.update("p1", { title: "edited" });
        answers(() => json({ error: { message: "no", code: "FORBIDDEN" } }, 403));
        await client.offline!.sync();
        expect(told).toHaveLength(1);
        client.close();
    });
});
