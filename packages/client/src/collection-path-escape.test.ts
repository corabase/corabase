import { describe, expect, it } from "@jest/globals";
import { createTableClient } from "./table";
import { createTransport } from "./transport";

/**
 * A collection path and a row id stay under `/data/<path>`.
 *
 * The path was spliced into `/data/${slug}` as it came, and a row id was
 * encoded — which leaves `.` and `..` as they are. `fetch` resolves dot
 * segments before the request leaves, so a collection named
 * `../admin/users` (an agent tool takes the name as an argument) read the
 * admin route with this client's token, and an id of `..` deleted at the
 * collection's own address.
 */

function recordingTransport() {
    const resolved: string[] = [];
    const fetchFn: typeof fetch = async (input) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        resolved.push(new URL(url).pathname);
        return new Response(JSON.stringify({ data: [], meta: { total: 0, limit: 20, offset: 0, hasMore: false } }), {
            status: 200, headers: { "Content-Type": "application/json" }
        });
    };
    const transport = createTransport({ baseUrl: "http://api.test", fetch: fetchFn, anonymous: true });
    return { transport, resolved };
}

describe("a collection path that would leave /data", () => {
    it.each([
        ["../admin/users"],
        ["posts/../../admin"],
        ["%2e%2e/admin"],
        ["..\\admin"],
        [".\t./admin"]
    ])("is refused before any request (%j)", (slug) => {
        const { transport, resolved } = recordingTransport();
        expect(() => createTableClient(transport, slug)).toThrow(/would leave \/data/);
        expect(resolved).toHaveLength(0);
    });

    it("still reads a nested collection path", async () => {
        const { transport, resolved } = recordingTransport();
        await createTableClient(transport, "posts/1/comments").find();
        expect(resolved[0]).toBe("/api/data/posts/1/comments");
    });
});

describe("a row whose key is the name of a route", () => {
    it("is refused where the server would answer with that route", async () => {
        const { transport, resolved } = recordingTransport();
        const root = createTableClient(transport, "tags");
        const nested = createTableClient(transport, "posts/1/tags");
        await expect(root.findById("count")).rejects.toMatchObject({ code: "INVALID_ID" });
        await expect(root.findById("aggregate")).rejects.toMatchObject({ code: "INVALID_ID" });
        await expect(root.update("bulk", {})).rejects.toMatchObject({ code: "INVALID_ID" });
        await expect(nested.findById("count")).rejects.toMatchObject({ code: "INVALID_ID" });
        expect(resolved).toHaveLength(0);
    });

    it("is addressed where nothing else answers", async () => {
        const { transport, resolved } = recordingTransport();
        const root = createTableClient(transport, "tags");
        await root.update("count", {});
        await root.delete("count");
        await root.findById("bulk");
        await createTableClient(transport, "posts/1/tags").findById("aggregate");
        expect(resolved).toEqual(["/api/data/tags/count", "/api/data/tags/count", "/api/data/tags/bulk", "/api/data/posts/1/tags/aggregate"]);
    });
});

describe("a key in the path of a nested table", () => {
    it.each([
        ["posts/a?b/comments", "/api/data/posts/a%3Fb/comments"],
        ["posts/a#b/comments", "/api/data/posts/a%23b/comments"],
        ["posts/a\\b\nc/comments", "/api/data/posts/a%5Cb%0Ac/comments"],
        ["posts/50%/comments", "/api/data/posts/50%25/comments"],
        ["posts/a%2Fb/comments", "/api/data/posts/a%2Fb/comments"]
    ])("does not end the path early (%j)", async (slug, pathname) => {
        const { transport, resolved } = recordingTransport();
        await createTableClient(transport, slug).delete("7").catch(() => undefined);
        expect(resolved).toEqual([`${pathname}/7`]);
    });

    it("names the same row on the socket, which takes the path as text", () => {
        const { transport } = recordingTransport();
        const listened: string[] = [];
        const listen = (props: { path: string }) => { listened.push(props.path); return () => undefined; };
        for (const slug of ["posts/caf%C3%A9 50%25/comments", "posts/a%2Fb/comments", "posts/50%/comments", "posts"]) {
            const client = createTableClient(transport, slug, { listenCollection: listen, listenOne: listen });
            client.listen?.(undefined, () => undefined);
            client.listenById?.("1", () => undefined);
        }
        expect(listened.filter((_, i) => i % 2 === 0)).toEqual(["posts/café 50%/comments", "posts/a%2Fb/comments", "posts/50%/comments", "posts"]);
        expect(listened.filter((_, i) => i % 2 === 1)).toEqual(listened.filter((_, i) => i % 2 === 0));
    });
});

describe("a row id that would address the collection", () => {
    it.each([["."], [".."]])("is refused before any request (%j)", async (id) => {
        const { transport, resolved } = recordingTransport();
        await expect(createTableClient(transport, "posts").delete(id)).rejects.toThrow(/not a row/);
        expect(resolved).toHaveLength(0);
    });

    it("still encodes an ordinary id into one segment", async () => {
        const { transport, resolved } = recordingTransport();
        await createTableClient(transport, "posts").findById("a/b?c").catch(() => undefined);
        expect(resolved[0]).toBe("/api/data/posts/a%2Fb%3Fc");
    });
});
