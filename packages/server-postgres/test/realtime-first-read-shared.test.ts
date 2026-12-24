/**
 * Sockets that open the same list at the same moment share its first read.
 *
 * After a deploy every page subscribes again at once: 500 people on one public
 * list were 500 identical reads, though every write after that costs the group
 * one. A read is shared only while it waits to begin. One already under way
 * may not see what a later subscriber has just written.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";

const posts = defineTable("posts", { columns: { id: col.integer().primaryKey(), title: col.text() }, rls: "admin-only" });
const AUTH = { uid: ADMIN.uid, roles: ["admin"] };

describe("the first read of sockets that ask the same thing", () => {
    let s: PgliteStand;
    /** The page and row reads that reached the database. */
    let reads: number;
    /** Resolves the connection every transaction waits for. */
    let connect: () => void;

    const open = (name: string) => {
        const ws = fakeRealtimeSocket();
        s.realtime.addClient(name, ws);
        return ws;
    };
    const list = (client: string, uid = AUTH.uid) => s.realtime.handleClientMessage(client,
        { type: "subscribe_collection", payload: { path: "posts", subscriptionId: `of-${client}`, orderBy: [["id", "asc"]] } }, { ...AUTH, uid });
    const row = (client: string) => s.realtime.handleClientMessage(client,
        { type: "subscribe_one", payload: { path: "posts", id: "1", subscriptionId: `of-${client}` } }, AUTH);
    const frames = (ws: FakeRealtimeSocket) => ws.send.mock.calls.map(([text]) =>
        JSON.parse(text) as { subscriptionId: string; rows?: { id: number }[]; row?: { id: number }; payload?: unknown });

    beforeEach(async () => {
        s = await pgliteStand([posts], "INSERT INTO posts VALUES (1, 'a'), (2, 'b')");
        reads = 0;
        const connected = new Promise<void>((resolve) => { connect = resolve; });
        const begin = s.realtime["readTransaction"].bind(s.realtime);
        s.realtime["readTransaction"] = async (auth, work, begun) => {
            await connected;
            reads++;
            return begin(auth, work, begun);
        };
    });
    afterEach(() => s.close());

    it("is one read, and each is sent the frame under its own id", async () => {
        const sockets = Array.from({ length: 50 }, (_, i) => open(`c${i}`));
        const asked = sockets.map((_, i) => list(`c${i}`));
        connect();
        await Promise.all(asked);

        expect(reads).toBe(1);
        sockets.forEach((ws, i) => {
            expect(frames(ws).map((frame) => [frame.subscriptionId, frame.rows?.map((found) => found.id)])).toEqual([[`of-c${i}`, [1, 2]]]);
        });
    }, 60_000);

    it("is one read of a single row too", async () => {
        const sockets = [open("a"), open("b"), open("c")];
        const asked = ["a", "b", "c"].map(row);
        connect();
        await Promise.all(asked);

        expect(reads).toBe(1);
        expect(sockets.map((ws) => frames(ws).map((frame) => frame.row?.id))).toEqual([[1], [1], [1]]);
    }, 60_000);

    it("is never shared between two people", async () => {
        open("a");
        open("b");
        const asked = [list("a"), list("b", "somebody-else")];
        connect();
        await Promise.all(asked);

        expect(reads).toBe(2);
    }, 60_000);

    it("is not joined once it has begun: a later subscriber sees what was written before it asked", async () => {
        const read = s.realtime["fetchCollectionWithAuth"].bind(s.realtime);
        let finish: () => void = () => undefined;
        const held = new Promise<void>((resolve) => { finish = resolve; });
        let first = true;
        s.realtime["fetchCollectionWithAuth"] = async (...args) => {
            const holding = first;
            first = false;
            const answer = await read(...args);
            if (holding) await held;
            return answer;
        };
        connect();
        const early = open("early");
        const late = open("late");
        const asked = list("early");
        while (reads === 0) await new Promise((resolve) => setTimeout(resolve, 5));
        await new Promise((resolve) => setTimeout(resolve, 100));
        await s.rows("INSERT INTO posts VALUES (3, 'c')");
        await list("late");
        finish();
        await asked;

        expect(reads).toBe(2);
        expect(frames(late)[0].rows?.map((found) => found.id)).toEqual([1, 2, 3]);
        expect(frames(early)[0].rows?.map((found) => found.id)).toEqual([1, 2]);
    }, 60_000);

    it("tells everyone who shared it that it failed", async () => {
        const sockets = [open("a"), open("b")];
        await s.rows("ALTER TABLE posts RENAME COLUMN title TO heading");
        const asked = [list("a"), list("b")];
        connect();
        await Promise.all(asked);

        expect(reads).toBe(1);
        for (const ws of sockets) expect(frames(ws).map((frame) => frame.payload !== undefined)).toEqual([true]);
    }, 60_000);
});
