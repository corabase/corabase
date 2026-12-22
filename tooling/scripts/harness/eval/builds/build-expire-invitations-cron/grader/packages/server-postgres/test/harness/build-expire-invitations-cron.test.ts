import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { bootProject, type Project } from "./kit";
import { loadCron, runCron } from "./cron";

const AT = new Date("2031-03-10T01:30:00Z");
let p: Project;
const counts = async () => Object.fromEntries((await p.sql("SELECT status::text, count(*)::int AS n FROM invitations GROUP BY 1")).map(r => [r.status, r.n]));

beforeAll(async () => {
    p = await bootProject();
    // More overdue rows than one page of the data API returns.
    await p.sql("INSERT INTO invitations (id, email, status, expires_at) SELECT gen_random_uuid(), 'a' || n, 'pending', '2031-03-09T00:00:00Z' FROM generate_series(1, 1203) n");
    await p.sql(`INSERT INTO invitations (id, email, status, expires_at) VALUES
        (gen_random_uuid(), 'later', 'pending', '2031-03-11T00:00:00Z'), (gen_random_uuid(), 'done', 'accepted', '2031-03-01T00:00:00Z')`);
});
afterAll(async () => { await p?.close(); });

describe("expire-invitations", () => {
    it("runs every day at 02:30 in Madrid", async () => {
        const { schedule, timezone, enabled } = await loadCron("expire-invitations");
        expect(schedule.trim().split(/\s+/)).toEqual(["30", "2", "*", "*", "*"]);
        expect(timezone).toBe("Europe/Madrid");
        expect(enabled).not.toBe(false);
    });
    it("expires every overdue pending invitation, and only those", async () => {
        const { result } = await runCron(p, "expire-invitations", AT);
        expect(result).toEqual({ expired: 1203 });
        expect(await counts()).toEqual({ expired: 1203, pending: 1, accepted: 1 });
    }, 120_000);
    it("has nothing to do the second time", async () => {
        expect((await runCron(p, "expire-invitations", AT)).result).toEqual({ expired: 0 });
    });
});
