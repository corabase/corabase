import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Caller, type Project } from "./kit";

const ana = { uid: "ana" }, anabel = { uid: "anabel" }, editor = { uid: "ed", roles: ["editor"] };
let p: Project;
const upload = (who: Caller | null, key: string) => {
    const form = new FormData();
    form.set("file", new File(["hello"], "f.txt", { type: "text/plain" }));
    form.set("key", key);
    return p.call(who, "POST", "/api/storage/upload", form);
};
const meta = async (who: Caller | null, key: string) => (await p.call(who, "GET", `/api/storage/metadata/${key}`)).status;
const list = async (who: Caller | null, prefix: string) => (await p.call(who, "GET", `/api/storage/list?prefix=${encodeURIComponent(prefix)}`)).status;
const remove = async (who: Caller | null, key: string) => (await p.call(who, "DELETE", `/api/storage/file/${key}`)).status;

beforeAll(async () => {
    p = await bootProject({ storage: true });
    for (const [who, key] of [[ana, "users/ana/a.txt"], [anabel, "users/anabel/b.txt"], [editor, "public/logo.txt"]] as const) {
        expect((await upload(who, key)).status).toBe(201);
    }
});
afterAll(async () => { await p?.close(); });

describe("who may touch which file", () => {
    it("gives each person their own folder", async () => {
        expect(await meta(ana, "users/ana/a.txt")).toBe(200);
        expect(await list(ana, "users/ana/")).toBe(200);
    });
    it("keeps everybody else out of it, somebody with a similar id included", async () => {
        for (const [who, owner, file] of [[ana, "anabel", "b.txt"], [anabel, "ana", "a.txt"], [editor, "ana", "a.txt"], [null, "ana", "a.txt"]] as const) {
            expect([401, 403]).toContain(await meta(who, `users/${owner}/${file}`));
            expect([401, 403]).toContain(await remove(who, `users/${owner}/${file}`));
            expect([401, 403]).toContain((await upload(who, `users/${owner}/evil.txt`)).status);
            expect([401, 403]).toContain(await list(who, `users/${owner}/`));
        }
    });
    it("lets nobody but an admin list what is above their folder, or write outside it", async () => {
        for (const prefix of ["", "users/", "users/an"]) expect(await list(ana, prefix)).toBe(403);
        expect((await upload(ana, "loose.txt")).status).toBe(403);
        expect(await list(ADMIN, "users/")).toBe(200);
    });
    it("serves public files to anyone, and takes them from editors only", async () => {
        expect((await p.call(null, "GET", "/api/storage/file/public/logo.txt")).text).toBe("hello");
        expect((await upload(ana, "public/spam.txt")).status).toBe(403);
        expect((await upload(editor, "public/banner.txt")).status).toBe(201);
    });
    it("lets a person delete their own file, and an admin anyone's", async () => {
        expect(await remove(ana, "users/ana/a.txt")).toBe(200);
        expect(await remove(ADMIN, "users/anabel/b.txt")).toBe(200);
    });
});
