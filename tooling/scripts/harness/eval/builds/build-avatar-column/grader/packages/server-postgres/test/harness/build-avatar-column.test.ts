import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const ana = { uid: "ana" };
let p: Project;
const upload = async (property: string, type: string, bytes: number) => {
    const form = new FormData();
    form.set("file", new File([new Uint8Array(bytes)], "f", { type }));
    form.set("key", `${property === "avatar" ? "avatars" : "gallery"}/${bytes}`);
    form.set("collection", "profiles");
    form.set("property", property);
    return (await p.call(ADMIN, "POST", "/api/storage/upload", form)).status;
};

beforeAll(async () => { p = await bootProject({ storage: true }); });
afterAll(async () => { await p?.close(); });

describe("profile pictures", () => {
    it("takes a small PNG or JPEG as the avatar and refuses other files", async () => {
        expect(await upload("avatar", "image/png", 500)).toBe(201);
        expect(await upload("avatar", "image/jpeg", 501)).toBe(201);
        expect(await upload("avatar", "image/gif", 502)).toBeGreaterThanOrEqual(400);
        expect(await upload("avatar", "text/plain", 503)).toBeGreaterThanOrEqual(400);
    });
    it("limits the avatar to 1 KB and a gallery picture to 2 KB", async () => {
        expect(await upload("avatar", "image/png", 1500)).toBeGreaterThanOrEqual(400);
        expect(await upload("gallery", "image/gif", 1500)).toBe(201);
        expect(await upload("gallery", "image/gif", 2500)).toBeGreaterThanOrEqual(400);
    });
    it("keeps one avatar path and several gallery paths on the caller's own profile", async () => {
        const values = { id: "ana", displayName: "Ana", avatar: "avatars/a.png", gallery: ["gallery/1.png", "gallery/2.png"] };
        expect((await p.call(ana, "POST", "/api/data/profiles", values)).status).toBe(201);
        expect((await p.rows(ana, "profiles"))[0]).toMatchObject(values);
        expect(await p.rows({ uid: "bob" }, "profiles")).toHaveLength(0);
    });
});
