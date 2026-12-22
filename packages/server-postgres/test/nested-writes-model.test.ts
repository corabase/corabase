/**
 * Random trees of nested saves and deletes, with hooks that throw and hooks
 * that catch, against a model of one rule: a write that fails takes with it
 * everything done inside it, and nothing else.
 *
 * Rows, history, `afterCommit` calls, webhook deliveries and realtime events
 * are compared, on a request's driver and on the server's own. Seeded: a
 * failure names its seed.
 *
 * Then random runs of writes through `posts/1/tags`, against a second rule:
 * every row a write changes has its own effects, and no other row has any.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineTable, rel, type CorabaseCallContext, type DataDriver } from "@corabase/types";

import { ADMIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { webhookLog } from "./helpers/webhook-log";

/** One write, and what its hooks do. */
interface Write {
    op: "save" | "delete";
    id: number;
    /** The writes its after-hook makes, in order or all at once. */
    children: Write[];
    together: boolean;
    /** Its after-hook throws, once its children are done. */
    throws: boolean;
    /** Whoever made it catches its failure. */
    caught: boolean;
}

const ROWS = 12;
const TREES = 60;

/** mulberry32: small, seeded, good enough to pick shapes. */
function random(seed: number): () => number {
    let state = seed;
    return () => {
        state = (state + 0x6D2B79F5) | 0;
        let t = Math.imul(state ^ (state >>> 15), 1 | state);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/** Ids below {@link ROWS} are stored and get deleted; the rest get created. Each is used once. */
function tree(next: () => number, ids: { stored: number; fresh: number }, depth: number): Write {
    const deletes = next() < 0.4 && ids.stored < ROWS;
    const count = depth >= 3 ? 0 : Math.floor(next() * 3.4);
    return {
        op: deletes ? "delete" : "save",
        id: deletes ? ids.stored++ : ids.fresh++,
        children: Array.from({ length: count }, () => tree(next, ids, depth + 1)),
        together: next() < 0.3,
        throws: next() < 0.25,
        caught: next() < 0.7
    };
}

interface World { rows: Set<number>; done: string[] }

/** The rule. Answers whether the write failed. */
function apply(write: Write, world: World): boolean {
    const before = { rows: new Set(world.rows), done: [...world.done] };
    if (write.op === "save") world.rows.add(write.id);
    else world.rows.delete(write.id);
    world.done.push(`${write.op} ${write.id}`);
    let failed = false;
    for (const child of write.children) {
        if (apply(child, world) && !child.caught) {
            failed = true;
            // Writes started together all run; one at a time, the first failure ends the hook.
            if (!write.together) break;
        }
    }
    if (failed || write.throws) {
        world.rows = before.rows;
        world.done = before.done;
        return true;
    }
    return false;
}

const plans = new Map<number, Write>();
let committed: string[] = [];

async function runChildren(id: number, context: CorabaseCallContext): Promise<void> {
    const plan = plans.get(id);
    if (!plan) return;
    const run = async (child: Write) => {
        plans.set(child.id, child);
        const nodes = context.data.table("nodes");
        try {
            await (child.op === "save" ? nodes.create({ id: child.id }) : nodes.delete(child.id));
        } catch (error) {
            if (!child.caught) throw error;
        }
    };
    if (plan.together) {
        const outcomes = await Promise.allSettled(plan.children.map(run));
        const failure = outcomes.find(outcome => outcome.status === "rejected");
        if (failure?.status === "rejected") throw failure.reason;
    } else {
        for (const child of plan.children) await run(child);
    }
    if (plan.throws) throw new Error(`hook of ${id} refuses`);
}

const nodes = defineTable("nodes", {
    columns: { id: col.integer().primaryKey() },
    rls: "admin-only",
    history: true,
    hooks: {
        afterSave: ({ id, context }) => runChildren(Number(id), context),
        afterDelete: ({ id, context }) => runChildren(Number(id), context),
        afterCommit: ({ operation, id }) => { committed.push(`${operation === "delete" ? "delete" : "save"} ${String(id)}`); }
    }
});

let stand: PgliteStand;
let user: DataDriver;
let deliveries: string[];
let events: string[];

beforeAll(async () => {
    stand = await pgliteStand([nodes], "");
    deliveries = webhookLog(stand.registry, ["nodes"]);
    stand.realtime.notifyUpdate = async (_path, id) => { events.push(String(id)); };
    user = await stand.driver.withAuth(ADMIN);
});
afterAll(async () => { await stand.close(); });

describe("nested writes with hooks that throw and catch", () => {
    it.each([["a request's driver", 1], ["the server's own driver", 100_001]])("keep the model's rule on %s", async (door, firstSeed) => {
        for (let seed = firstSeed; seed < firstSeed + TREES; seed++) {
            const root = tree(random(seed), { stored: 0, fresh: ROWS }, 0);
            const world: World = { rows: new Set(Array.from({ length: ROWS }, (_, id) => id)), done: [] };
            const fails = apply(root, world);

            await stand.db.exec(`TRUNCATE nodes; TRUNCATE cora.entity_history; INSERT INTO nodes SELECT generate_series(0, ${ROWS - 1})`);
            plans.clear();
            plans.set(root.id, root);
            committed = [];
            events = [];
            deliveries.length = 0;
            const driver = door === "a request's driver" ? user : stand.driver;
            const write = root.op === "save"
                ? driver.save({ path: "nodes", values: { id: root.id }, status: "new" })
                : driver.delete({ row: { id: root.id, path: "nodes" } });
            const failed = await write.then(() => false, () => true);

            const written = [...world.done].sort();
            const spelled = (action: unknown, id: unknown) => `${String(action).toLowerCase() === "delete" ? "delete" : "save"} ${String(id)}`;
            expect({
                seed,
                failed,
                rows: (await stand.rows("SELECT id FROM nodes ORDER BY id")).map(row => row.id),
                history: (await stand.rows("SELECT action, entity_id FROM cora.entity_history")).map(row => spelled(row.action, row.entity_id)).sort(),
                committed: [...committed].sort(),
                deliveries: deliveries.map(delivery => spelled(delivery.split(" ")[0], delivery.split(":")[1])).sort(),
                events: [...events].sort()
            }).toEqual({
                seed,
                failed: fails,
                rows: [...world.rows].sort((a, b) => a - b),
                history: written,
                committed: written,
                deliveries: written,
                events: written.map(line => line.split(" ")[1]).sort()
            });
        }
    }, 60_000);
});

/** One write to a post's links, by any of the ways there are to make it. */
type LinkWrite = { post: number; tag: number; refuses?: "posts" | "tags" } & (
    | { door: "unlink" | "create" }
    | { door: "link"; name?: string }
    | { door: "pivot"; role: string }
    | { door: "array"; tags: number[] }
);
interface LinkWorld { links: Map<string, string | null>; tags: Map<number, string>; done: string[] }

const POSTS = [1, 2];
const TAGS = [1, 2, 3, 4];

function linkWrites(next: () => number): LinkWrite[] {
    let fresh = 10;
    const pick = <T>(from: readonly T[]): T => from[Math.floor(next() * from.length)];
    return Array.from({ length: 8 }, (_, i): LinkWrite => {
        // Tag 5 is not there.
        const at = { post: pick(POSTS), tag: pick([...TAGS, 5]), refuses: pick(["posts", "tags", undefined, undefined, undefined] as const) };
        const door = pick(["unlink", "create", "link", "link", "pivot", "array"] as const);
        switch (door) {
            case "create": return { ...at, door, tag: fresh++ };
            case "link": return { ...at, door, ...(next() < 0.5 ? { name: `n${i}` } : {}) };
            case "pivot": return { ...at, door, role: `r${i}` };
            case "array": return { ...at, door, tags: TAGS.filter(() => next() < 0.5) };
            default: return { ...at, door };
        }
    });
}

/** The rule: what the write changes and whose effects run, unless it is refused. */
function applyLink(write: LinkWrite, world: LinkWorld): void {
    const { post, tag } = write;
    const key = `${post}-${tag}`;
    const linked = world.links.has(key);
    const saves: ("posts" | "tags")[] = [];
    let change: () => void;
    switch (write.door) {
        case "unlink":
            if (!linked) return;
            saves.push("posts");
            change = () => world.links.delete(key);
            break;
        case "pivot":
            if (!linked) return;
            saves.push("posts");
            change = () => world.links.set(key, write.role);
            break;
        case "create":
            saves.push("posts", "tags");
            change = () => { world.tags.set(tag, "new"); world.links.set(key, null); };
            break;
        case "link":
            if (!world.tags.has(tag)) return;
            if (!linked) saves.push("posts");
            if (linked || write.name) saves.push("tags");
            change = () => {
                if (write.name) world.tags.set(tag, write.name);
                if (!linked) world.links.set(key, null);
            };
            break;
        case "array":
            saves.push("posts");
            change = () => {
                for (const old of [...world.links.keys()]) {
                    if (old.startsWith(`${post}-`) && !write.tags.includes(Number(old.split("-")[1]))) world.links.delete(old);
                }
                for (const wanted of write.tags) if (!world.links.has(`${post}-${wanted}`)) world.links.set(`${post}-${wanted}`, null);
            };
    }
    if (write.refuses && saves.includes(write.refuses)) return;
    change();
    for (const table of saves) world.done.push(`${table} ${table === "posts" ? post : tag}`);
}

describe("random writes to a post's links", () => {
    let refuses: string | undefined;
    let inRun: (context: CorabaseCallContext) => Promise<void>;
    const effects = (table: string) => ({
        // A column every save writes: history records the saves that change one.
        beforeSave: ({ previousValues }: { previousValues?: Record<string, unknown> }) => ({ edits: Number(previousValues?.edits ?? 0) + 1 }),
        afterSave: () => { if (refuses === table) throw new Error(`${table} refuses`); },
        afterCommit: ({ id }: { id: unknown }) => { committed.push(`${table} ${String(id)}`); }
    });
    const tags = defineTable("tags", {
        columns: { id: col.integer().primaryKey(), name: col.text(), edits: col.integer() },
        rls: "admin-only", history: true, hooks: effects("tags")
    });
    const posts = defineTable("posts", {
        columns: { id: col.integer().primaryKey(), edits: col.integer() },
        relations: { tags: rel.manyToMany(() => tags, { through: "post_tags", sourceKey: "post_id", targetKey: "tag_id", pivot: { role: col.text() } }) },
        rls: "admin-only", history: true, hooks: effects("posts")
    });
    const runs = defineTable("runs", {
        columns: { id: col.integer().primaryKey() }, rls: "admin-only", hooks: { afterSave: ({ context }) => inRun(context) }
    });

    let links: PgliteStand;
    beforeAll(async () => {
        links = await pgliteStand([posts, tags, runs], "");
        deliveries = webhookLog(links.registry, ["posts", "tags"]);
        links.realtime.notifyUpdate = async (path, id) => { events.push(`${path}:${id}`); };
    });
    afterAll(async () => { await links.close(); });

    const onDriver = (driver: DataDriver, write: LinkWrite): Promise<unknown> => {
        const path = `posts/${write.post}/tags`;
        const { tag: id } = write;
        switch (write.door) {
            case "unlink": return driver.delete({ row: { id, path } });
            case "create": return driver.save({ path, values: { id, name: "new" }, status: "new" });
            case "link": return driver.save({ path, id, values: write.name ? { name: write.name } : {}, status: "existing" });
            case "pivot": return driver.updateRelationPivot!({ path, targetId: id, pivot: { role: write.role } });
            case "array": return driver.save({ path: "posts", id: write.post, values: { tags: write.tags }, status: "existing" });
        }
    };
    const inHook = (data: CorabaseCallContext["data"], write: LinkWrite): Promise<unknown> => {
        const nested = data.table(`posts/${write.post}/tags`);
        switch (write.door) {
            case "unlink": return nested.delete(write.tag);
            case "create": return nested.create({ id: write.tag, name: "new" });
            case "link": return nested.update(write.tag, write.name ? { name: write.name } : {});
            // Filtered out below.
            case "pivot": return Promise.reject(new Error("not a write of context.data"));
            case "array": return data.table("posts").update(write.post, { tags: write.tags });
        }
    };

    it.each([["a request's driver", 1], ["the server's own driver", 100_001], ["a hook's context.data", 200_001]])("keep the rule on %s", async (door, firstSeed) => {
        for (let seed = firstSeed; seed < firstSeed + TREES / 2; seed++) {
            const hooked = door === "a hook's context.data";
            // `context.data` has no way to edit a link's columns alone.
            const writes = linkWrites(random(seed)).filter(write => !hooked || write.door !== "pivot");
            const world: LinkWorld = { links: new Map([["1-1", null], ["1-2", null], ["2-2", null]]), tags: new Map(TAGS.map(id => [id, "old"])), done: [] };
            for (const write of writes) applyLink(write, world);

            await links.db.exec(`TRUNCATE posts, tags, post_tags, runs, cora.entity_history;
                INSERT INTO posts VALUES (1), (2); INSERT INTO tags (id, name) SELECT id, 'old' FROM generate_series(1, 4) AS id;
                INSERT INTO post_tags (post_id, tag_id) VALUES (1, 1), (1, 2), (2, 2);`);
            committed = [];
            events = [];
            deliveries.length = 0;
            const run = async (make: (write: LinkWrite) => Promise<unknown>) => {
                for (const write of writes) {
                    refuses = write.refuses;
                    await make(write).catch(() => undefined);
                }
            };
            if (hooked) {
                inRun = ({ data }) => run(write => inHook(data, write));
                await (await links.driver.withAuth(ADMIN)).save({ path: "runs", values: { id: 1 }, status: "new" });
            } else {
                const driver = door === "a request's driver" ? await links.driver.withAuth(ADMIN) : links.driver;
                await run(write => onDriver(driver, write));
            }

            const done = [...world.done].sort();
            expect({
                seed,
                links: (await links.rows("SELECT post_id, tag_id, role FROM post_tags")).map(row => `${row.post_id}-${row.tag_id} ${row.role}`).sort(),
                tags: (await links.rows("SELECT id, name FROM tags ORDER BY id")).map(row => `${row.id} ${row.name}`),
                history: (await links.rows("SELECT table_name, entity_id FROM cora.entity_history")).map(row => `${row.table_name} ${row.entity_id}`).sort(),
                committed: [...committed].sort(),
                deliveries: deliveries.map(delivery => delivery.split(" ")[1].replace(":", " ")).sort(),
                // An event of a row; the "*" ones say a list changed.
                events: events.filter(event => !event.endsWith(":*") && !event.startsWith("runs:")).map(event => event.replace(/^posts\/\d+\//, "").replace(":", " ")).sort()
            }).toEqual({
                seed,
                links: [...world.links].map(([key, role]) => `${key} ${role}`).sort(),
                tags: [...world.tags].sort(([a], [b]) => a - b).map(([id, name]) => `${id} ${name}`),
                history: done, committed: done, deliveries: done, events: done
            });
        }
    }, 60_000);
});
