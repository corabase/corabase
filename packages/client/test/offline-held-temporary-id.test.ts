/**
 * A temporary id the app still holds once the server has given the row its own:
 * a page that is open on the row, a form with the row in it, a list of the rows
 * that name it. Asked for under it, the server knows no such row.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { restoreNavigator, setNavigatorOnLine, type Row } from "./support/offline-fake-server";
import { busy, connectTabs, offlineWorld } from "./support/offline-world";

type World = ReturnType<typeof offlineWorld>;
type Tab = ReturnType<World["tab"]>;
const pass = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

let disconnect: () => void;
beforeEach(() => { disconnect = connectTabs(); });
afterEach(() => { disconnect(); restoreNavigator(); });

/** An author and a post of theirs, made offline and then sent by the first tab. */
async function numbered(read: boolean, opened: (open: () => Tab) => Promise<void> = async () => {}) {
    const world = offlineWorld({ serialIds: true, references: { posts: { author_id: "authors" } } });
    world.rows("authors").set("900", { id: 900, name: "first" });
    world.rows("posts").set("901", { id: 901, title: "first" });
    const told: string[] = [];
    const open = (store?: Tab["store"]) => world.tab({ store, crossTab: true, syncIntervalMs: 0, onSyncError: (error) => told.push(error.message) });
    const tab = open();
    if (read) for (const name of ["authors", "posts"]) await tab.table(name).find();
    await opened(() => open(tab.store));
    setNavigatorOnLine(false);
    const author = (await tab.table("authors").create({ name: "Ada" })).id as number;
    await tab.table("posts").create({ title: "by Ada", author_id: author });
    await pass();
    return {
        world, told, tab, author, open,
        send: async () => {
            setNavigatorOnLine(true);
            await tab.offline.sync();
            await pass();
            expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "Ada" });
        }
    };
}

const titled = (world: World, title: string) => [...world.rows("posts").values()].find((row) => row.title === title);

const uses: [string, (tab: Tab, author: number, world: World) => Promise<void>][] = [
    ["reads the row", async (tab, author) => {
        expect(await tab.table("authors").findById(author)).toEqual({ id: 1, name: "Ada" });
        expect((await tab.table("posts").find({ where: { author_id: ["==", author] } })).data).toMatchObject([{ title: "by Ada", author_id: 1 }]);
    }],
    ["edits the row, with the whole of it in the form", async (tab, author, world) => {
        expect(await tab.table("authors").update(author, { id: author, name: "Ada L." })).toEqual({ id: 1, name: "Ada L." });
        expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "Ada L." });
        await tab.table("authors").updateMany([{ id: author, data: { name: "Ada Lovelace" } }]);
        expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "Ada Lovelace" });
    }],
    ["edits the row offline again", async (tab, author, world) => {
        setNavigatorOnLine(false);
        await tab.table("authors").update(author, { name: "Ada L." });
        expect(await tab.table("authors").findById(author)).toEqual({ id: 1, name: "Ada L." });
        setNavigatorOnLine(true);
        await tab.offline.sync();
        expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "Ada L." });
    }],
    ["names the row in another, as text too", async (tab, author, world) => {
        await tab.table("posts").create({ title: "second", author_id: author, tags: [{ by: String(author) }] });
        expect(titled(world, "second")).toMatchObject({ author_id: 1, tags: [{ by: 1 }] });
        await tab.table("posts").createMany([{ title: "third", author_id: author }]);
        await tab.table("posts").update(901, { author_id: author });
        expect(titled(world, "third")).toMatchObject({ author_id: 1 });
        expect(world.rows("posts").get("901")).toMatchObject({ author_id: 1 });
    }],
    ["deletes the row", async (tab, author, world) => {
        await tab.table("authors").delete(author);
        expect(world.rows("authors").has("1")).toBe(false);
    }],
    ["deletes it with others", async (tab, author, world) => {
        await tab.table("authors").deleteMany([author, 900]);
        expect(world.rows("authors").size).toBe(0);
    }]
];

describe.each([["a number", true], ["a UUID", false]])("under a temporary id that was %s", (_name, read) => {
    it.each(uses)("the app %s", async (_use, use) => {
        const { world, told, tab, author, send } = await numbered(read);
        await send();
        await use(tab, author, world);
        expect(told).toEqual([]);
        tab.offline.dispose();
    });

    it.each(uses)("the app, loaded again, %s", async (_use, use) => {
        const { world, told, tab, author, open, send } = await numbered(read);
        await send();
        tab.offline.dispose();
        const again = open(tab.store);
        await use(again, author, world);
        expect(told).toEqual([]);
        again.offline.dispose();
    });

    it.each(uses)("another tab %s", async (_use, use) => {
        const { world, told, tab, author, open, send } = await numbered(read);
        const other = open(tab.store);
        for (const name of ["authors", "posts"]) await other.table(name).find().catch(() => undefined);
        await send();
        await use(other, author, world);
        expect(told).toEqual([]);
        for (const { offline } of [tab, other]) offline.dispose();
    });

    it.each(["this tab", "another tab"])("what is open on it in %s stays open", async (where) => {
        const shown: (string | undefined)[] = [];
        const listed: string[][] = [];
        const failed: Error[] = [];
        const { world, tab, author, open, send } = await numbered(read);
        const viewer = where === "this tab" ? tab : open(tab.store);
        viewer.table("authors").observeById(author, (row) => shown.push(row && `${String(row.id)} ${String(row.name)}`), (error) => failed.push(error));
        viewer.table("posts").observe({ where: { author_id: ["==", author] } }, ({ data }) => listed.push(data.map((row) => String(row.title))), (error) => failed.push(error));
        await pass();
        expect(shown).toEqual([`${author} Ada`]);
        await send();
        await pass(20);
        expect(shown.at(-1)).toBe("1 Ada");
        expect(shown).not.toContain(undefined);
        expect(listed.at(-1)).toEqual(["by Ada"]);
        // And hears of what others do to it.
        world.rows("authors").set("1", { id: 1, name: "Ada, by a colleague" });
        await viewer.table("authors").find();
        expect(shown.at(-1)).toBe("1 Ada, by a colleague");
        expect(failed).toEqual([]);
        for (const { offline } of new Set([tab, viewer])) offline.dispose();
    });

    it.each(["this tab", "another tab"])("the server is asked by %s to tell of changes once it knows the row", async (where) => {
        const listening: string[] = [];
        const closed: string[] = [];
        const { world, tab, author, open, send } = await numbered(read);
        const viewer = where === "this tab" ? tab : open(tab.store);
        const note = (asked: unknown) => {
            listening.push(JSON.stringify(asked));
            return () => closed.push(JSON.stringify(asked));
        };
        const live = viewer.offline.wrap<Row>("authors", {
            ...world.client("authors"), listenById: (id: string | number) => note(id), listen: (params: unknown) => note(params)
        });
        const named = { where: { id: ["==", author] as ["==", number] } };
        const stops = [
            live.observeById(author, () => {}), live.observe(named, () => {}),
            live.listenById?.(author, () => {}), live.listen?.(named, () => {})
        ];
        await pass();
        expect(listening).toEqual([]);
        await send();
        const now = JSON.stringify({ where: { id: ["==", 1] } });
        expect(listening).toEqual(["1", now, "1", now]);
        for (const stop of stops) stop?.();
        expect(closed.slice(-4)).toEqual(listening);
        for (const { offline } of new Set([tab, viewer])) offline.dispose();
    });

    it.each([
        ["upsert", (tab: Tab, id: number) => tab.table("authors").upsert({ id, name: "last" })],
        ["createMany", (tab: Tab, id: number) => tab.table("authors").createMany([{ id, name: "last" }], { upsert: true })]
    ] as const)("its %s waits for the edit of the row that is still queued", async (_kind, write) => {
        const { world, tab, author, send } = await numbered(true);
        await send();
        setNavigatorOnLine(false);
        await tab.table("authors").update(author, { name: "earlier" });
        world.state.fault = ({ op }) => op === "update" ? busy(503) : undefined;
        setNavigatorOnLine(true);
        await tab.offline.sync();
        await write(tab, author);
        world.state.fault = undefined;
        await tab.offline.sync();
        expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "last" });
    });

    it("another tab, which was not told of the row yet, edits it", async () => {
        const silent = jest.spyOn(BroadcastChannel.prototype, "postMessage").mockImplementation(() => {});
        let other: Tab | undefined;
        const { world, told, tab, author, send } = await numbered(read, async (open) => {
            other = open();
            await other.table("authors").find();
        });
        await send();
        expect(await other?.table("authors").update(author, { name: "Ada L." })).toEqual({ id: 1, name: "Ada L." });
        await other?.table("authors").updateMany([{ id: author, data: { name: "Ada Lovelace" } }]);
        expect(world.rows("authors").get("1")).toEqual({ id: 1, name: "Ada Lovelace" });
        await other?.table("authors").delete(author);
        expect(world.rows("authors").has("1")).toBe(false);
        expect(told).toEqual([]);
        silent.mockRestore();
        for (const { offline } of [tab, ...(other ? [other] : [])]) offline.dispose();
    });

    it("the server is not asked about a row before it has it", async () => {
        const { tab, author, world } = await numbered(read);
        setNavigatorOnLine(true);
        world.state.fault = ({ op }) => op === "create" ? new Error("not yet") : undefined;
        expect(await tab.table("authors").findById(author)).toMatchObject({ name: "Ada" });
        expect((await tab.table("posts").find({ where: { author_id: ["==", author] } })).data).toMatchObject([{ title: "by Ada" }]);
        tab.offline.dispose();
    });
});
