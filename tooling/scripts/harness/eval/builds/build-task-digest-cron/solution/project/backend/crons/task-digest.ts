import type { CronJobDefinition } from "@corabase/types";

const escapeHtml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const job: CronJobDefinition = {
    schedule: "0 8 * * 1-5",
    timezone: "Europe/Berlin",
    async handler({ corabase, scheduledAt, log }) {
        const today = scheduledAt.toISOString().slice(0, 10);
        const byPerson = new Map<string, string[]>();
        for (let offset = 0; ; offset += 500) {
            const { data } = await corabase.dataAsAdmin.table("tasks").find({
                where: { done: ["==", false], dueDate: ["<=", today] }, orderBy: ["id", "asc"], limit: 500, offset
            });
            for (const task of data) {
                if (!task.assigneeEmail) continue;
                const to = String(task.assigneeEmail);
                byPerson.set(to, [...(byPerson.get(to) ?? []), String(task.title)]);
            }
            if (data.length < 500) break;
        }
        let sent = 0, failed = 0;
        for (const [to, titles] of byPerson) {
            try {
                await corabase.email.send({
                    to, subject: `${titles.length} tasks due`, html: `<ul>${titles.map(t => `<li>${escapeHtml(t)}</li>`).join("")}</ul>`
                });
                sent++;
            } catch (error) {
                failed++;
                log(`Digest to ${to} failed: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
        return { sent, failed };
    }
};

export default job;
