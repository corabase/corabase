import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const reader = { uid: "r" };
let p: Project;
let teacher: number, ada: number, alan: number, course: number;
const make = async (table: string, values: Record<string, unknown>) => {
    const made = await p.call(ADMIN, "POST", `/api/data/${table}`, values);
    if (made.status !== 201) throw new Error(`${table}: ${made.status} ${made.text}`);
    return made.body.id;
};
const read = async () => (await p.call(reader, "GET", `/api/data/courses/${course}?include=teacher,students`)).body;

beforeAll(async () => {
    p = await bootProject();
    teacher = await make("authors", { name: "Grace", email: "g@example.com" });
    ada = await make("students", { name: "Ada" });
    alan = await make("students", { name: "Alan" });
    course = await make("courses", { title: "Compilers", teacher, students: [ada, alan] });
});
afterAll(async () => { await p?.close(); });

describe("course enrollment", () => {
    it("returns a course with its teacher and students", async () => {
        const body = await read();
        expect(body.teacherId).toBe(teacher);
        expect(body.teacher).toMatchObject({ name: "Grace" });
        expect(body.students.map((s: { name: string }) => s.name).sort()).toEqual(["Ada", "Alan"]);
    });
    it("keeps a grade on the enrollment, not on the student", async () => {
        const set = await p.call(ADMIN, "PATCH", `/api/data/courses/${course}`, { students: [{ id: ada, _pivot: { grade: 9 } }, { id: alan }] });
        expect(set.status).toBe(200);
        const graded = (await read()).students.find((s: { name: string }) => s.name === "Ada");
        expect(graded).not.toHaveProperty("grade");
        expect(graded._pivot).toMatchObject({ grade: 9 });
    });
    it("needs a teacher, and keeps one who still has a course", async () => {
        expect((await p.call(ADMIN, "POST", "/api/data/courses", { title: "Orphan" })).status).toBe(400);
        expect((await p.call(ADMIN, "DELETE", `/api/data/authors/${teacher}`)).status).toBeGreaterThanOrEqual(400);
        expect((await read()).teacher).toMatchObject({ name: "Grace" });
    });
    it("drops the enrollments of a deleted course and keeps the students", async () => {
        expect((await p.call(ADMIN, "DELETE", `/api/data/courses/${course}`)).status).toBe(204);
        expect(await p.rows(reader, "students")).toHaveLength(2);
    });
});
