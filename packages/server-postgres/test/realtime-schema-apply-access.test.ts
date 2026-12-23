/**
 * A live schema apply that makes a column private ends the subscriptions that
 * read it.
 *
 * `rls` and `access` are declarations, and a schema edit changes them while
 * sockets are open. A subscription filtered, sorted or counted on a column its
 * subscriber may no longer read was judged when it subscribed, and has to be
 * judged again.
 */
import { afterAll, beforeAll, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const staff = (secret: boolean) => defineTable("staff", {
    columns: {
        id: col.integer().primaryKey(),
        name: col.text(),
        salary: secret ? col.integer().access({ read: ["hr"] }) : col.integer()
    },
    rls: "admin-only"
});

let stand: PgliteStand;
beforeAll(async () => {
    stand = await pgliteStand([staff(false)], "INSERT INTO staff (id, name, salary) VALUES (1, 'Ada', 10), (2, 'Bob', 20);");
}, 300_000);
afterAll(async () => { await stand?.close(); });

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Serve `defs` from now on, as a live apply does. */
function apply(defs: Parameters<typeof compileSchema>[0]) {
    const next = new PostgresTableRegistry();
    next.registerTables(compileSchema(defs));
    const pgTable = stand.registry.getPgTable("staff");
    if (!pgTable) throw new Error("staff is not served");
    next.registerPgTable(pgTable, "staff");
    stand.registry.replaceWith(next);
    stand.realtime.refreshTableMaps();
}

describe("a column made private by a live schema apply", () => {
    it("ends the subscriptions that read it, at once, and keeps the others", async () => {
        const requests = {
            filtered: { filter: { salary: ["==", 30] } },
            sorted: { orderBy: [["salary", "desc"]] },
            counted: { filter: { salary: [">", 15] }, countOnly: true, limit: 1 },
            plain: {}
        };
        const open = async (role: string) => {
            const ws = fakeRealtimeSocket();
            stand.realtime.addClient(role, ws);
            for (const [subscriptionId, request] of Object.entries(requests)) {
                await stand.realtime.handleClientMessage(role, { type: "subscribe_collection", payload: { path: "staff", subscriptionId, ...request } }, { uid: role, roles: [role] });
            }
            return () => {
                const said = ws.send.mock.calls.map(([text]) => {
                    const frame = JSON.parse(text) as { type: string; subscriptionId: string; payload?: { error?: { code?: string } } };
                    return `${frame.subscriptionId} ${frame.payload?.error?.code ?? frame.type}`;
                }).sort();
                const text = ws.send.mock.calls.map(([frame]) => frame).join("\n");
                ws.send.mockClear();
                return { said, text };
            };
        };
        const user = await open("user");
        const hr = await open("hr");
        await pause(100);
        user();
        hr();

        apply([staff(true)]);
        await pause(50);
        // Told by the edit, not by the first row that matches.
        expect(user().said).toEqual(["counted FIELD_NOT_READABLE", "filtered FIELD_NOT_READABLE", "sorted FIELD_NOT_READABLE"]);
        expect(hr().said).toEqual([]);

        await stand.driver.save({ path: "staff", id: 1, values: { name: "Ada L.", salary: 30 }, status: "existing" });
        await pause(700);
        const after = user();
        expect(after.said).toEqual(["plain collection_update"]);
        expect(after.text).not.toContain("salary");
        expect(hr().said).toEqual(["counted collection_update", "filtered collection_update", "plain collection_update", "sorted collection_update"]);
    });
});
