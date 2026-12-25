import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { FindParams } from "@corabase/types";
import { connectTabs, offlineWorld } from "./support/offline-world";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { MemoryOfflineStore } from "../src/offline-store";
import type { LiveResult } from "../src/offline";

/** A live list in one tab, and what another tab has done to its rows. */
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

/** In steps, for a tab that has much to await and no timer of its own. */
const seconds = async (n: number) => { for (let i = 0; i < n * 10; i++) await jest.advanceTimersByTimeAsync(100); };

/** Two tabs that both send the queue: without Web Locks (a page without https) nothing stops them for certain. */
it("a created row counts once when both tabs sent it and were answered one after the other", async () => {
    const world = offlineWorld();
    for (const n of [1, 2, 3]) world.rows("posts").set(`p${n}`, { id: `p${n}`, n });
    const store = new MemoryOfflineStore();
    const tabs = [0, 1].map(() => world.tab({ store, crossTab: true }));
    const page: FindParams<Row> = { limit: 2, orderBy: ["n", "asc"] };
    const shown = tabs.map(({ table }) => {
        const seen: LiveResult<Row>[] = [];
        table("posts").observe!(page, (result) => { seen.push(result); });
        return seen;
    });
    await jest.advanceTimersByTimeAsync(100);
    world.state.online = false;
    await tabs[0].table("posts").create({ n: 9 }, "p9");
    await jest.advanceTimersByTimeAsync(100);
    let sent = 0;
    world.state.answerGate = ({ op }) => op === "create" && ++sent === 2 ? new Promise((resolve) => setTimeout(resolve, 1_000)) : undefined;
    world.state.online = true;
    void tabs.map(({ offline }) => offline.sync());
    await seconds(10);
    expect(sent).toBe(2);
    expect(shown.map((seen) => [...new Set(seen.map(({ meta }) => meta.total))])).toEqual([[3, 4], [3, 4]]);
    for (const { offline } of tabs) offline.dispose();
});
