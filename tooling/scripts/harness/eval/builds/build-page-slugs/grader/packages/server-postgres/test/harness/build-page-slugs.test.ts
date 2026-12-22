import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { bootProject, type Project } from "./kit";

const editor = { uid: "e", roles: ["editor"] }, reader = { uid: "r" };
let p: Project;
const create = (values: Record<string, unknown>) => p.call(editor, "POST", "/api/data/pages", values);

beforeAll(async () => { p = await bootProject(); });
afterAll(async () => { await p?.close(); });

describe("pages", () => {
    let id: string;
    it("derives the slug from the title, accents and punctuation removed", async () => {
        const made = await create({ title: "  Café & Crème: 2 ways!  " });
        expect(made.status).toBe(201);
        expect(made.body.slug).toBe("cafe-creme-2-ways");
        id = made.body.id;
    });
    it("numbers a second page of the same title", async () => {
        expect((await create({ title: "About us" })).body.slug).toBe("about-us");
        expect((await create({ title: "About us" })).body.slug).toBe("about-us-2");
        expect((await create({ title: "About us" })).body.slug).toBe("about-us-3");
    });
    it("keeps a slug that was given, and does not change one when the title does", async () => {
        expect((await create({ title: "Pricing", slug: "plans" })).body.slug).toBe("plans");
        const renamed = await p.call(editor, "PATCH", `/api/data/pages/${id}`, { title: "Something else" });
        expect(renamed.status).toBe(200);
        expect(renamed.body.slug).toBe("cafe-creme-2-ways");
    });
    it("is read by everyone and written by editors only", async () => {
        expect((await p.rows(reader, "pages")).map(r => r.id)).toContain(id);
        for (const who of [reader, null]) {
            expect((await p.call(who, "POST", "/api/data/pages", { title: "Graffiti" })).status).toBeGreaterThanOrEqual(400);
            await p.call(who, "PATCH", `/api/data/pages/${id}`, { title: "Graffiti" });
        }
        expect((await p.rows(editor, "pages")).map(r => r.title)).not.toContain("Graffiti");
    });
    it("hides a deleted page from readers and keeps its row in the database", async () => {
        expect((await p.call(editor, "DELETE", `/api/data/pages/${id}`)).status).toBeLessThan(300);
        expect((await p.rows(reader, "pages")).map(r => r.id)).not.toContain(id);
        expect(await p.sql("SELECT slug FROM pages WHERE id = $1", [id])).toHaveLength(1);
    });
});
