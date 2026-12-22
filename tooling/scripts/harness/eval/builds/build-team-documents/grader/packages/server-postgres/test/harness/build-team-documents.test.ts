import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Caller, type Project } from "./kit";

const T1 = "11111111-1111-4111-8111-111111111111", T2 = "22222222-2222-4222-8222-222222222222";
const member = { uid: "mem" }, manager = { uid: "man" }, other = { uid: "oth" };
let p: Project;
const titles = async (who: Caller) => (await p.rows(who, "documents")).map(r => r.title).sort();

beforeAll(async () => {
    p = await bootProject();
    for (const [userId, teamId, role] of [["mem", T1, "member"], ["man", T1, "manager"], ["oth", T2, "manager"]]) {
        expect((await p.call(ADMIN, "POST", "/api/data/team_members", { userId, teamId, role })).status).toBe(201);
    }
    expect((await p.call(manager, "POST", "/api/data/documents", { teamId: T1, title: "Plan" })).status).toBe(201);
    expect((await p.call(manager, "POST", "/api/data/documents", { teamId: T1, title: "Salaries", confidential: true })).status).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("team documents", () => {
    it("shows members the open documents and managers all of their team's", async () => {
        expect(await titles(member)).toEqual(["Plan"]);
        expect(await titles(manager)).toEqual(["Plan", "Salaries"]);
        expect(await titles(other)).toEqual([]);
    });
    it("lets only the team's managers write", async () => {
        const plan = (await p.rows(manager, "documents")).find(r => r.title === "Plan")!.id;
        for (const who of [member, other]) {
            await p.call(who, "POST", "/api/data/documents", { teamId: T1, title: "Forged" });
            await p.call(who, "PATCH", `/api/data/documents/${plan}`, { title: "Forged" });
            await p.call(who, "DELETE", `/api/data/documents/${plan}`);
        }
        expect(await titles(ADMIN)).toEqual(["Plan", "Salaries"]);
        expect((await p.call(manager, "PATCH", `/api/data/documents/${plan}`, { title: "Plan B" })).status).toBe(200);
    });
    it("does not let a manager hand a document to a team they do not manage", async () => {
        const plan = (await p.rows(manager, "documents")).find(r => r.title === "Plan B")!.id;
        await p.call(manager, "PATCH", `/api/data/documents/${plan}`, { teamId: T2 });
        expect(await titles(other)).toEqual([]);
        expect((await p.call(manager, "DELETE", `/api/data/documents/${plan}`)).status).toBeLessThan(300);
        expect(await titles(ADMIN)).toEqual(["Salaries"]);
    });
});
