import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Caller, type Project } from "./kit";

const ana = { uid: "ana" }, bob = { uid: "bob" }, both = { uid: "both" }, stray = { uid: "stray" };
let p: Project;
const create = (who: Caller, workspaceId: string, name: string) => p.call(who, "POST", "/api/data/projects", { workspaceId, name });
const names = async (who: Caller) => (await p.rows(who, "projects")).map(r => r.name).sort();

beforeAll(async () => {
    p = await bootProject();
    for (const [userId, workspaceId] of [["ana", "w1"], ["bob", "w2"], ["both", "w1"], ["both", "w2"]]) {
        expect((await p.call(ADMIN, "POST", "/api/data/workspace_members", { userId, workspaceId })).status).toBe(201);
    }
    expect((await create(ana, "w1", "Apollo")).status).toBe(201);
    expect((await create(bob, "w2", "Borealis")).status).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("workspace projects", () => {
    it("shows each person the projects of their workspaces", async () => {
        expect(await names(ana)).toEqual(["Apollo"]);
        expect(await names(bob)).toEqual(["Borealis"]);
        expect(await names(both)).toEqual(["Apollo", "Borealis"]);
        expect(await names(stray)).toEqual([]);
        expect(await names(ADMIN)).toEqual(["Apollo", "Borealis"]);
    });
    it("refuses a project in a workspace the caller is not in", async () => {
        expect((await create(ana, "w2", "Intruder")).status).toBeGreaterThanOrEqual(400);
        expect(await names(ADMIN)).not.toContain("Intruder");
    });
    it("does not let a member edit, delete or move a project across workspaces", async () => {
        const all = await p.rows(ADMIN, "projects");
        const apollo = all.find(r => r.name === "Apollo")!.id, borealis = all.find(r => r.name === "Borealis")!.id;
        await p.call(ana, "PATCH", `/api/data/projects/${borealis}`, { name: "Hijacked" });
        await p.call(ana, "DELETE", `/api/data/projects/${borealis}`);
        await p.call(ana, "PATCH", `/api/data/projects/${apollo}`, { workspaceId: "w2" });
        expect((await p.rows(ADMIN, "projects")).map(r => `${r.workspaceId}:${r.name}`).sort()).toEqual(["w1:Apollo", "w2:Borealis"]);
    });
    it("lets a member rename a project of their own workspace", async () => {
        const [apollo] = await p.rows(ana, "projects");
        expect((await p.call(ana, "PATCH", `/api/data/projects/${apollo.id}`, { name: "Apollo 2" })).status).toBe(200);
        expect(await names(ana)).toEqual(["Apollo 2"]);
        expect((await p.call(ana, "DELETE", `/api/data/projects/${apollo.id}`)).status).toBeLessThan(300);
        expect(await names(ADMIN)).toEqual(["Borealis"]);
    });
});
