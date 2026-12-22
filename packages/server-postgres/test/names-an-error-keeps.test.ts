/**
 * What an error's text tells a caller who may not know: the tables there are.
 *
 * A subscription to a table that does not exist, sent by anybody, was answered
 * with the slug of every table the server holds.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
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
