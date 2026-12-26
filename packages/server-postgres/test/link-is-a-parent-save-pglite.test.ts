/**
 * Each row a write through `posts/1/tags` changes gets its own effects (save
 * hooks, update stamps, history, webhooks, realtime events, `afterCommit`),
 * and no other row does: those `PATCH posts/1 {tags: […]}` gives the post when
 * its links change, and those `PATCH tags/5` gives the tag when the tag does.
 *
 * Linking ran nothing of the post's, so a hook that refuses edits of a
 * published post let one through, and the post's history showed a tag removed
 * that it never showed added. It ran the tag's hooks though the tag was as
 * before. `unlink-is-a-parent-save-pglite.test.ts` is the other direction.
 */
import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { col, defineTable, rel, type CorabaseCallContext, type DataDriver, type TableHooks } from "@corabase/types";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { webhookLog } from "./helpers/webhook-log";

let log: string[];
let postBeforeSave: ((values: Record<string, unknown>) => Record<string, unknown> | void) | undefined;
/** The table whose `afterSave` throws. */
let refusing: string | undefined;
let inRun: (context: CorabaseCallContext) => Promise<unknown>;

const logged = (table: string): TableHooks => ({
    beforeSave: ({ values, status }) => {
        log.push(`${table} beforeSave ${status} ${JSON.stringify(values)}`);
        return (table === "posts" ? postBeforeSave?.(values as Record<string, unknown>) : undefined) ?? values;
    },
    afterSave: ({ id, values, previousValues }) => {
        log.push(`${table} afterSave ${String(id)} ${JSON.stringify(values)} was ${JSON.stringify(previousValues)}`);
        if (table === refusing) throw new Error(`${table} refuses`);
    },
    afterCommit: ({ operation, id }) => { log.push(`${table} afterCommit ${operation} ${String(id)}`); }
});
const tags = defineTable("tags", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    rls: "admin-only", history: true, hooks: logged("tags")
});
const posts = defineTable("posts", {
    columns: { id: col.integer().primaryKey(), title: col.text(), note: col.text() },
    relations: { tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id", pivot: { role: col.text() } }) },
    rls: "admin-only", history: true, hooks: logged("posts")
});
/** Its `afterSave` writes through `context.data`. */
const runs = defineTable("runs", {
    columns: { id: col.integer().primaryKey() },
    rls: "admin-only", hooks: { afterSave: async ({ context }) => { await inRun(context); } }
});

let s: PgliteStand;
let user: DataDriver;
let webhooks: string[];
let events: string[];

async function open(): Promise<void> {
    log = [];
    postBeforeSave = undefined;
    refusing = undefined;
    s = await pgliteStand([posts, tags, runs], `
        INSERT INTO posts VALUES (1, 'one'), (2, 'two');
        INSERT INTO tags VALUES (5, 'five'), (6, 'six'), (7, 'seven');
        INSERT INTO post_tags (post_id, tag_id) VALUES (1, 5), (1, 6), (2, 5);
    `);
    webhooks = webhookLog(s.registry, ["posts", "tags"]);
    events = [];
    s.realtime.notifyUpdate = async (path, id) => { events.push(`${path}:${id}`); };
    user = await s.driver.withAuth(ADMIN);
}
beforeEach(open);
afterEach(() => s.close());

const links = () => s.rows("SELECT post_id, tag_id, role FROM post_tags ORDER BY 1, 2").then(rows => rows.map(row => `${row.post_id}-${row.tag_id}${row.role ? ` ${row.role}` : ""}`));

/** What a write did to one table's rows, and who was told. */
async function effectsOn(table: "posts" | "tags") {
    return {
        log: log.filter(line => line.startsWith(`${table} `)),
        webhooks: webhooks.filter(line => line.includes(` ${table}:`)),
        // An event of the row, by whichever path the write came in.
        events: events.filter(event => event.startsWith(`${table}:`) || (table === "tags" && /^posts\/1\/tags:\d/.test(event))).map(event => event.replace("posts/1/", "")),
        rows: await s.rows(`SELECT * FROM ${table} ORDER BY id`),
        history: await s.rows(`SELECT entity_id, action, changed_fields FROM cora.entity_history WHERE table_name = '${table}'`)
    };
}
type Effects = Awaited<ReturnType<typeof effectsOn>>;

/** Run `writes` on a fresh stand; answer what they did. */
async function after(writes: () => Promise<unknown>): Promise<{ links: string[]; posts: Effects; tags: Effects }> {
    await s.close();
    await open();
    await writes();
    return { links: await links(), posts: await effectsOn("posts"), tags: await effectsOn("tags") };
}
const patch = async (path: string, body: Record<string, unknown>) => {
    const { status, body: answer } = await s.rest(ADMIN, path, "PATCH", body);
    expect({ path, status, answer }).toMatchObject({ status: 200 });
    return answer;
};
const inAHook = (write: (data: CorabaseCallContext["data"]) => Promise<unknown>) => async () => {
    inRun = ({ data }) => write(data);
    await user.save({ path: "runs", values: { id: 1 }, status: "new" });
};

describe("PATCH through a many-to-many path", () => {
    it("links as an update of the post alone when it sets no column of the tag, on every door", async () => {
        const expected = await after(() => patch("posts/1", { tags: [6, 5, 7] }));
        expect(expected.links).toEqual(["1-5", "1-6", "1-7", "2-5"]);
        expect(expected.posts.webhooks).toEqual(["UPDATE posts:1"]);
        expect(expected.tags.log).toEqual([]);

        const doors: Record<string, () => Promise<unknown>> = {
            rest: () => patch("posts/1/tags/7", {}),
            save: () => user.save({ path: "posts/1/tags", id: "7", values: {}, status: "existing" }),
            "server's own driver": () => s.driver.save({ path: "posts/1/tags", id: 7, values: {}, status: "existing" }),
            updateMany: () => user.updateMany!({ path: "posts/1/tags", updates: [{ id: 7, values: {} }] }),
            batchWrite: () => user.batchWrite!({ operations: [{ op: "update", path: "posts/1/tags", id: "7", values: {} }] }),
            "context.data": inAHook(data => data.table("posts/1/tags").update(7, {}))
        };
        for (const [door, link] of Object.entries(doors)) {
            expect({ door, ...await after(link) }).toEqual({ door, ...expected });
        }
    }, 120_000);

    it("answers the tag it linked, and a 404 for one that is not there", async () => {
        expect(await patch("posts/1/tags/7", {})).toMatchObject({ id: 7, name: "seven" });
        log.length = 0;
        expect((await s.rest(ADMIN, "posts/1/tags/99", "PATCH", {})).status).toBe(404);
        expect((await s.rest(ADMIN, "posts/99/tags/7", "PATCH", {})).status).toBe(404);
        await expect(user.save({ path: "posts/1/tags", id: 99, values: {}, status: "existing" })).rejects.toMatchObject({ statusCode: 404 });
        expect(log).toEqual([]);
    });

    it("links and updates the tag when it sets a column of it: each has its own effects", async () => {
        const post = await after(() => patch("posts/1", { tags: [6, 5, 7] }));
        const tag = await after(() => patch("tags/7", { name: "new" }));
        expect(await after(() => patch("posts/1/tags/7", { name: "new" }))).toEqual({ links: post.links, posts: post.posts, tags: tag.tags });
        expect(await after(inAHook(data => data.table("posts/1/tags").update(7, { name: "new" }))))
            .toEqual({ links: post.links, posts: post.posts, tags: tag.tags });
    }, 60_000);

    it("of a tag already linked is an update of the tag alone", async () => {
        const expected = await after(() => patch("tags/5", { name: "new" }));
        expect(expected.posts.log).toEqual([]);
        expect(await after(() => patch("posts/1/tags/5", { name: "new" }))).toEqual(expected);
    }, 60_000);

    it("writes the links the post's beforeSave chose instead", async () => {
        postBeforeSave = () => ({ tags: [5] });
        await patch("posts/1/tags/7", {});
        expect(await links()).toEqual(["1-5", "2-5"]);
    });

    it("is refused by either row's hook, with nothing of either kept", async () => {
        for (const table of ["posts", "tags"]) {
            const done = await after(async () => {
                refusing = table;
                expect((await s.rest(ADMIN, "posts/1/tags/7", "PATCH", { name: "new" })).status).toBe(400);
            });
            expect({ table, links: done.links }).toEqual({ table, links: ["1-5", "1-6", "2-5"] });
            for (const effects of [done.posts, done.tags]) {
                expect(effects).toMatchObject({ webhooks: [], events: [], history: [] });
                expect(effects.log.filter(line => line.includes("afterCommit"))).toEqual([]);
            }
            expect(done.tags.rows).toContainEqual({ id: 7, name: "seven" });
        }
    }, 60_000);
});

describe("POST through a many-to-many path", () => {
    it("creates the tag and updates the post, on every door", async () => {
        const tag = await after(async () => { expect((await s.rest(ADMIN, "tags", "POST", { id: 8, name: "eight" })).status).toBe(201); });
        const post = await after(async () => {
            await s.db.exec("INSERT INTO tags VALUES (8, 'eight')");
            await patch("posts/1", { tags: [6, 5, 8] });
        });
        const expected = { links: post.links, posts: post.posts, tags: tag.tags };
        expect(expected.links).toEqual(["1-5", "1-6", "1-8", "2-5"]);
        const values = { id: 8, name: "eight" };
        const doors: Record<string, () => Promise<unknown>> = {
            rest: async () => expect(await s.rest(ADMIN, "posts/1/tags", "POST", values)).toMatchObject({ status: 201, body: values }),
            saveMany: () => user.saveMany!({ path: "posts/1/tags", rows: [values] }),
            batchWrite: () => user.batchWrite!({ operations: [{ op: "create", path: "posts/1/tags", values }] }),
            "context.data": inAHook(data => data.table("posts/1/tags").create(values))
        };
        for (const [door, create] of Object.entries(doors)) {
            expect({ door, ...await after(create) }).toEqual({ door, ...expected });
        }
    }, 120_000);

    it("leaves the post alone for an upsert of a tag it already has", async () => {
        await user.saveMany!({ path: "posts/1/tags", rows: [{ id: 5, name: "new" }], upsert: true });
        expect(log.filter(line => line.startsWith("posts"))).toEqual([]);
        await user.saveMany!({ path: "posts/1/tags", rows: [{ id: 7, name: "new" }], upsert: true });
        expect(log.filter(line => line.startsWith("posts beforeSave"))).toHaveLength(1);
        expect(await links()).toEqual(["1-5", "1-6", "1-7", "2-5"]);
    });
});

describe("a link's own columns", () => {
    const edit = (driver: DataDriver) => driver.updateRelationPivot!({ path: "posts/1/tags", targetId: "5", pivot: { role: "lead" } });

    it("are an update of the post alone, on every door", async () => {
        const expected = await after(() => patch("posts/1", { tags: [6, { id: 5, _pivot: { role: "lead" } }] }));
        expect(expected.links).toEqual(["1-5 lead", "1-6", "2-5"]);
        expect(expected.posts.log).toHaveLength(3);
        expect(await after(() => edit(user))).toEqual(expected);
        expect(await after(() => edit(s.driver))).toEqual(expected);
    }, 60_000);

    it("are refused by the post's hooks, and a 404 for a tag that is not linked", async () => {
        refusing = "posts";
        await expect(edit(user)).rejects.toThrow("posts refuses");
        expect(await links()).toEqual(["1-5", "1-6", "2-5"]);
        log.length = 0;
        await expect(user.updateRelationPivot!({ path: "posts/1/tags", targetId: 7, pivot: { role: "x" } })).rejects.toMatchObject({ statusCode: 404 });
        expect(log).toEqual([]);
    });
});

describe("who may link", () => {
    /** Everyone reads and links; only admins write a post's columns. `stamped` has a column every edit writes. */
    const readable = { operation: "select" as const, access: "public" as const };
    const labels = defineTable("labels", { columns: { id: col.integer().primaryKey() }, rls: [readable] });
    const link = (name: string) => rel.manyToMany(() => labels, { through: `${name}_labels`, sourceKey: "owner_id", targetKey: "label_id" });
    const plain = defineTable("plain", {
        columns: { id: col.integer().primaryKey() }, relations: { labels: link("plain") }, rls: [readable], history: true,
        hooks: { beforeSave: ({ values, status }) => { log.push(`plain ${status}`); return values; } }
    });
    const stamped = defineTable("stamped", {
        columns: { id: col.integer().primaryKey(), updatedAt: col.timestamp({ withTimezone: true }).onUpdateNow() },
        relations: { labels: link("stamped") }, rls: [readable]
    });

    it("is the junction's to say, unless the post has a column to write", async () => {
        await s.close();
        s = await pgliteStand([labels, plain, stamped], `
            INSERT INTO labels VALUES (1); INSERT INTO plain VALUES (1); INSERT INTO stamped VALUES (1);
            ALTER TABLE plain_labels DISABLE ROW LEVEL SECURITY; ALTER TABLE stamped_labels DISABLE ROW LEVEL SECURITY;
        `, { policies: true });
        expect((await s.rest(PLAIN, "plain/1/labels/1", "PATCH", {})).status).toBe(200);
        expect(log).toEqual(["plain existing"]);
        expect(await s.rows("SELECT * FROM plain_labels")).toEqual([{ owner_id: 1, label_id: 1 }]);
        expect(await s.rest(PLAIN, "stamped/1/labels/1", "PATCH", {})).toMatchObject({ status: 403, body: { error: { code: "WRITE_DENIED" } } });
        expect(await s.rows("SELECT * FROM stamped_labels")).toEqual([]);
    });

    it("does not tell a caller who may not read the links which there are", async () => {
        const handed: unknown[] = [];
        const labelled = defineTable("labelled", {
            columns: { id: col.integer().primaryKey(), deletedAt: col.timestamp({ withTimezone: true }) },
            relations: { labels: rel.manyToMany(() => labels, { through: "labelled_labels", sourceKey: "owner_id", targetKey: "label_id", access: { read: ["hr"] } }) },
            rls: "admin-only", softDelete: { field: "deletedAt" },
            hooks: { beforeSave: ({ values }) => { handed.push(values); return values; } }
        });
        await s.close();
        s = await pgliteStand([labels, labelled], `
            INSERT INTO labels VALUES (1), (2); INSERT INTO labelled VALUES (1, NULL), (2, now());
            INSERT INTO labelled_labels VALUES (1, 1);
        `);
        const caller = await s.driver.withAuth(PLAIN);
        const link = (parent: number, id: number) => caller.save({ path: `labelled/${parent}/labels`, id, values: {}, status: "existing" });
        expect(await link(1, 1)).toEqual({ id: 1 });
        expect(await link(1, 2)).toEqual({ id: 2 });
        expect(handed).toEqual([{ labels: [1] }, { labels: [1, 2] }]);
        // A post in the trash takes no links, and its hooks do not hear of it.
        await expect(link(2, 2)).rejects.toThrow();
        expect(handed).toHaveLength(2);
    });
});
