import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const reader = { uid: "r" };
let p: Project;
const stats = async (caller: { uid: string; roles?: string[] }) =>
    Object.fromEntries((await p.rows(caller, "author_stats")).map(r => [r.name, r.posts]));

beforeAll(async () => {
    p = await bootProject();
    const id = async (table: string, values: Record<string, unknown>) => (await p.call(ADMIN, "POST", `/api/data/${table}`, values)).body.id;
    const grace = await id("authors", { name: "Grace", email: "g@example.com" });
    await id("authors", { name: "Idle", email: "i@example.com" });
    await id("posts", { title: "One", status: "published", authorId: grace });
    await id("posts", { title: "Two", status: "published", authorId: grace });
    await id("posts", { title: "Secret", status: "draft", authorId: grace });
});
afterAll(async () => { await p?.close(); });

describe("author stats", () => {
    it("counts every author's posts, zero included", async () => {
        expect(await stats(ADMIN)).toEqual({ Grace: 3, Idle: 0 });
    });
    it("counts for a reader only the posts that reader may read", async () => {
        expect(await stats(reader)).toEqual({ Grace: 2, Idle: 0 });
    });
    it("sorts and filters like a table, keyed by authorId", async () => {
        const [top] = await p.rows(ADMIN, "author_stats?posts=gt.0&orderBy=posts:desc");
        expect(top).toMatchObject({ name: "Grace" });
        expect((await p.call(ADMIN, "GET", `/api/data/author_stats/${top.authorId}`)).body).toMatchObject({ name: "Grace", posts: 3 });
    });
    it("cannot be written", async () => {
        const { status } = await p.call(ADMIN, "POST", "/api/data/author_stats", { authorId: 99, name: "X", posts: 1 });
        expect(status).toBeGreaterThanOrEqual(400);
        expect(status).toBeLessThan(500);
        expect(await stats(ADMIN)).toEqual({ Grace: 3, Idle: 0 });
    });
});
