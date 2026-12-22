/**
 * A nested path under a parent the caller cannot see answers as one under a
 * parent that is not there.
 *
 * `GET /posts/2` was a 404 for a caller whose `beforeQuery` hides post 2, or
 * once it was in the trash, while `/posts/2/comments` served its comments, and
 * the same path created, linked, unlinked and edited under it: the scope was
 * applied to the rows the path ends in and never to the ones it goes through.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type AnyTableDef } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { testUser } from "./helpers/spg-b-fixtures";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";

const SERVICE = testUser({ uid: "service", roles: ["admin"] });

const posts: AnyTableDef = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), owner: col.text(), code: col.text().unique(), deleted_at: col.timestamp({ withTimezone: true }) },
    softDelete: { field: "deleted_at" },
    relations: {
        comments: rel.hasMany(() => comments, { foreignKey: "post_id" }),
        mentions: rel.hasMany(() => mentions, { foreignKey: "post_code", sourceKey: "code" }),
        tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id", pivot: { note: col.text() } })
    },
    hooks: { beforeQuery: ({ context }) => context.user?.roles?.includes("user") ? { filter: { owner: ["==", context.user.uid] } } : undefined },
    rls: "admin-only"
});
const comments: AnyTableDef = defineTable("comments", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), body: col.text(), post_id: col.integer() },
    relations: {
        post: rel.belongsTo(() => posts, { localKey: "post_id" }),
        reactions: rel.hasMany(() => reactions, { foreignKey: "comment_id" })
    },
    rls: "admin-only"
});
const reactions: AnyTableDef = defineTable("reactions", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), emoji: col.text(), comment_id: col.integer() },
    relations: { comment: rel.belongsTo(() => comments, { localKey: "comment_id" }) },
    rls: "admin-only"
});
const mentions: AnyTableDef = defineTable("mentions", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), post_code: col.text() },
    rls: "admin-only"
});
const tags: AnyTableDef = defineTable("tags", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), name: col.text() },
    rls: "admin-only"
});

/** Hidden by the caller's `beforeQuery`, and in the trash. */
const HIDDEN = [2, 3];
const MISSING = 99;

let s: PgliteStand;
beforeEach(async () => {
    s = await pgliteStand([posts, comments, reactions, mentions, tags], `
        INSERT INTO posts (id, owner, code, deleted_at) VALUES (1, 'plain', 'a', NULL), (2, 'other', 'b', NULL), (3, 'plain', 'c', now()), (4, 'other', 'd', now());
        INSERT INTO comments (body, post_id) VALUES ('on mine', 1), ('on theirs', 2), ('on trashed', 3), ('on trashed theirs', 4);
        INSERT INTO reactions (emoji, comment_id) VALUES ('a', 1), ('b', 2), ('c', 3);
        INSERT INTO mentions (post_code) VALUES ('a'), ('b'), ('c');
        INSERT INTO tags (name) VALUES ('red'), ('blue'), ('green');
        INSERT INTO post_tags (post_id, tag_id, note) VALUES (1, 1, 'mine'), (2, 2, 'theirs'), (3, 3, 'trashed');
    `);
});
afterEach(() => s.close());

const everything = () => Promise.all(["comments", "reactions", "mentions", "tags"].map(table => s.rows(`SELECT * FROM ${table} ORDER BY id`))
    .concat(s.rows("SELECT * FROM post_tags ORDER BY post_id, tag_id")));

/** What a request answers, with the parent's own id taken out so two parents compare. */
async function answer(parent: number, path: string, method = "GET", body?: unknown, user = PLAIN): Promise<string> {
    const { status, body: answered } = await s.rest(user, `posts/${parent}/${path}`, method, body);
    return `${status} ${JSON.stringify(answered)}`
        .replaceAll(`posts/${parent}/`, "posts/:id/")
        .replaceAll(`(post_id)=(${parent})`, "(post_id)=(:id)");
}

describe("under a parent the caller cannot see", () => {
    it.each(HIDDEN)("reads what a missing parent reads (post %s)", async parent => {
        for (const path of [
            "comments", "comments/count", `comments/${parent}`, "comments?orderBy=id:desc&limit=1",
            "tags", "tags/count", `tags/${parent}`, "mentions", "mentions/count",
            `comments/${parent}/reactions`, `comments/${parent}/reactions/count`, `comments/${parent}/reactions/${parent}`
        ]) {
            expect([path, await answer(parent, path)]).toEqual([path, await answer(MISSING, path)]);
        }
        expect(await answer(parent, "comments")).toContain("\"data\":[]");
    });

    it.each(HIDDEN)("writes what a missing parent writes, which is nothing (post %s)", async parent => {
        const before = await everything();
        for (const [method, path, body] of [
            ["POST", "comments", { body: "x" }],
            ["POST", "mentions", {}],
            ["POST", "tags", { name: "x" }],
            ["POST", `comments/${parent}/reactions`, { emoji: "x" }],
            ["PATCH", `comments/${parent}`, { body: "x" }],
            ["PATCH", `tags/${parent}`, { name: "x" }],
            ["PATCH", "tags/1", { name: "x" }],
            ["PATCH", `tags/${parent}`, { _pivot: { note: "x" } }],
            ["DELETE", `comments/${parent}`, undefined],
            ["DELETE", `tags/${parent}`, undefined]
        ] as const) {
            const hidden = await answer(parent, path, method, body);
            expect([method, path, hidden]).toEqual([method, path, await answer(MISSING, path, method, body)]);
            expect(hidden).toMatch(/^4/);
        }
        expect(await everything()).toEqual(before);
    });

    it.each(HIDDEN)("refuses the driver's writes with no precondition, as the socket sends them (post %s)", async parent => {
        const before = await everything();
        const driver = await s.driver.withAuth(PLAIN);
        const refusal = (write: Promise<unknown>) => write.then(() => "written", (error: Error & { code?: string }) => error.code);
        for (const write of [
            (id: number) => driver.save({ path: `posts/${id}/tags`, id: 1, values: {}, status: "existing" }),
            (id: number) => driver.save({ path: `posts/${id}/tags`, values: { name: "x" }, status: "new" }),
            (id: number) => driver.save({ path: `posts/${id}/comments`, values: { body: "x" }, status: "new" }),
            (id: number) => driver.save({ path: `posts/${id}/comments`, id: parent, values: { body: "x" }, status: "existing" }),
            (id: number) => driver.delete({ row: { path: `posts/${id}/tags`, id: parent } })
        ]) {
            const hidden = await refusal(write(parent));
            expect(hidden).not.toBe("written");
            expect(hidden).toBe(await refusal(write(MISSING)));
        }
        expect(await everything()).toEqual(before);
    });

    it("sends a subscription no row", async () => {
        const socket = fakeRealtimeSocket();
        s.realtime.addClient("c1", socket);
        for (const parent of [1, ...HIDDEN]) {
            await s.realtime.handleClientMessage("c1", {
                type: "subscribe_collection",
                payload: { path: `posts/${parent}/comments`, subscriptionId: `s${parent}` }
            }, { uid: PLAIN.uid, roles: ["user"] });
            await s.realtime.handleClientMessage("c1", {
                type: "subscribe_one",
                payload: { path: `posts/${parent}/comments`, id: parent, subscriptionId: `one${parent}` }
            }, { uid: PLAIN.uid, roles: ["user"] });
        }
        const frames = socket.send.mock.calls.map(([frame]) => String(frame)).join("\n");
        expect(frames).toContain("on mine");
        expect(frames).not.toContain("on theirs");
        expect(frames).not.toContain("on trashed");
    });
});

describe("what still reaches the parent's rows", () => {
    it("a parent the caller sees", async () => {
        expect(await answer(1, "comments")).toContain("on mine");
        expect(await answer(1, "comments/1/reactions/count")).toBe("200 {\"count\":1}");
        expect(await answer(1, "comments", "POST", { body: "new" })).toMatch(/^201/);
        expect(await answer(1, "mentions", "POST", {})).toMatch(/^201 .*"post_code":"a"/);
        expect(await answer(1, "tags", "POST", { name: "new" })).toMatch(/^201/);
        expect(await answer(1, "tags/1", "PATCH", { name: "crimson" })).toMatch(/^200/);
    });

    it("the trash, for a caller who asks for it, but not past their beforeQuery", async () => {
        expect(await answer(3, "comments?deleted=include")).toContain("on trashed");
        expect(await answer(3, "comments/3?deleted=include")).toContain("on trashed");
        expect(await answer(4, "comments?deleted=include")).toContain("\"data\":[]");
        expect(await answer(4, "comments?deleted=include", "GET", undefined, ADMIN)).toContain("on trashed theirs");
    });

    it("a purge under a parent in the trash", async () => {
        const driver = await s.driver.withAuth(PLAIN);
        await driver.delete({ row: { path: "posts/3/comments", id: 3 }, hard: true });
        await driver.delete({ row: { path: "posts/3/tags", id: 3 }, hard: true });
        await expect(driver.delete({ row: { path: "posts/4/comments", id: 4 }, hard: true })).rejects.toMatchObject({ statusCode: 404 });
        expect(await s.rows("SELECT id FROM comments ORDER BY id")).toEqual([{ id: 1 }, { id: 2 }, { id: 4 }]);
        expect(await s.rows("SELECT post_id FROM post_tags ORDER BY 1")).toEqual([{ post_id: 1 }, { post_id: 2 }]);
    });

    it("server code: no caller, and the service identity", async () => {
        for (const driver of [s.driver, await s.driver.withAuth(SERVICE)]) {
            expect(await driver.fetchCollection({ path: "posts/3/comments" })).toHaveLength(1);
            const made = await driver.save({ path: "posts/3/comments", values: { body: "kept" }, status: "new" });
            await driver.delete({ row: { path: "posts/3/comments", id: String(made.id) } });
            await driver.save({ path: "posts/3/tags", id: 1, values: {}, status: "existing" });
            await driver.delete({ row: { path: "posts/3/tags", id: 1 } });
        }
    });
});
