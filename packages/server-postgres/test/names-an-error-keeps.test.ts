/**
 * What an error's text tells a caller who may not know: the tables there are,
 * and the private columns of the one they wrote to.
 *
 * A subscription to a table that does not exist, sent by anybody, was answered
 * with the slug of every table the server holds. An upsert named a `.private()`
 * unique column in the list of targets it offered, and took it as one.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";

const investigations: AnyTableDef = defineTable("fraud_investigations", {
    columns: { id: col.integer().primaryKey(), person_id: col.integer() },
    rls: "admin-only"
});
const people: AnyTableDef = defineTable("people", {
    columns: { id: col.integer().primaryKey(), email: col.text().unique(), name: col.text(), government_id: col.text().unique().private() },
    relations: { cases: rel.hasMany(() => investigations, { foreignKey: "person_id", private: true }) },
    rls: "admin-only"
});

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([investigations, people], "INSERT INTO people VALUES (1, 'a@x.io', 'a', 'X1')");
});
afterEach(() => s.close());

describe("the tables a server holds", () => {
    it.each(["subscribe_collection", "subscribe_one"])("are not in the answer to a %s of an unknown one", async type => {
        const socket = fakeRealtimeSocket();
        s.realtime.addClient("c1", socket);
        await s.realtime.handleClientMessage("c1", { type, payload: { path: "nope", id: 1, subscriptionId: "s1" } }, { uid: "anonymous", roles: ["anon"] });
        const [frame] = socket.send.mock.calls.map(([data]) => String(data));
        expect(frame).toContain("Table not found: 'nope'");
        expect(frame).not.toContain("people");
        expect(frame).not.toContain("fraud_investigations");
    });

    it("are not in the driver's error either, which the socket passes on outside production", async () => {
        const driver = await s.driver.withAuth(PLAIN);
        await expect(driver.fetchCollection({ path: "nope" })).rejects.toThrow(/^Table not found: nope\.$/);
    });
});

describe("a private column", () => {
    const upsert = (target: string, user = PLAIN) => s.rest(user, `people?onConflict=${target}`, "POST", { id: 2, name: "b" });

    it("is answered as no column when an upsert names it", async () => {
        for (const send of [
            upsert,
            (target: string) => s.rest(PLAIN, "people/bulk", "POST", { rows: [{ id: 2 }], upsert: true, onConflict: [target] }),
            (target: string) => s.rest(PLAIN, "_batch", "POST", { operations: [{ op: "upsert", table: "people", values: { id: 2 }, onConflict: [target] }] })
        ]) {
            const [hidden, unknown] = [await send("government_id"), await send("nope")];
            expect(hidden.status).toBe(400);
            expect(JSON.stringify(hidden).replaceAll("government_id", "nope")).toBe(JSON.stringify(unknown));
        }
        expect(await s.rows("SELECT id FROM people")).toEqual([{ id: 1 }]);
    });

    it("is not among the targets an upsert is offered", async () => {
        const { status, body } = await upsert("name");
        expect(status).toBe(400);
        expect(body.error).toMatchObject({ code: "INVALID_CONFLICT_TARGET", details: { available: [["id"], ["email"]] } });
        expect(JSON.stringify(body)).not.toContain("government_id");
    });

    it("stays a target for an admin", async () => {
        expect((await upsert("government_id", ADMIN)).status).toBe(201);
    });

    it("is not among the names a read is offered", async () => {
        for (const path of ["people?fields=nope", "people?fields=nope&include=*", "people/1?fields=nope&include=*", "people?include=nope", "people?orderBy=nope"]) {
            const { body } = await s.rest(PLAIN, path);
            expect(body.error).toBeDefined();
            expect(JSON.stringify(body)).not.toMatch(/government_id|cases/);
        }
    });
});
