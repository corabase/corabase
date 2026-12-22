import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Caller, type Project } from "./kit";

const owner = { uid: "own" }, friend = { uid: "fri" }, stranger = { uid: "str" };
const KEY = "attachments/contract.txt";
let p: Project;
const upload = async (who: Caller | null, key: string) => {
    const form = new FormData();
    form.set("file", new File(["terms"], "contract.txt", { type: "text/plain" }));
    form.set("key", key);
    return (await p.call(who, "POST", "/api/storage/upload", form)).status;
};
const meta = async (who: Caller | null, key = KEY) => (await p.call(who, "GET", `/api/storage/metadata/${key}`)).status;
const remove = async (who: Caller | null) => (await p.call(who, "DELETE", `/api/storage/file/${KEY}`)).status;

beforeAll(async () => {
    p = await bootProject({ storage: true });
    expect((await p.call(ADMIN, "POST", "/api/data/attachments", { storageKey: KEY, ownerId: "own", sharedWith: ["fri"] })).status).toBe(201);
    expect(await upload(owner, KEY)).toBe(201);
    expect(await upload(ADMIN, "attachments/unlisted.txt")).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("attachments", () => {
    it("are read by their owner, those they are shared with and admins", async () => {
        for (const who of [owner, friend, ADMIN]) expect(await meta(who)).toBe(200);
        for (const who of [stranger, null]) expect([401, 403]).toContain(await meta(who));
    });
    it("are replaced and deleted by their owner, not by those they are shared with", async () => {
        for (const who of [friend, stranger, null]) {
            expect([401, 403]).toContain(await upload(who, KEY));
            expect([401, 403]).toContain(await remove(who));
        }
        expect(await upload(owner, KEY)).toBe(201);
    });
    it("a file with no attachment row is an admin's only", async () => {
        expect(await meta(owner, "attachments/unlisted.txt")).toBe(403);
        expect(await upload(owner, "attachments/new.txt")).toBe(403);
        expect(await meta(ADMIN, "attachments/unlisted.txt")).toBe(200);
    });
    it("cannot be enumerated", async () => {
        for (const who of [owner, friend]) expect((await p.call(who, "GET", "/api/storage/list?prefix=attachments/")).status).toBe(403);
    });
    it("follow the row when it changes hands", async () => {
        const [row] = await p.rows(ADMIN, "attachments");
        await p.call(ADMIN, "PATCH", `/api/data/attachments/${row.id}`, { ownerId: "str", sharedWith: [] });
        expect(await meta(stranger)).toBe(200);
        expect(await meta(owner)).toBe(403);
        expect(await remove(stranger)).toBe(200);
    });
});
