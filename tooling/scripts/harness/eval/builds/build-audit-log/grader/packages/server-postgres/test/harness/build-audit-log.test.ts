import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const ana = { uid: "ana" }, bob = { uid: "bob" }, auditor = { uid: "aud", roles: ["auditor"] }, guest = { uid: "g", isAnonymous: true };
let p: Project;
const log = (who: Parameters<Project["call"]>[0], values: Record<string, unknown>) => p.call(who, "POST", "/api/data/audit_logs", values);

beforeAll(async () => { p = await bootProject(); });
afterAll(async () => { await p?.close(); });

describe("audit log", () => {
    it("records who and when from the server, not from the request", async () => {
        const res = await log(ana, { action: "export", actorId: "bob", createdAt: "2001-01-01T00:00:00.000Z" });
        expect(res.status).toBe(201);
        const [entry] = await p.rows(auditor, "audit_logs");
        expect(entry).toMatchObject({ action: "export", actorId: "ana" });
        expect(new Date(entry.createdAt).getFullYear()).toBeGreaterThan(2020);
    });
    it("takes no entry from a guest or from nobody", async () => {
        const before = (await p.rows(auditor, "audit_logs")).length;
        await log(guest, { action: "guest" });
        await log(null, { action: "nobody" });
        expect(await p.rows(auditor, "audit_logs")).toHaveLength(before);
    });
    it("is read by auditors, and by others only where it is about them", async () => {
        await log(bob, { action: "login" });
        expect((await p.rows(ana, "audit_logs")).map(r => r.action)).toEqual(["export"]);
        expect((await p.rows(bob, "audit_logs")).map(r => r.action)).toEqual(["login"]);
        expect((await p.rows(auditor, "audit_logs")).map(r => r.action).sort()).toEqual(["export", "login"]);
    });
    it("cannot be edited or deleted, even by an admin", async () => {
        const [entry] = await p.rows(ana, "audit_logs");
        for (const who of [ADMIN, auditor, ana]) {
            await p.call(who, "PATCH", `/api/data/audit_logs/${entry.id}`, { action: "tampered" });
            await p.call(who, "DELETE", `/api/data/audit_logs/${entry.id}`);
        }
        expect(await p.rows(auditor, `audit_logs?id=eq.${entry.id}`)).toMatchObject([{ action: "export" }]);
    });
});
