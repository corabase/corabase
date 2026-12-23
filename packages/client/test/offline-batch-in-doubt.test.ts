import { describe, expect, it } from "@jest/globals";
import { busy, inProgress, offlineWorld, type Fault } from "./support/offline-world";

/**
 * Creates sent as one request, whose answer does not say whether it was
 * carried out. Sent again one by one under keys of their own, on a table that
 * numbers its rows itself, each was a second row.
 */
describe("a batch of queued creates whose answer says nothing about them", () => {
    async function queued(fault: (attempt: number) => Fault) {
        const world = offlineWorld({ serialIds: true });
        const told: Error[] = [];
        const { offline, table } = world.tab({ replayBatchSize: 10, syncIntervalMs: 0, onSyncError: (error) => told.push(error) });
        const posts = table("posts");
        world.state.online = false;
        // The first is attempted, and fails; from then on the tab knows it is offline.
        await posts.create({ title: "sent" });
        await offline.api.clear();
        const { onLine } = navigator;
        Object.defineProperty(navigator, "onLine", { value: false, configurable: true });
        for (const title of ["a", "b", "c"]) await posts.create({ title });
        Object.defineProperty(navigator, "onLine", { value: onLine, configurable: true });
        world.state.online = true;
        let attempt = 0;
        // Refused first, over the temporary ids: the table was never read here.
        world.state.fault = ({ op, data }) => op === "createMany" && !JSON.stringify(data).includes("\"id\"") ? fault(++attempt) : undefined;
        const titles = () => [...world.rows("posts").values()].map((row) => row.title);
        return { world, told, offline, titles };
    }

    it.each<[string, Fault]>([
        ["a proxy gave up waiting for the server", { applied: busy(504) }],
        ["a proxy lost the server", { applied: busy(502) }],
        ["the server is still at it", inProgress()]
    ])("is sent again as it was when %s", async (_name, fault) => {
        const { world, told, offline, titles } = await queued((attempt) => attempt === 1 ? fault : undefined);
        await offline.sync();
        await offline.sync();
        expect(titles()).toEqual(["a", "b", "c"]);
        const sent = world.requests.filter((request) => request.op !== "find" && request.table === "posts").slice(-4);
        expect(sent.map(({ op }) => op)).toEqual(Array(4).fill("createMany"));
        expect(sent.slice(2)).toEqual(sent.slice(0, 2));
        expect(await offline.api.pending()).toEqual([]);
        expect(told).toEqual([]);
        offline.dispose();
    });

    it("goes one by one when that never ends", async () => {
        const { world, told, offline, titles } = await queued(() => busy(504));
        const { fault } = world.state;
        // The first of them is unlucky once more on its own, which is not its last chance.
        let alone = 0;
        world.state.fault = (request) => request.op === "create" && ++alone === 1 ? busy(503) : fault?.(request);
        for (let i = 0; i < 4; i++) await offline.sync();
        expect(titles()).toEqual([]);
        const batches = () => world.writes().filter((line) => line.startsWith("createMany") && !line.includes("\"id\"")).length;
        expect(batches()).toBe(4);
        await offline.sync();
        expect(batches()).toBe(5);
        expect(alone).toBe(1);
        expect(await offline.api.pending()).toHaveLength(3);
        world.state.fault = undefined;
        await offline.sync();
        expect(titles()).toEqual(["a", "b", "c"]);
        expect(told).toEqual([]);
        offline.dispose();
    });
});
