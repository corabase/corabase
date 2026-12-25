import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import type { FindParams, FindResult } from "@corabase/types";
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

it("a row another tab created leaves the list when it was deleted before this tab heard of it", async () => {
    const world = offlineWorld();
    world.rows("posts").set("p1", { id: "p1", title: "One" });
    const store = new MemoryOfflineStore();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true }));
    const inner = world.client("posts");
    // Realtime answers at once, and then only when told to here.
    let say: ((page: FindResult<Row>) => void) | undefined;
    const posts = mine.offline.wrap<Row>("posts", { ...inner, listen: (_params, onUpdate) => { say = onUpdate; return () => undefined; } });
    const seen: LiveResult<Row>[] = [];
    posts.observe!(undefined, (result) => { seen.push(result); });
    await other.table("posts").find();
    await jest.advanceTimersByTimeAsync(100);
    world.state.online = false;
    void other.table("posts").create({ title: "Two" }, "p2");
    await jest.advanceTimersByTimeAsync(100);
    void other.table("posts").update("p1", { title: "Edited" });
    await jest.advanceTimersByTimeAsync(100);
    world.state.answerGate = async ({ op }) => {
        if (op !== "update") return;
        // A colleague deletes the one created, and realtime says so before this tab is told of either.
        world.rows("posts").delete("p2");
        say!(await inner.find());
        await new Promise((resolve) => setTimeout(resolve, 50));
    };
    world.state.online = true;
    void other.offline.sync();
    await seconds(10);
    expect(seen.at(-1)?.data.map((row) => row.id)).toEqual(["p1"]);
    mine.offline.dispose();
    other.offline.dispose();
});

it("a row does not go back to what it was when the other tab's answer comes late", async () => {
    const world = offlineWorld();
    const store = new MemoryOfflineStore();
    const tabs = [0, 1].map(() => world.tab({ store, crossTab: true }));
    const shown = tabs.map(({ table }) => {
        const titles: unknown[] = [];
        table("posts").observe!(undefined, ({ data }) => { titles.push(data[0]?.title); });
        return titles;
    });
    await seconds(1);
    world.state.online = false;
    void tabs[0].table("posts").create({ title: "Draft" }, "p1");
    await seconds(1);
    let sent = 0;
    world.state.answerGate = ({ op }) => op === "create" ? new Promise((resolve) => setTimeout(resolve, ++sent === 2 ? 1_000 : 50)) : undefined;
    // Sent by itself, for the create may have reached the server.
    void tabs[0].table("posts").update("p1", { title: "Final" });
    await seconds(1);
    world.state.online = true;
    for (const titles of shown) titles.length = 0;
    void tabs[0].offline.sync();
    await jest.advanceTimersByTimeAsync(10);
    void tabs[1].offline.sync();
    await seconds(10);
    expect(sent).toBe(2);
    expect(world.rows("posts").get("p1")).toEqual({ id: "p1", title: "Final" });
    expect(shown.map((titles) => titles.filter((title) => title !== "Final"))).toEqual([[], []]);
    for (const { offline } of tabs) offline.dispose();
});

it("a row that a read had counted before this tab heard of it counts once", async () => {
    const world = offlineWorld();
    for (const n of [1, 2, 3]) world.rows("posts").set(`p${n}`, { id: `p${n}`, n });
    const store = new MemoryOfflineStore();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true }));
    const inner = world.client("posts");
    const page: FindParams<Row> = { limit: 2, orderBy: ["n", "asc"] };
    let say: ((page: FindResult<Row>) => void) | undefined;
    const posts = mine.offline.wrap<Row>("posts", { ...inner, listen: (_params, onUpdate) => { say = onUpdate; return () => undefined; } });
    const seen: LiveResult<Row>[] = [];
    posts.observe!(page, (result) => { seen.push(result); });
    await seconds(1);
    const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
    world.state.answerGate = async ({ op }) => {
        if (op === "find") return wait(200);
        if (op !== "create") return;
        // It is on a later page: realtime and the read say so in the total alone.
        say!({ data: [{ id: "p1", n: 1 }, { id: "p2", n: 2 }], meta: { total: 4, limit: 2, offset: 0, hasMore: true } });
        await wait(50);
        void posts.find(page);
        await wait(50);
    };
    void other.table("posts").create({ n: 9 }, "p9");
    await seconds(10);
    expect(seen.at(-1)?.meta.total).toBe(4);
    mine.offline.dispose();
    other.offline.dispose();
});

it("a row another tab created leaves a full page once it is gone, where it ties with the last row", async () => {
    const world = offlineWorld();
    for (const n of [1, 2]) world.rows("posts").set(`p${n}`, { id: `p${n}`, n });
    const store = new MemoryOfflineStore();
    const [mine, other] = [0, 1].map(() => world.tab({ store, crossTab: true }));
    let say: ((page: FindResult<Row>) => void) | undefined;
    const posts = mine.offline.wrap<Row>("posts", { ...world.client("posts"), listen: (_params, onUpdate) => { say = onUpdate; return () => undefined; } });
    const seen: LiveResult<Row>[] = [];
    posts.observe!({ limit: 2, orderBy: ["n", "asc"] }, (result) => { seen.push(result); });
    await seconds(1);
    const frame = () => say!({ data: [{ id: "p1", n: 1 }, { id: "p2", n: 2 }], meta: { total: 3, limit: 2, offset: 0, hasMore: true } });
    world.state.answerGate = async ({ op }) => {
        if (op !== "create") return;
        // Deleted by somebody else at once, while a third row came to be on the next page.
        world.rows("posts").delete("p9");
        world.rows("posts").set("p3", { id: "p3", n: 3 });
        frame();
        await new Promise((resolve) => setTimeout(resolve, 50));
    };
    void other.table("posts").create({ n: 2 }, "p9");
    await seconds(1);
    // Nothing new, so this calls off the read that was to settle it.
    frame();
    await seconds(10);
    expect(seen.at(-1)?.data.map((row) => row.id)).toEqual(["p1", "p2"]);
    expect(seen.at(-1)?.meta.total).toBe(3);
    mine.offline.dispose();
    other.offline.dispose();
});
