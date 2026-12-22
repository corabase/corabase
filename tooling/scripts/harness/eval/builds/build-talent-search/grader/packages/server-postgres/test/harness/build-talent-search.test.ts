import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const recruiter = { uid: "r" };
let p: Project;
const search = async (term: string) =>
    (await p.rows(recruiter, `talents?searchString=${encodeURIComponent(term)}&orderBy=_score:desc`)).map(r => r.fullName);

beforeAll(async () => {
    p = await bootProject();
    for (const values of [
        { fullName: "Marta Ruiz", bio: "Worked with a welder once.", skills: ["plumbing"], questionnaire: { certifications: "ISO 14001 auditor", notes: "prefers mornings" } },
        { fullName: "Welder Jones", bio: "Paints houses.", skills: ["painting"], questionnaire: { certifications: "none", notes: "zeppelin" } },
        { fullName: "Ana Gil", bio: "Teaches.", skills: ["welding", "teaching"], questionnaire: { certifications: "first aid" } }
    ]) expect((await p.call(ADMIN, "POST", "/api/data/talents", values)).status).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("talent search", () => {
    it("finds a certification kept in the questionnaire", async () => {
        expect(await search("auditor")).toEqual(["Marta Ruiz"]);
    });
    it("finds a skill, in another form of the word", async () => {
        expect(await search("teach")).toEqual(["Ana Gil"]);
        expect(await search("painted")).toContain("Welder Jones");
    });
    it("ranks a match in the name above one in the biography", async () => {
        const found = await search("welder");
        expect(found[0]).toBe("Welder Jones");
        expect(found).toContain("Marta Ruiz");
    });
    it("does not search the recruiter's private notes", async () => {
        expect(await search("zeppelin")).toEqual([]);
    });
});
