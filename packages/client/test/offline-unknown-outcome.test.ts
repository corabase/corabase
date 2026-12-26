/**
 * An online write the server cannot say the outcome of is the app's to send
 * again, under the key the error names. That has to be one write, whether the
 * second call reaches the server or has to be queued first.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { CorabaseApiError, type WriteOptions } from "@corabase/types";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

type World = ReturnType<typeof offlineWorld>;
type Posts = ReturnType<ReturnType<World["tab"]>["table"]>;

const titled = (world: World, title: string) => [...world.rows("posts").values()].filter((row) => row.title === title);

/** Each way to write, and what it leaves when it is done once. */
const WRITES: [string, (posts: Posts, options?: WriteOptions) => Promise<unknown>, (world: World) => void][] = [
    ["create", (posts, options) => posts.create({ title: "new" }, undefined, options), (world) => expect(titled(world, "new")).toHaveLength(1)],
    ["createMany", (posts, options) => posts.createMany([{ title: "new" }, { title: "new" }], options), (world) => expect(titled(world, "new")).toHaveLength(2)],
    ["upsert", (posts, options) => posts.upsert({ id: 1, title: "new" }, options), (world) => expect(titled(world, "new")).toHaveLength(1)],
    ["update", (posts, options) => posts.update(1, { title: "new" }, options), (world) => expect(titled(world, "new")).toHaveLength(1)],
    ["updateMany", (posts, options) => posts.updateMany([{ id: 1, data: { title: "new" } }], options), (world) => expect(titled(world, "new")).toHaveLength(1)],
    ["delete", (posts, options) => posts.delete(1, options), (world) => expect(world.rows("posts").has("1")).toBe(false)],
    ["deleteMany", (posts, options) => posts.deleteMany([1], options), (world) => expect(world.rows("posts").has("1")).toBe(false)]
];

describe.each(WRITES)("%s, sent again under the key of a 504 WRITE_OUTCOME_UNKNOWN", (_name, write, done) => {
    afterEach(restoreNavigator);

    async function failed() {
        const world = offlineWorld({ serialIds: true });
        world.rows("posts").set("1", { id: 1, title: "old" });
        const told: string[] = [];
        const { offline, table } = world.tab({ syncIntervalMs: 0, onSyncError: (error) => told.push(error.message) });
        await table("posts").find();
        world.state.fault = (request) => request.op.startsWith("find") ? undefined : {
            applied: new CorabaseApiError("Unknown", { status: 504, code: "WRITE_OUTCOME_UNKNOWN", details: { idempotencyKey: request.key } })
        };
        const error = await write(table("posts")).then(() => undefined, (error: CorabaseApiError) => error);
        world.state.fault = undefined;
        expect(error?.code).toBe("WRITE_OUTCOME_UNKNOWN");
        const { idempotencyKey } = error?.details as { idempotencyKey: string };
        expect(typeof idempotencyKey).toBe("string");
        done(world);
        // The effect of the first attempt is what a second one would show on.
        const sent = () => world.requests.filter((request) => !request.op.startsWith("find")).map((request) => request.key);
        return { world, told, offline, table, idempotencyKey, sent };
    }

    it("at once", async () => {
        const { world, told, offline, table, idempotencyKey } = await failed();
        await write(table("posts"), { idempotencyKey });
        done(world);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("offline, and replayed later", async () => {
        const { world, told, offline, table, idempotencyKey, sent } = await failed();
        setNavigatorOnLine(false);
        await write(table("posts"), { idempotencyKey });
        setNavigatorOnLine(true);
        await offline.sync();
        done(world);
        expect(new Set(sent())).toEqual(new Set([idempotencyKey]));
        expect(told).toEqual([]);
        expect(await offline.api.pending()).toEqual([]);
        offline.dispose();
    });
});
