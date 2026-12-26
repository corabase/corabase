import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import type { FindParams } from "@corabase/types";
import { fakeServer, manager, restoreNavigator, setNavigatorOnLine, settle } from "./support/offline-fake-server";
import { offlineWorld } from "./support/offline-world";

/**
 * The total of a list, with writes made here since the server gave it. A row
 * that is on another page moves it as one on this page does; `count()` of the
 * same filter has always said so.
 */
describe("the total of a cached list follows a write to a row that is not on its page", () => {
    afterEach(restoreNavigator);

    const first: FindParams = { limit: 5, orderBy: ["id", "asc"] };
    const views = {
        "the first page": first,
        "the second page": { ...first, offset: 5 },
        "a filtered page": { ...first, where: { open: ["==", true] } },
        "a page of some columns": { ...first, fields: ["title"], where: { open: ["==", true] } }
    } satisfies Record<string, FindParams>;

    let world: ReturnType<typeof offlineWorld>;
    let tab: ReturnType<ReturnType<typeof offlineWorld>["tab"]>;
    beforeEach(async () => {
        world = offlineWorld();
        for (let i = 10; i < 30; i++) world.rows("posts").set(`p${i}`, { id: `p${i}`, title: `t${i}`, open: i !== 29 });
        tab = world.tab({ crossTab: false, syncIntervalMs: 0 });
        await tab.table("posts").find({ limit: 100 });
        for (const view of Object.values(views)) {
            await tab.table("posts").find(view);
            await tab.table("posts").count({ where: view.where });
        }
        world.state.online = false;
    });
    afterEach(() => tab.offline.dispose());

    const posts = () => tab.table("posts");
    const totals = async () => {
        const said: Record<string, number | undefined> = {};
        for (const [name, view] of Object.entries(views)) said[name] = (await posts().find(view)).meta.total;
        return said;
    };
    /** What is said offline is what the server says once it has the writes. */
    const agrees = async () => {
        const offline = await totals();
        for (const [name, view] of Object.entries(views)) expect([name, await posts().count({ where: view.where })]).toEqual([name, offline[name]]);
        world.state.online = true;
        await tab.offline.sync();
        for (const [name, view] of Object.entries(views)) expect([name, (await world.client("posts").find(view)).meta.total]).toEqual([name, offline[name]]);
        return Object.values(offline);
    };

    it("a delete", async () => {
        await posts().delete("p25");
        expect(await agrees()).toEqual([19, 19, 18, 18]);
    });

    it("a bulk delete, some of it on the page", async () => {
        await posts().deleteMany(["p10", "p16", "p25"]);
        expect(await agrees()).toEqual([17, 17, 16, 16]);
    });

    it("an edit out of the filter, and one into it", async () => {
        await posts().update("p24", { open: false });
        await posts().update("p25", { open: false });
        await posts().update("p29", { open: true });
        expect(await agrees()).toEqual([20, 20, 18, 18]);
    });

    it("a create, on a later page too", async () => {
        await posts().create({ id: "p50", title: "new", open: true });
        expect(await agrees()).toEqual([21, 21, 20, 20]);
    });

    it("a create that is deleted again, and an edit that changes no membership", async () => {
        await posts().create({ id: "p50", title: "new", open: true });
        await posts().delete("p50");
        await posts().update("p25", { title: "changed" });
        expect(await agrees()).toEqual([20, 20, 19, 19]);
    });

    it("a write the server confirmed after the page was read", async () => {
        world.state.online = true;
        await posts().delete("p25");
        world.state.online = false;
        expect(Object.values(await totals())).toEqual([19, 19, 18, 18]);
    });

    it("a confirmed write, after a reload", async () => {
        world.state.online = true;
        await posts().delete("p25");
        world.state.online = false;
        tab.offline.dispose();
        tab = world.tab({ store: tab.store, crossTab: false, syncIntervalMs: 0 });
        expect(Object.values(await totals())).toEqual([19, 19, 18, 18]);
    });

    it("leaves no next page when what was on it is gone", async () => {
        const page: FindParams = { limit: 19, orderBy: ["id", "asc"] };
        world.state.online = true;
        expect((await posts().find(page)).meta).toMatchObject({ total: 20, hasMore: true });
        world.state.online = false;
        await posts().delete("p29");
        expect((await posts().find(page)).meta).toMatchObject({ total: 19, hasMore: false });
    });
});

/** Realtime does not say when it counted: it may have had a write just confirmed, which is then not counted again. */
it("a frame's own total stands, whatever was confirmed around it", async () => {
    const server = fakeServer();
    for (const id of ["1", "2", "3", "4"]) server.rows.set(id, { id, title: id });
    const { posts } = manager(server);
    const page: FindParams = { limit: 2 };
    await posts.find();
    const said: (number | undefined)[] = [];
    posts.listen!(page, ({ meta }: { meta: { total?: number } }) => { said.push(meta.total); }, () => undefined);
    await posts.delete("4");
    server.listeners[0]({ data: [{ id: "1", title: "1" }, { id: "2", title: "2" }], meta: { total: 3, limit: 2, offset: 0, hasMore: true } });
    await settle();
    expect(said.at(-1)).toBe(3);
    setNavigatorOnLine(false);
    expect((await posts.find(page)).meta.total).toBe(3);
    await posts.delete("3");
    expect((await posts.find(page)).meta).toMatchObject({ total: 2, hasMore: false });
});

afterEach(restoreNavigator);

/** The same for a row created here: in the frame's total already, and on a page after the one the frame has. */
it.each<[string, FindParams]>([
    ["in an order", { limit: 2, orderBy: ["n", "asc"] }],
    ["in the server's own", { limit: 2 }],
    ["of some columns", { limit: 2, orderBy: ["n", "asc"], fields: ["n"] }]
])("a frame's own total stands when a row was just created, for a list %s", async (_, page) => {
    const server = fakeServer();
    for (const n of [1, 2, 3]) server.rows.set(`p${n}`, { id: `p${n}`, n });
    const { posts } = manager(server);
    await posts.find();
    const said: (number | undefined)[] = [];
    posts.listen!(page, ({ meta }: { meta: { total?: number } }) => { said.push(meta.total); }, () => undefined);
    await posts.create({ n: 9 }, "p9");
    server.listeners[0]({ data: [{ id: "p1", n: 1 }, { id: "p2", n: 2 }], meta: { total: 4, limit: 2, offset: 0, hasMore: true } });
    await settle();
    expect(said.at(-1)).toBe(4);
    // One the server has not heard of is not in it.
    setNavigatorOnLine(false);
    await posts.create({ n: 10 }, "p10");
    expect((await posts.find(page)).meta.total).toBe(5);
});

/** The same where the page has all there is: it is full by chance, and the row was deleted elsewhere before the frame. */
it("a frame's own total stands when a row just created is gone again and the last page is full", async () => {
    const server = fakeServer();
    for (const n of [1, 2]) server.rows.set(`p${n}`, { id: `p${n}`, n });
    const { posts } = manager(server);
    await posts.find();
    const said: { total?: number; hasMore?: boolean }[] = [];
    posts.listen!({ limit: 2, orderBy: ["n", "asc"] }, ({ meta }) => { said.push(meta); }, () => undefined);
    await posts.create({ n: 9 }, "p9");
    server.listeners[0]({ data: [{ id: "p1", n: 1 }, { id: "p2", n: 2 }], meta: { total: 2, limit: 2, offset: 0, hasMore: false } });
    await settle();
    expect(said.at(-1)).toMatchObject({ total: 2, hasMore: false });
});
