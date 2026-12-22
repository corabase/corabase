import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Caller, type Project } from "./kit";

const editor = { uid: "e", roles: ["editor"] }, viewer = { uid: "v", roles: ["viewer"] };
let p: Project;
const ids: Record<string, number> = {};
const publish = (who: Caller | null, id: unknown) => p.call(who, "POST", `/api/functions/publish-post/${id}`);
const status = async (name: string) => (await p.call(ADMIN, "GET", `/api/data/posts/${ids[name]}`)).body.status;

beforeAll(async () => {
    p = await bootProject({ functions: ["publish-post"] });
    for (const [name, values] of Object.entries({
        ready: { status: "review", content: "Text" }, empty: { status: "review", content: "  " }, draft: { status: "draft", content: "Text" }
    })) {
        const made = await p.call(ADMIN, "POST", "/api/data/posts", { title: name, ...values });
        expect(made.status).toBe(201);
        ids[name] = made.body.id;
    }
});
afterAll(async () => { await p?.close(); });

describe("publish-post", () => {
    it("is for editors and admins", async () => {
        expect((await publish(null, ids.ready)).status).toBe(401);
        expect((await publish(viewer, ids.ready)).status).toBe(403);
        expect(await status("ready")).toBe("review");
    });
    it("publishes a post in review, once", async () => {
        const done = await publish(editor, ids.ready);
        expect(done.status).toBe(200);
        expect(done.body).toEqual({ id: ids.ready, status: "published" });
        expect(await status("ready")).toBe("published");
        expect((await publish(ADMIN, ids.ready)).status).toBe(409);
    });
    it("refuses a draft with 409, a post without content with 422 and an unknown post with 404", async () => {
        expect((await publish(editor, ids.draft)).status).toBe(409);
        expect((await publish(editor, ids.empty)).status).toBe(422);
        expect((await publish(editor, 987654)).status).toBe(404);
        expect([await status("draft"), await status("empty")]).toEqual(["draft", "review"]);
    });
});
