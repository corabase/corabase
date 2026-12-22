import { afterEach, expect, it } from "@jest/globals";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { offlineWorld, refused } from "./support/offline-world";

afterEach(restoreNavigator);

/**
 * Edits queued together are judged one by one when the server refuses them.
 * The second was made on a screen that showed the first; refused as well, it
 * goes back to a row without either, not to the one it was typed over.
 */
it("two edits of one row refused one after the other leave neither on screen", async () => {
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "saved", note: "saved" });
    const told: unknown[] = [];
    const { offline, table } = world.tab({ syncIntervalMs: 0, onSyncError: (_, mutation) => told.push(mutation.data) });
    const posts = table("posts");
    await posts.find();
    setNavigatorOnLine(false);
    await posts.update("p1", { title: "refused first" });
    await posts.update("p1", { note: "refused second" });
    setNavigatorOnLine(true);
    world.state.fault = ({ op }) => op === "update" ? refused() : undefined;
    await offline.sync();
    expect(told).toEqual([{ title: "refused first" }, { note: "refused second" }]);

    setNavigatorOnLine(false);
    expect((await posts.find()).data).toEqual([{ id: "p1", title: "saved", note: "saved" }]);
    offline.dispose();
});
