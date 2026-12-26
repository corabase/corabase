import { afterEach, expect, it } from "@jest/globals";
import { MemoryOfflineStore } from "../src/offline-store";
import { networkError, restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { offlineWorld, refused } from "./support/offline-world";

afterEach(restoreNavigator);

/**
 * Two edits of one row are queued as one, and taken apart when it is refused.
 * A page read what was taken apart as if a version from before layout 2 had
 * written it, and "converted" JSON that only looks like that version's.
 */
it("an edit taken apart from a refused one keeps its JSON as it was typed", async () => {
    const world = offlineWorld();
    const block = { __type: "reference", id: "b7", label: "See also" };
    world.rows("posts").set("p1", { id: "p1", title: "old" });
    const store = new MemoryOfflineStore();
    const first = world.tab({ store, syncIntervalMs: 0 });
    await first.table("posts").find();
    setNavigatorOnLine(false);
    await first.table("posts").update("p1", { title: "bad" });
    await first.table("posts").update("p1", { block });
    setNavigatorOnLine(true);

    // Refused; the connection goes again before the parts are sent.
    world.state.fault = ({ op }) => {
        if (op !== "update") return undefined;
        world.state.fault = () => networkError();
        return refused();
    };
    await first.offline.sync();
    first.offline.dispose();
    world.state.online = true;
    world.state.fault = undefined;

    const second = world.tab({ store, syncIntervalMs: 0 });
    await second.offline.sync();
    expect(world.rows("posts").get("p1")?.block).toEqual(block);
    second.offline.dispose();
});
