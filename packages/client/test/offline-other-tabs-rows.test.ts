import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { MemoryOfflineStore } from "../src/offline-store";
import { setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";

/** A queue is often sent by a tab that never opened the table it is for. */
describe("a write made in one tab and sent by another that never read the table", () => {
    let disconnect: () => void;
    beforeEach(() => { disconnect = connectTabs(); });
    afterEach(() => { disconnect(); restoreNavigator(); });
    const tick = () => new Promise((resolve) => setTimeout(resolve, 5));

    async function sentElsewhere(world: ReturnType<typeof offlineWorld>) {
        const store = new MemoryOfflineStore();
        const writer = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        setNavigatorOnLine(false);
        await writer.table("posts").create({ title: "mine" });
        await tick();
        writer.offline.dispose();

        setNavigatorOnLine(true);
        const sender = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        await sender.offline.sync();
        await tick();
        sender.offline.dispose();

        setNavigatorOnLine(false);
        const reader = world.tab({ store, crossTab: true, syncIntervalMs: 0 });
        return reader.table("posts").find().then(({ data }) => data, () => []);
    }

    it("leaves one row, under the id the server gave it", async () => {
        expect(await sentElsewhere(offlineWorld({ serialIds: true }))).toEqual([{ id: 1, title: "mine" }]);
    });

    it("leaves no row when the server refused it", async () => {
        const world = offlineWorld();
        world.state.fault = () => refused();
        expect(await sentElsewhere(world)).toEqual([]);
    });
});
