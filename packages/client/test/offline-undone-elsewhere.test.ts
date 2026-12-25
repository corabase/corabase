import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { connectTabs, offlineWorld, refused } from "./support/offline-world";
import { restoreNavigator, setNavigatorOnLine } from "./support/offline-fake-server";
import { MemoryOfflineStore } from "../src/offline-store";

/** A row created offline in one tab, open on its own in another, that comes to nothing. */
let disconnect: () => void;
beforeEach(() => {
    setNavigatorOnLine(true);
    jest.useFakeTimers();
    disconnect = connectTabs();
});
afterEach(() => {
    disconnect();
    jest.useRealTimers();
    restoreNavigator();
});

it.each([
    ["refused", false], ["refused", true], ["deleted again", false], ["deleted again", true]
])("a row %s in another tab leaves the page it is open on (numbered rows: %s)", async (how, serialIds) => {
    const world = offlineWorld({ serialIds });
    world.rows("posts").set("1", { id: 1, title: "One" });
    const store = new MemoryOfflineStore();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true }));
    await mine.table("posts").find();
    other.table("posts").observe!(undefined, () => undefined);
    await jest.advanceTimersByTimeAsync(100);
    setNavigatorOnLine(false);
    world.state.online = false;
    const { id } = await mine.table("posts").create({ bad: 1 }) as { id: string | number };
    await jest.advanceTimersByTimeAsync(100);
    const seen: unknown[] = [];
    other.table("posts").observeById!(id, (row) => seen.push(row?.id));
    await jest.advanceTimersByTimeAsync(100);
    expect(seen.at(-1)).toBe(id);

    if (how === "refused") {
        world.state.fault = ({ data }) => (JSON.stringify(data ?? null).includes("bad") ? refused() : undefined);
        world.state.online = true;
        setNavigatorOnLine(true);
        await mine.offline.sync();
        world.state.online = false;
    } else await mine.table("posts").delete(id);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(seen.at(-1)).toBeUndefined();
    mine.offline.dispose();
    other.offline.dispose();
});
