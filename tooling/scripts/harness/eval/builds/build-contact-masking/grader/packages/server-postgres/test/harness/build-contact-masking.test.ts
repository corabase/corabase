import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { ADMIN, bootProject, type Project } from "./kit";

const sales = { uid: "s", roles: ["sales"] }, finance = { uid: "f", roles: ["finance"] }, guest = { uid: "g", isAnonymous: true };
let p: Project;

beforeAll(async () => {
    p = await bootProject();
    const made = await p.call(finance, "POST", "/api/data/contacts", { name: "Ada", email: "ADA@Example.com", iban: "ES9121000418450200051332" });
    expect(made.status).toBe(201);
    await p.sql("UPDATE contacts SET risk_score = 7");
});
afterAll(async () => { await p?.close(); });

describe("contacts", () => {
    it("shows the IBAN whole to finance and admins, its last four to anyone else", async () => {
        expect((await p.rows(finance, "contacts"))[0].iban).toBe("ES9121000418450200051332");
        expect((await p.rows(ADMIN, "contacts"))[0].iban).toBe("ES9121000418450200051332");
        expect((await p.rows(sales, "contacts"))[0].iban).toBe("•••• 1332");
    });
    it("stores the IBAN whole", async () => {
        expect(await p.sql("SELECT iban FROM contacts")).toEqual([{ iban: "ES9121000418450200051332" }]);
    });
    it("never serves the risk score, to an admin either", async () => {
        for (const who of [sales, finance, ADMIN]) expect((await p.rows(who, "contacts"))[0]).not.toHaveProperty("riskScore");
        expect(await p.sql("SELECT risk_score FROM contacts")).toEqual([{ risk_score: 7 }]);
    });
    it("normalizes the address and refuses one that is not an address", async () => {
        expect((await p.rows(finance, "contacts"))[0].email).toBe("ada@example.com");
        expect((await p.call(finance, "POST", "/api/data/contacts", { name: "X", email: "nope" })).status).toBe(400);
    });
    it("is closed to guests", async () => {
        expect(await p.rows(guest, "contacts")).toHaveLength(0);
        expect((await p.call(guest, "POST", "/api/data/contacts", { name: "G", email: "g@example.com" })).status).toBeGreaterThanOrEqual(400);
    });
});
