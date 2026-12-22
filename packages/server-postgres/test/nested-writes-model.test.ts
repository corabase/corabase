/**
 * Random trees of nested saves and deletes, with hooks that throw and hooks
 * that catch, against a model of one rule: a write that fails takes with it
 * everything done inside it, and nothing else.
 *
 * Rows, history, `afterCommit` calls, webhook deliveries and realtime events
 * are compared, on a request's driver and on the server's own. Seeded: a
 * failure names its seed.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineTable, type CorabaseCallContext, type DataDriver } from "@corabase/types";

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
