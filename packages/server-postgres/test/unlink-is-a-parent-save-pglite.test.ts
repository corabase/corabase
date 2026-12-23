/**
 * `DELETE posts/1/tags/5` on a many-to-many takes tag 5 off post 1. The tag
 * stays, on every other post too, so it is an edit of the post: every effect
 * is the one `PATCH posts/1 {tags: […]}` has.
 *
 * It ran the tag's `beforeDelete`, `afterDelete` and delete webhooks, for a
 * tag nobody deleted: an `afterDelete` that removes files or child rows
 * destroyed what the other posts still used.
 */
import { describe, it, expect, beforeEach, afterEach, jest } from "@jest/globals";
import { col, defineTable, rel, type DataDriver, type TableHooks } from "@corabase/types";

import { DataService } from "../src/services/dataService";
import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { webhookLog } from "./helpers/webhook-log";

let log: string[];
/** What the post's `beforeSave` answers, and what its `afterSave` throws. */
let postBeforeSave: ((values: Record<string, unknown>) => Record<string, unknown> | void) | undefined;
let postRefusal: string | undefined;

const logged = (table: string): TableHooks => ({
    beforeSave: ({ values, status }) => {
        log.push(`beforeSave ${table} ${status} ${JSON.stringify(values)}`);
        if (table !== "posts") return values;
        return postBeforeSave?.(values as Record<string, unknown>) ?? values;
    },
    afterSave: ({ id, values, previousValues }) => {
        log.push(`afterSave ${table}:${String(id)} ${JSON.stringify(values)} was ${JSON.stringify(previousValues)}`);
        if (table === "posts" && postRefusal) throw new Error(postRefusal);
    },
    beforeDelete: ({ id }) => { log.push(`beforeDelete ${table}:${String(id)}`); },
    afterDelete: ({ id }) => { log.push(`afterDelete ${table}:${String(id)}`); },
    afterCommit: ({ operation, id }) => { log.push(`afterCommit ${operation} ${table}:${String(id)}`); }
});

const tags = defineTable("tags", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    rls: "admin-only", history: true, hooks: logged("tags")
});
const comments = defineTable("comments", {
    columns: { id: col.integer().primaryKey() },
    relations: { post: rel.belongsTo(() => posts) },
    rls: "admin-only", hooks: logged("comments")
});
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text(), note: col.text() },
    relations: { tags: rel.manyToMany(() => tags), comments: rel.hasMany(() => comments) },
    rls: "admin-only", history: true, hooks: logged("posts")
});

/** A parent with a trash and an update stamp, which a plain caller reads only while they are a member. */
let membership: string[];
let teamBeforeSave: ((values: Record<string, unknown>) => Record<string, unknown>) | undefined;
const teams = defineTable("teams", {
    columns: {
        id: col.integer().primaryKey(),
        updatedAt: col.timestamp({ withTimezone: true }).onUpdateNow(),
        deletedAt: col.timestamp({ withTimezone: true })
    },
    relations: { tags: rel.manyToMany(() => tags, { through: "team_tags", sourceKey: "team_id", targetKey: "tag_id" }) },
    softDelete: { field: "deletedAt" },
    rls: "admin-only",
    hooks: {
        beforeQuery: ({ context }) => context.user ? { filter: { id: ["in", membership.map(Number)] } } : undefined,
        beforeSave: ({ values }) => teamBeforeSave?.(values as Record<string, unknown>) ?? values,
        afterSave: ({ id }) => { log.push(`afterSave teams:${String(id)}`); }
    }
});

let stand: PgliteStand;
let user: DataDriver;
let webhooks: string[];
let events: string[];
let junction: { table: string; post: string; tag: string };

const SEED = `
    INSERT INTO posts VALUES (1, 'one'), (2, 'two');
    INSERT INTO tags VALUES (5, 'shared'), (6, 'other');
    INSERT INTO comments VALUES (3, 1);
    INSERT INTO teams VALUES (1, NULL, NULL), (2, NULL, now());
    INSERT INTO team_tags (team_id, tag_id) VALUES (1, 5), (2, 5);
`;

async function open(): Promise<void> {
    log = [];
    postBeforeSave = undefined;
    teamBeforeSave = undefined;
    postRefusal = undefined;
    stand = await pgliteStand([posts, tags, comments, teams], SEED);
    const columns = await stand.rows(`SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name NOT IN ('posts', 'tags', 'comments', 'teams', 'team_tags') ORDER BY column_name`);
    junction = {
        table: String(columns[0].table_name),
        post: String(columns.find(row => String(row.column_name).startsWith("post"))!.column_name),
        tag: String(columns.find(row => String(row.column_name).startsWith("tag"))!.column_name)
    };
    await stand.db.exec(`INSERT INTO ${junction.table} (${junction.post}, ${junction.tag}) VALUES (1, 5), (1, 6), (2, 5)`);
    webhooks = webhookLog(stand.registry, ["posts", "tags", "comments"]);
    events = [];
    stand.realtime.notifyUpdate = async (path, id) => { events.push(`${path}:${id}`); };
    user = await stand.driver.withAuth(ADMIN);
}

beforeEach(open);
afterEach(async () => {
    jest.restoreAllMocks();
    await stand.close();
});

const links = async () => (await stand.rows(
    `SELECT ${junction.post} || '-' || ${junction.tag} AS link FROM ${junction.table} ORDER BY 1`)).map(row => row.link);
const effects = async () => ({
    log, webhooks, events,
    links: await links(),
    tags: await stand.rows("SELECT * FROM tags ORDER BY id"),
    posts: await stand.rows("SELECT * FROM posts ORDER BY id"),
    history: await stand.rows("SELECT table_name, entity_id, action, changed_fields FROM cora.entity_history ORDER BY 1, 2")
});

async function patchEffects(): Promise<Awaited<ReturnType<typeof effects>>> {
    const { status } = await stand.rest(ADMIN, "posts/1", "PATCH", { tags: [6] });
    expect(status).toBe(200);
    const expected = await effects();
    await stand.close();
    return expected;
}

describe("DELETE through a many-to-many path", () => {
    it("has the effects of the PATCH that leaves the link out, on every door", async () => {
        const expected = await patchEffects();
        expect(expected.links).toEqual(["1-6", "2-5"]);
        expect(expected.webhooks).toEqual(["UPDATE posts:1"]);

        const doors: Record<string, () => Promise<unknown>> = {
            delete: () => user.delete({ row: { id: "5", path: "posts/1/tags" } }),
            "server's own driver": () => stand.driver.delete({ row: { id: 5, path: "posts/1/tags" } }),
            deleteMany: () => user.deleteMany!({ path: "posts/1/tags", ids: [5] }),
            batchWrite: () => user.batchWrite!({ operations: [{ op: "delete", path: "posts/1/tags", id: "5" }] })
        };
        for (const [door, unlink] of Object.entries(doors)) {
            await open();
            await unlink();
            expect({ door, ...await effects() }).toEqual({ door, ...expected });
            await stand.close();
        }
        await open();
    }, 120_000);

    it("records the columns the post's hooks changed, as the PATCH does", async () => {
        postBeforeSave = values => ({ ...values, note: "edited" });
        const { status } = await stand.rest(ADMIN, "posts/1", "PATCH", { tags: [6] });
        expect(status).toBe(200);
        const expected = await effects();
        expect(expected.history).toHaveLength(1);
        await stand.close();
        await open();
        postBeforeSave = values => ({ ...values, note: "edited" });
        await user.delete({ row: { id: 5, path: "posts/1/tags" } });
        expect(await effects()).toEqual(expected);
    });

    it("writes the links the post's beforeSave chose instead", async () => {
        postBeforeSave = () => ({ tags: [5] });
        await user.delete({ row: { id: 5, path: "posts/1/tags" } });
        expect(await links()).toEqual(["1-5", "2-5"]);
    });

    it("is refused, with the link kept, by the post's hooks", async () => {
        postRefusal = "keep it";
        await expect(user.delete({ row: { id: 5, path: "posts/1/tags" } })).rejects.toThrow("keep it");
        expect(await links()).toEqual(["1-5", "1-6", "2-5"]);
        expect(webhooks).toEqual([]);
        expect(events).toEqual([]);
        expect(log.filter(line => line.startsWith("afterCommit"))).toEqual([]);
    });

    it("is a 404 for a tag that is not on the post, and runs nothing", async () => {
        await user.delete({ row: { id: 5, path: "posts/1/tags" } });
        log.length = 0;
        await expect(user.delete({ row: { id: 5, path: "posts/1/tags" } })).rejects.toMatchObject({ statusCode: 404 });
        expect(log).toEqual([]);
        expect(await links()).toEqual(["1-6", "2-5"]);
    });
});

describe("a parent with an update stamp and a trash", () => {
    const teamTags = () => stand.rows("SELECT team_id FROM team_tags ORDER BY 1");
    const stamped = () => stand.rows("SELECT id FROM teams WHERE updated_at IS NOT NULL");

    it("is stamped as edited", async () => {
        membership = ["1"];
        await user.delete({ row: { id: 5, path: "teams/1/tags" } });
        expect(await teamTags()).toEqual([{ team_id: 2 }]);
        expect(await stamped()).toEqual([{ id: 1 }]);
    });

    it("loses the link in the trash too, where it takes no edits", async () => {
        await stand.driver.delete({ row: { id: 5, path: "teams/2/tags" } });
        expect(await teamTags()).toEqual([{ team_id: 1 }]);
        expect(await stamped()).toEqual([]);
    });

    it("takes no edits there when a hook chooses other links either", async () => {
        teamBeforeSave = values => ({ ...values, tags: [6] });
        await stand.driver.delete({ row: { id: 5, path: "teams/2/tags" } });
        expect(await stand.rows("SELECT team_id, tag_id FROM team_tags ORDER BY 1")).toEqual([{ team_id: 1, tag_id: 5 }, { team_id: 2, tag_id: 6 }]);
        expect(await stamped()).toEqual([]);
    });

    it.each([
        ["as asked", undefined],
        ["as a hook chose", (values: Record<string, unknown>) => ({ ...values, tags: [6] })]
    ])("is not edited, links %s, when it goes to the trash meanwhile", async (_name, hook) => {
        teamBeforeSave = hook;
        const service = DataService.prototype;
        const save = service.save;
        jest.spyOn(service, "save").mockImplementationOnce(async function (this: DataService, ...args: Parameters<DataService["save"]>) {
            await this.executeSql("UPDATE teams SET deleted_at = now() WHERE id = 1");
            return save.apply(this, args);
        });
        await expect(stand.driver.delete({ row: { id: 5, path: "teams/1/tags" } })).rejects.toMatchObject({ statusCode: 404 });
        expect(await teamTags()).toEqual([{ team_id: 1 }, { team_id: 2 }]);
        expect(log).toEqual([]);
    });

    it("may stop being readable by the unlink itself", async () => {
        membership = ["1"];
        const service = DataService.prototype;
        const remove = service.delete;
        jest.spyOn(service, "delete").mockImplementation(async function (this: DataService, ...args: Parameters<DataService["delete"]>) {
            await remove.apply(this, args);
            membership = [];
        });
        await user.delete({ row: { id: 5, path: "teams/1/tags" } });
        expect(await teamTags()).toEqual([{ team_id: 2 }]);
        expect(log).toEqual(["afterSave teams:1"]);
    });
});

describe("DELETE through a hasMany path", () => {
    it("deletes the child, with the child's hooks", async () => {
        await user.delete({ row: { id: 3, path: "posts/1/comments" } });
        expect(await stand.rows("SELECT * FROM comments")).toEqual([]);
        expect(log).toEqual(["beforeDelete comments:3", "afterDelete comments:3", "afterCommit delete comments:3"]);
        expect(webhooks).toEqual(["DELETE comments:3"]);
    });
});
