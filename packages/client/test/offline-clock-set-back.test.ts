import { afterEach, expect, it, jest } from "@jest/globals";
import { OfflineManager } from "../src/offline";
import { MemoryOfflineStore } from "../src/offline-store";
import { fakeServer, frame, manager, restoreNavigator, setNavigatorOnLine, settle, type Row } from "./support/offline-fake-server";

afterEach(() => {
    jest.restoreAllMocks();
    restoreNavigator();
});

/**
 * People set the clock of a device by hand, and a laptop with a flat battery
 * comes back with one that is wrong until it is online. What the server says
 * is put in order by that clock.
 */
function onADevice() {
    let now = 1_800_000_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
    return { pass: (ms: number) => { now += ms; } };
}

it("a row deleted elsewhere leaves a live list after the device's clock was set back", async () => {
    const clock = onADevice();
    const server = fakeServer();
    server.rows.set("p1", { id: "p1", title: "one" });
    const { posts } = manager(server);
    const shown: string[][] = [];
    posts.listen!(undefined, ({ data }: { data: Row[] }) => { shown.push(data.map((row) => String(row.id))); }, () => undefined);
    await posts.find();

    clock.pass(-3_600_000);
    await posts.create({ title: "mine" }, "p2");
    clock.pass(60_000);
    server.listeners[0](frame([{ id: "p1", title: "one" }]));
    await settle();
    expect(shown.at(-1)).toEqual(["p1"]);
});

it("what was read last is not the first to be evicted after the device's clock was set back", async () => {
    const clock = onADevice();
    const server = fakeServer();
    for (const id of ["p1", "p2", "p3", "p4"]) server.rows.set(id, { id, title: id });
    const offline = new OfflineManager({ store: new MemoryOfflineStore(), syncIntervalMs: 0, maxCachedRowsPerTable: 2 }, () => server.client);
    const posts = offline.wrap("posts", server.client);
    await posts.findById("p1");
    clock.pass(1_000);
    await posts.findById("p2");
    clock.pass(-3_600_000);
    await posts.findById("p3");
    clock.pass(1_000);
    await posts.findById("p4");
    setNavigatorOnLine(false);
    expect(await posts.findById("p3")).toMatchObject({ title: "p3" });
});
