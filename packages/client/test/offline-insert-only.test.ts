import { afterEach, beforeEach, expect, it, jest } from "@jest/globals";
import { CorabaseApiError } from "@corabase/types";
import { offlineWorld } from "./support/offline-world";
import { setNavigatorOnLine, restoreNavigator } from "./support/offline-fake-server";

/**
 * A table people may add rows to and not read, such as a contact form's. Its
 * rows are created with `returning: false`: asked for the row, the server
 * refuses the write. The queue does not say how a create was asked for, so on
 * replay the message was refused, and gone.
 */
beforeEach(() => {
    setNavigatorOnLine(true);
    jest.useFakeTimers();
});
afterEach(() => {
    jest.useRealTimers();
    restoreNavigator();
});

it.each([
    { what: "one row at a time", serialIds: false, many: false, replayBatchSize: 1 },
    { what: "one row at a time in a numbered table", serialIds: true, many: false, replayBatchSize: 1 },
    { what: "a batch", serialIds: false, many: true, replayBatchSize: 1 },
    { what: "a batch in a numbered table", serialIds: true, many: true, replayBatchSize: 1 },
    { what: "two creates replayed as one batch", serialIds: false, many: false, replayBatchSize: 10 }
])("what was queued for it is stored: $what", async ({ serialIds, many, replayBatchSize }) => {
    const world = offlineWorld({ insertOnly: ["feedback"], serialIds });
    const told: unknown[] = [];
    const { offline, table } = world.tab({ replayBatchSize, onSyncError: (error) => { told.push(error); } });
    const feedback = table("feedback");
    setNavigatorOnLine(false);
    if (many) await feedback.createMany([{ body: "One" }, { body: "Two" }], { returning: false });
    else for (const body of ["One", "Two"]) await feedback.create({ body }, undefined, { returning: false });

    setNavigatorOnLine(true);
    await offline.sync();
    expect([...world.rows("feedback").values()].map(({ body }) => body)).toEqual(["One", "Two"]);
    expect(told).toEqual([]);
    expect(await offline.api.pending()).toEqual([]);
    // Not theirs to read, so once sent it is not on this device either.
    setNavigatorOnLine(false);
    expect((await feedback.find().catch(() => ({ data: [] }))).data).toEqual([]);
    offline.dispose();
});

it("is stored once when the answer is lost", async () => {
    const world = offlineWorld({ insertOnly: ["feedback"] });
    const { offline, table } = world.tab({ syncIntervalMs: 0 });
    setNavigatorOnLine(false);
    await table("feedback").create({ body: "One" }, undefined, { returning: false });
    setNavigatorOnLine(true);
    // The first attempt is the refused one; the second is stored, and nobody hears of it.
    let creates = 0;
    world.state.fault = ({ op }) => op === "create" && ++creates === 2 ? "lost" : undefined;
    await offline.sync();
    await jest.advanceTimersByTimeAsync(60_000);
    await offline.sync();
    expect(world.rows("feedback").size).toBe(1);
    expect(world.applied).toHaveLength(1);
    expect(await offline.api.pending()).toEqual([]);
    offline.dispose();
});

it("a create that is refused either way is still reported, once, with the server's answer", async () => {
    const world = offlineWorld();
    const told: { error: Error; data: unknown }[] = [];
    const { offline, table } = world.tab({ onSyncError: (error, { data }) => { told.push({ error, data }); } });
    setNavigatorOnLine(false);
    await table("posts").create({ title: "Forged" }, "p1");
    world.state.fault = () => new CorabaseApiError("new row violates row-level security policy", { status: 403, code: "WRITE_DENIED" });
    setNavigatorOnLine(true);
    await offline.sync();
    expect(told).toEqual([{ error: expect.objectContaining({ code: "WRITE_DENIED" }), data: { id: "p1", title: "Forged" } }]);
    expect(world.applied).toEqual([]);
    offline.dispose();
});
