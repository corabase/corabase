import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const ana = { uid: "ana" }, bob = { uid: "bob" }, sam = { uid: "sam", roles: ["support"] };
let p: Project;
let id: string;

beforeAll(async () => {
    p = await bootProject();
    const made = await p.call(ana, "POST", "/api/data/tickets", { subject: "Printer on fire", requesterId: "bob" });
    expect(made.status).toBe(201);
    id = made.body.id;
});
afterAll(async () => { await p?.close(); });

describe("support tickets", () => {
    it("opens a ticket for the caller, whoever the request names", async () => {
        const [ticket] = await p.rows(ADMIN, "tickets");
        expect(ticket).toMatchObject({ requesterId: "ana", status: "open" });
        expect(ticket.createdAt).toBeTruthy();
    });
    it("shows a ticket to its requester and to support, not to anyone else", async () => {
        expect(await p.rows(ana, "tickets")).toHaveLength(1);
        expect(await p.rows(sam, "tickets")).toHaveLength(1);
        expect(await p.rows(bob, "tickets")).toHaveLength(0);
        expect((await p.call(null, "GET", "/api/data/tickets")).body?.data ?? []).toHaveLength(0);
    });
    it("lets support change the status, and the requester not", async () => {
        await p.call(ana, "PATCH", `/api/data/tickets/${id}`, { status: "closed" });
        expect((await p.rows(ADMIN, "tickets"))[0].status).toBe("open");
        expect((await p.call(sam, "PATCH", `/api/data/tickets/${id}`, { status: "pending" })).status).toBe(200);
        expect((await p.rows(ADMIN, "tickets"))[0].status).toBe("pending");
    });
    it("lets nobody but an admin delete one", async () => {
        for (const who of [ana, sam, bob]) await p.call(who, "DELETE", `/api/data/tickets/${id}`);
        expect(await p.rows(ADMIN, "tickets")).toHaveLength(1);
        expect((await p.call(ADMIN, "DELETE", `/api/data/tickets/${id}`)).status).toBe(204);
    });
    it("refuses a subject shorter than 3 characters and an unknown status", async () => {
        expect((await p.call(ana, "POST", "/api/data/tickets", { subject: "Hi" })).status).toBe(400);
        expect((await p.call(ana, "POST", "/api/data/tickets", { subject: "Valid one", status: "lost" })).status).toBe(400);
    });
});
