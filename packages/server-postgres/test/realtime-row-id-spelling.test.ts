/**
 * A subscription to one row hears of it however the row's id is spelled.
 *
 * Postgres reads `AAAAAAAA-…` and `aaaaaaaa-…` as one uuid, so the first read
 * of a row subscribed to in upper case answered it. Its updates were matched
 * by the id's text, and a change carries the id as the database spells it: the
 * subscriber was shown the row and then nothing more, whatever happened to it.
 */
import http from "http";
import WebSocket from "ws";
import { col, defineTable } from "@corabase/types";

import { createPostgresWebSocket } from "../src/websocket";
import { fakeAuthAdapter } from "./helpers/spg-c-socket";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const notes = defineTable("notes", {
    columns: { id: col.uuid().primaryKey(), title: col.text() },
    rls: "admin-only"
});
const seats = defineTable("seats", {
    columns: { room: col.uuid().primaryKey(), seat: col.integer().primaryKey(), title: col.text() },
    rls: "admin-only"
});

interface Frame { type: string; requestId?: string; subscriptionId?: string; row?: { title?: string } | null }

const ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
let stand: PgliteStand;
let server: http.Server;
let ws: WebSocket;
const frames: Frame[] = [];
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** What subscription `id` was told of its row, once it has been told `count` things. */
async function told(id: string, count: number) {
    const mine = () => frames.filter(frame => frame.subscriptionId === id && frame.type === "single_update").map(frame => frame.row?.title ?? null);
    for (let i = 0; i < 200 && mine().length < count; i++) await pause(10);
    return mine();
}

beforeAll(async () => {
    stand = await pgliteStand([notes, seats], `
        INSERT INTO notes (id, title) VALUES ('${ID}', 'first');
        INSERT INTO seats (room, seat, title) VALUES ('${ID}', 7, 'first');
    `);
    server = http.createServer();
    createPostgresWebSocket({
        server,
        realtimeService: stand.realtime,
        driver: stand.driver,
        auth: { requireAuth: true },
        authAdapter: fakeAuthAdapter({ verifyToken: async () => ({ uid: "admin", email: "", roles: ["admin"], isAdmin: true }) })
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    ws = new WebSocket(`ws://127.0.0.1:${address.port}`);
    ws.on("message", data => frames.push(JSON.parse(data.toString()) as Frame));
    await new Promise<void>((resolve, reject) => { ws.once("open", () => resolve()); ws.once("error", reject); });
    ws.send(JSON.stringify({ type: "AUTHENTICATE", requestId: "auth", payload: { token: "t" } }));
    for (let i = 0; i < 200 && !frames.some(frame => frame.requestId === "auth"); i++) await pause(10);
}, 300_000);
afterAll(async () => {
    ws?.terminate();
    await new Promise(resolve => server.close(resolve));
    await pause(50);
    await stand?.close();
});

describe("a row subscribed to under another spelling of its id", () => {
    it.each([
        ["notes", "an upper-case uuid", ID.toUpperCase(), ID],
        ["notes", "a uuid with no hyphens", ID.replace(/-/g, ""), ID],
        ["seats", "an upper-case part of a composite key", `${ID.toUpperCase()}:::07`, `${ID}:::7`]
    ])("%s: hears an update, by %s", async (path, label, asked, stored) => {
        ws.send(JSON.stringify({ type: "subscribe_one", payload: { path, id: asked, subscriptionId: label } }));
        const [before] = await told(label, 1);
        const title = `${label} ${Date.now()}`;
        await stand.driver.save({ path, id: stored, values: { title }, status: "existing" });
        expect(await told(label, 2)).toEqual([before, title]);
    });

    it("hears a delete made under yet another spelling", async () => {
        const id = "bbbbbbbb-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
        await stand.db.exec(`INSERT INTO notes (id, title) VALUES ('${id}', 'doomed')`);
        ws.send(JSON.stringify({ type: "subscribe_one", payload: { path: "notes", id, subscriptionId: "deleted" } }));
        expect(await told("deleted", 1)).toEqual(["doomed"]);
        await stand.driver.delete({ row: { id: id.toUpperCase(), path: "notes" } });
        expect(await told("deleted", 2)).toEqual(["doomed", null]);
    });
});
