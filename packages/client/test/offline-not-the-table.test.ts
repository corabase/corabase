import { describe, expect, it } from "@jest/globals";
import { createCorabaseClient } from "../src/index";
import { MemoryOfflineStore, type PendingMutation } from "../src/offline-store";

/**
 * A delete of a row that is gone is done. A table that is gone, or served under
 * another name since an update, answers every row's delete the same way.
 */
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const error = (status: number, message: string) => json({ error: { message, code: status === 404 ? "NOT_FOUND" : "ERROR" } }, status);

type Answer = (request: { method: string; path: string }) => Response;

async function open(first: Answer) {
    let answer = first;
    const told: { error: Error; mutation: PendingMutation }[] = [];
    const client = createCorabaseClient({
        baseUrl: "http://api.test",
        anonymous: true,
        fetch: async (input, init) => {
            const method = init?.method ?? "GET";
            const path = new URL(String(input)).pathname;
            return answer({ method, path });
        },
        auth: { persistSession: false },
        offline: { store: new MemoryOfflineStore(), syncIntervalMs: 0, onSyncError: (refusal, mutation) => told.push({ error: refusal, mutation }) }
    });
    await client.auth.isInitialized();
    return { client, posts: client.data.table("posts"), told, answers: (next: Answer) => { answer = next; } };
}
const down: Answer = () => { throw new TypeError("Failed to fetch"); };
const rows = [{ id: "p1", title: "one" }, { id: "p2", title: "two" }];
const list: Answer = () => json({ data: rows, meta: { total: 2, limit: 20, offset: 0, hasMore: false } });

describe("a queued delete answered 404", () => {
    const DELETES = [
        ["delete", (posts: Awaited<ReturnType<typeof open>>["posts"]) => posts.delete("p1")],
        ["deleteMany", (posts: Awaited<ReturnType<typeof open>>["posts"]) => posts.deleteMany(["p1", "p2"])]
    ] as const;

    it.each(DELETES)("%s: is refused, and said so, when it is the table that is not there", async (_name, remove) => {
        const { client, posts, told, answers } = await open(list);
        await posts.find();
        answers(down);
        await remove(posts);
        answers(() => error(404, "Unknown table 'posts'. It is not defined in this backend, or its route is not exposed."));
        await client.offline!.sync();

        expect(told.map((one) => one.error.message)).toEqual([expect.stringContaining("Unknown table")]);
        answers(down);
        expect((await posts.find()).data).toHaveLength(2);
        client.close();
    });

    it.each(DELETES)("%s: has done what it was for when it is the row that is gone", async (_name, remove) => {
        const { client, posts, told, answers } = await open(list);
        await posts.find();
        answers(down);
        await remove(posts);
        answers(({ method }) => method === "DELETE" || method === "POST"
            ? error(404, "No row with id 'p1' in 'posts'.")
            : json({ data: [], meta: { total: 0, limit: 1, offset: 0, hasMore: false } }));
        expect(await client.offline!.sync()).toEqual({ flushed: 1, remaining: 0 });
        expect(told).toEqual([]);
        client.close();
    });
});
