/**
 * A link is a row of the junction table, and that table may be one the project
 * declares and serves itself. Its rows were then changes to its own lists
 * alone: `posts/1/tags` was never told of a tag linked with SQL, or through
 * the junction's own address, and a link pointed at another post stayed in the
 * list it had left.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";

const tags = defineTable("tags", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });
const postTags = defineTable("post_tags", {
    columns: { id: col.integer().primaryKey(), postId: col.integer(), tagId: col.integer() },
    rls: "admin-only"
});
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey() },
    relations: { tags: rel.manyToMany((): AnyTableDef => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id" }) },
    rls: "admin-only"
});

let s: PgliteStand;
let ws: FakeRealtimeSocket;

async function told(): Promise<Record<string, number[]>> {
    await new Promise((resolve) => setTimeout(resolve, 700));
    const frames = ws.send.mock.calls.map(([text]): { subscriptionId: string; rows: { id: number }[] } => JSON.parse(text));
    ws.send.mockClear();
    return Object.fromEntries(frames.map((frame) => [frame.subscriptionId, frame.rows.map((row) => row.id)]));
}

beforeEach(async () => {
    s = await pgliteStand([posts, tags, postTags],
        "INSERT INTO posts VALUES (1), (2); INSERT INTO tags VALUES (7), (8); INSERT INTO post_tags VALUES (1, 1, 7);");
    s.realtime["cdcTableMap"] = s.realtime["buildCdcTableMap"]();
    ws = fakeRealtimeSocket();
    s.realtime.addClient("c", ws);
    for (const path of ["posts/1/tags", "posts/2/tags", "post_tags"]) {
        await s.realtime.handleClientMessage("c", { type: "subscribe_collection", payload: { path, subscriptionId: path, orderBy: [["id", "asc"]] } }, { uid: "admin", roles: ["admin"] });
    }
    expect(await told()).toEqual({ "posts/1/tags": [7], "posts/2/tags": [], post_tags: [1] });
}, 60_000);
afterEach(() => s.close());

describe("a junction table that is served", () => {
    it("tells the lists of a link made with SQL, as change capture names it", async () => {
        await s.db.exec("INSERT INTO post_tags VALUES (2, 2, 8)");
        await s.realtime["handleCdcEvent"]({ schema: "public", table: "post_tags", op: "INSERT", row: { id: 2, post_id: 2, tag_id: 8 } });
        expect(await told()).toEqual({ "posts/2/tags": [8], post_tags: [1, 2] });
    }, 60_000);

    it("tells the list a link left, which a capture trigger does not name", async () => {
        await s.db.exec("UPDATE post_tags SET post_id = 2 WHERE id = 1");
        await s.realtime["handleCdcEvent"]({ schema: "public", table: "post_tags", op: "UPDATE", row: { id: 1, post_id: 2, tag_id: 7 } });
        expect(await told()).toEqual({ "posts/1/tags": [], "posts/2/tags": [7], post_tags: [1] });
    }, 60_000);

    it("tells them of one written through its own address, with change capture off", async () => {
        expect((await s.rest(ADMIN, "post_tags", "POST", { id: 2, postId: 2, tagId: 8 })).status).toBe(201);
        expect(await told()).toEqual({ "posts/2/tags": [8], post_tags: [1, 2] });
        expect((await s.rest(ADMIN, "post_tags/1", "DELETE")).status).toBe(204);
        expect(await told()).toEqual({ "posts/1/tags": [], post_tags: [2] });
    }, 60_000);
});
