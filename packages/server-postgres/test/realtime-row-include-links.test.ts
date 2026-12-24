/**
 * A single-row subscription that includes a relation hears when a link of it
 * is made or removed.
 *
 * Linking a tag to a post writes `posts_tags` and leaves the post's own row as
 * it was. The change went to the lists it alters (`posts/1/tags`, and lists of
 * posts), and never to `listenById(1, …, { include: ["tags"] })`, which kept
 * its old tags until somebody saved the post itself.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel } from "@corabase/types";
import type { CdcChangeEvent } from "../src/services/cdc/CdcListener";
import { buildJunctionLinkMap } from "../src/services/cdc/junction-tables";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket, type FakeRealtimeSocket } from "./helpers/spg-c-socket";

const tags = defineTable("tags", { columns: { id: col.integer().primaryKey(), label: col.text() }, rls: "admin-only" });
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text() },
    relations: { tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id" }) },
    rls: "admin-only"
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a row subscription with an include, when a link changes", () => {
    let s: PgliteStand;
    let ws: FakeRealtimeSocket;

    /** The tags each subscription was sent since the last call, by subscription. */
    const told = async () => {
        await pause(500);
        const said = ws.send.mock.calls.map(([text]) => {
            const frame = JSON.parse(text) as { subscriptionId: string; row?: { tags?: { id: number }[] } };
            return `${frame.subscriptionId} ${JSON.stringify(frame.row?.tags?.map((tag) => tag.id))}`;
        }).sort();
        ws.send.mockClear();
        return said;
    };
    const captured = (event: Partial<CdcChangeEvent> & Pick<CdcChangeEvent, "op">) =>
        s.realtime["handleCdcEvent"]({ schema: "public", table: "post_tags", row: {}, ...event });

    beforeEach(async () => {
        s = await pgliteStand([posts, tags],
            "INSERT INTO posts VALUES (1, 'a'), (2, 'b'); INSERT INTO tags VALUES (7, 'red'), (8, 'green'); INSERT INTO post_tags (post_id, tag_id) VALUES (1, 7), (2, 7);");
        ws = fakeRealtimeSocket();
        s.realtime.addClient("c", ws);
        for (const [subscriptionId, id, include] of [["one", "1", ["tags"]], ["two", "2", ["*"]], ["bare", "1", undefined]] as const) {
            await s.realtime.handleClientMessage("c", { type: "subscribe_one", payload: { path: "posts", id, subscriptionId, include } }, { uid: ADMIN.uid, roles: ["admin"] });
        }
        expect(await told()).toEqual(["bare undefined", "one [7]", "two [7]"]);
    });
    afterEach(() => s.close());

    describe("under change capture", () => {
        beforeEach(() => {
            // Switched on the way `enableCdc()` would, without a LISTEN connection.
            s.realtime["cdcTableMap"] = s.realtime["buildCdcTableMap"]();
            s.realtime["junctionLinkMap"] = buildJunctionLinkMap(s.registry);
            s.realtime["cdcActive"] = true;
        });

        it("is read again when its own link is made or removed, and no other row's is", async () => {
            const reads: string[] = [];
            const read = s.realtime["fetchEntityFrame"].bind(s.realtime);
            s.realtime["fetchEntityFrame"] = (...args) => { reads.push(`${args[0]}/${args[1]} ${JSON.stringify(args[3])}`); return read(...args); };

            await s.rows("INSERT INTO post_tags (post_id, tag_id) VALUES (1, 8)");
            await captured({ op: "INSERT", row: { post_id: 1, tag_id: 8 } });
            expect(await told()).toEqual(["one [7,8]"]);

            await s.rows("DELETE FROM post_tags WHERE post_id = 1 AND tag_id = 7");
            await captured({ op: "DELETE", row: { post_id: 1, tag_id: 7 } });
            expect(await told()).toEqual(["one [8]"]);
            expect(reads).toEqual(["posts/1 [\"tags\"]", "posts/1 [\"tags\"]"]);
        });

        it("is read again when the change does not say whose link it was", async () => {
            await s.rows("INSERT INTO post_tags (post_id, tag_id) VALUES (1, 8), (2, 8)");
            await captured({ op: "INSERT" });
            expect(await told()).toEqual(["one [7,8]", "two [7,8]"]);

            await s.rows("TRUNCATE post_tags");
            await captured({ op: "TRUNCATE" });
            expect(await told()).toEqual(["one []", "two []"]);
        });
    });

    it("is read again without change capture, when the link is made through the API", async () => {
        const { status } = await s.rest(ADMIN, "posts/1/tags", "POST", { id: 9, label: "new" });
        expect(status).toBe(201);
        expect(await told()).toEqual(["one [7,9]"]);
    });
});
