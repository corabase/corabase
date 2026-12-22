import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";
import { loadCron, runCron } from "./cron";

const AT = new Date("2031-03-10T07:00:00Z");
let p: Project;

beforeAll(async () => {
    p = await bootProject();
    for (const values of [
        { title: "Ship <b>it</b>", assigneeEmail: "ana@x.dev", dueDate: "2031-03-10" },
        { title: "Late", assigneeEmail: "ana@x.dev", dueDate: "2031-03-01" },
        { title: "Finished", assigneeEmail: "ana@x.dev", dueDate: "2031-03-01", done: true },
        { title: "Broken inbox", assigneeEmail: "bounce@x.dev", dueDate: "2031-03-09" },
        { title: "Call", assigneeEmail: "zoe@x.dev", dueDate: "2031-03-10" },
        { title: "Tomorrow", assigneeEmail: "tom@x.dev", dueDate: "2031-03-11" },
        { title: "Nobody's", dueDate: "2031-03-01" }
    ]) expect((await p.call(ADMIN, "POST", "/api/data/tasks", values)).status).toBe(201);
});
afterAll(async () => { await p?.close(); });

describe("task-digest", () => {
    it("runs on weekdays at 08:00 in Berlin", async () => {
        const { schedule, timezone } = await loadCron("task-digest");
        const [minute, hour, day, month, weekday] = schedule.trim().split(/\s+/);
        expect([minute, hour, day, month]).toEqual(["0", "8", "*", "*"]);
        expect(["1-5", "1,2,3,4,5", "MON-FRI", "mon-fri"]).toContain(weekday);
        expect(timezone).toBe("Europe/Berlin");
    });
    it("sends each person one mail with their open tasks due by then, and goes on after one fails", async () => {
        const mails: { to: string; html: string }[] = [];
        const { result, logs } = await runCron(p, "task-digest", AT, async mail => {
            if (String(mail.to) === "bounce@x.dev") throw new Error("mailbox full");
            mails.push(mail);
        });
        expect(mails.map(m => String(m.to)).sort()).toEqual(["ana@x.dev", "zoe@x.dev"]);
        const ana = mails.find(m => String(m.to) === "ana@x.dev")!.html;
        expect(ana).toContain("Late");
        expect(ana).not.toContain("Finished");
        expect(ana).not.toContain("<b>it</b>");
        expect(result).toEqual({ sent: 2, failed: 1 });
        expect(logs.join("\n")).toContain("bounce@x.dev");
    });
});
