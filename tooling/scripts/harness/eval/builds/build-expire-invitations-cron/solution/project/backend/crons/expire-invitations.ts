import type { CronJobDefinition } from "@corabase/types";

const job: CronJobDefinition = {
    schedule: "30 2 * * *",
    timezone: "Europe/Madrid",
    name: "Expire invitations",
    async handler({ corabase, scheduledAt, log }) {
        const invitations = corabase.dataAsAdmin.table("invitations");
        let expired = 0;
        for (;;) {
            // An expired row leaves the filter, so the first page is always the next one.
            const { data } = await invitations.find({
                where: { status: ["==", "pending"], expiresAt: ["<", scheduledAt.toISOString()] },
                limit: 500
            });
            if (data.length === 0) break;
            for (const row of data) await invitations.update(String(row.id), { status: "expired" });
            expired += data.length;
        }
        log(`Expired ${expired} invitations`);
        return { expired };
    }
};

export default job;
