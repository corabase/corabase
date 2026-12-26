import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { offlineWorld } from "./support/offline-world";
import { OfflineManager } from "../src/offline";

const before = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
let warned: jest.SpiedFunction<typeof console.warn>;
beforeEach(() => { warned = jest.spyOn(console, "warn").mockImplementation(() => undefined); });
afterEach(() => {
    warned.mockRestore();
    if (before) Object.defineProperty(globalThis, "indexedDB", before);
    else Reflect.deleteProperty(globalThis, "indexedDB");
});

/** With site data blocked, some browsers refuse as soon as `indexedDB` is read. */
it.each<[string, () => unknown]>([
    ["refuses", () => { throw new DOMException("The operation is insecure.", "SecurityError"); }],
    ["has none of", () => null]
])("a browser that %s its database leaves an app that works, with its queue in memory", async (_, get) => {
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, get });
    const world = offlineWorld();
    const offline = new OfflineManager({ syncIntervalMs: 0 }, world.client);
    const posts = offline.wrap("posts", world.client("posts"));
    world.state.online = false;
    await posts.create({ title: "typed" });
    expect(offline.api.status()).toMatchObject({ pending: 1 });
    expect(warned.mock.calls).toEqual([[expect.stringMatching(/blocks site data.*in memory only/)]]);
    world.state.online = true;
    await offline.sync();
    expect(world.rows("posts").size).toBe(1);
    offline.dispose();
});

/** WebKit has opened no database at all until the page was loaded again, and every call of the app waited for it. */
it("a browser that never answers leaves an app that works, once it has waited long enough", async () => {
    jest.useFakeTimers();
    const opening: { onsuccess?: () => void; result?: { close: () => void } } = {};
    Object.defineProperty(globalThis, "indexedDB", { configurable: true, value: { open: () => opening } });
    try {
        const world = offlineWorld();
        const offline = new OfflineManager({ syncIntervalMs: 0 }, world.client);
        const posts = offline.wrap("posts", world.client("posts"));
        world.state.online = false;
        let saved = false;
        const created = posts.create({ title: "typed" }).then(() => { saved = true; });
        await jest.advanceTimersByTimeAsync(4_000);
        expect(saved).toBe(false);
        await jest.advanceTimersByTimeAsync(1_100);
        await created;
        expect(offline.api.status()).toMatchObject({ pending: 1 });
        expect(warned.mock.calls).toEqual([[expect.stringMatching(/does not open.*in memory only|does not open.*memory only/s)]]);

        // Answered after all: let go of, or it would hold up another tab's upgrade.
        const close = jest.fn();
        opening.result = { close };
        opening.onsuccess?.();
        expect(close).toHaveBeenCalledTimes(1);
        world.state.online = true;
        await offline.sync();
        expect(world.rows("posts").size).toBe(1);
        offline.dispose();
    } finally {
        jest.useRealTimers();
    }
});
