import { afterEach, expect, it } from "@jest/globals";
import { offlineWorld } from "./support/offline-world";
import { OfflineManager } from "../src/offline";

const before = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
afterEach(() => {
    if (before) Object.defineProperty(globalThis, "indexedDB", before);
    else Reflect.deleteProperty(globalThis, "indexedDB");
});

/** With site data blocked, some browsers refuse as soon as `indexedDB` is read. */
it("a browser that refuses its database leaves an app that works, with its queue in memory", async () => {
    Object.defineProperty(globalThis, "indexedDB", {
        configurable: true,
        get() { throw new DOMException("The operation is insecure.", "SecurityError"); }
    });
    const world = offlineWorld();
    const offline = new OfflineManager({ syncIntervalMs: 0 }, world.client);
    const posts = offline.wrap("posts", world.client("posts"));
    world.state.online = false;
    await posts.create({ title: "typed" });
    expect(offline.api.status()).toMatchObject({ pending: 1 });
    world.state.online = true;
    await offline.sync();
    expect(world.rows("posts").size).toBe(1);
    offline.dispose();
});
