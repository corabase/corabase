/**
 * What one write costs the lists that are open on its table.
 *
 * `listen({ where: { owner: ["==", me] } })` open for thousands of people is
 * one read when one of them edits a row: the write says which row it replaced
 * and which it left, and only the lists either can be in look again. A PATCH
 * that stopped reading the row first stopped saying the former, and every one
 * of those lists was read for every edit.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import { type AnyTableDef, col, defineTable, isSQLAdmin, rel } from "@corabase/types";
import { PG_NOTIFY_CHANNEL, RealtimeService } from "../src/services/realtimeService";
import { pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";
import { fakeRealtimeSocket } from "./helpers/spg-c-socket";
import { testUser } from "./helpers/spg-b-fixtures";

const columns = { id: col.integer().primaryKey(), ownerId: col.text().notNull(), title: col.text() };
const RLS = [{ operation: "all", using: "true" }] as const;
const plain = defineTable("plain", { columns, rls: [...RLS] });
const kept = defineTable("kept", { columns, rls: [...RLS], history: true });
const binned = defineTable("binned", { columns: { ...columns, deletedAt: col.timestamp({ withTimezone: true }) }, rls: [...RLS], softDelete: true });
const TABLES = ["plain", "kept", "binned"] as const;
const boards: AnyTableDef = defineTable("boards", { columns: { id: col.integer().primaryKey() }, relations: { cards: rel.hasMany(() => cards, { foreignKey: "board_id" }) }, rls: [...RLS] });
const cards: AnyTableDef = defineTable("cards", { columns, relations: { board: rel.belongsTo(() => boards, { localKey: "board_id" }) }, rls: [...RLS] });
/** Links to itself: what the database does to a deleted row's children. */
const tree = (slug: string, onDelete?: "cascade" | "restrict"): AnyTableDef => {
    const def: AnyTableDef = defineTable(slug, { columns, relations: { parent: rel.belongsTo(() => def, { localKey: "parent_id", onDelete }) }, rls: [...RLS] });
    return def;
};
/** Two tables that point at each other: a deleted row takes rows of its own table along through the other. */
const there: AnyTableDef = defineTable("there", { columns, relations: { back: rel.belongsTo(() => back, { localKey: "back_id", onDelete: "cascade" }) }, rls: [...RLS] });
const back: AnyTableDef = defineTable("back", { columns, relations: { there: rel.belongsTo(() => there, { localKey: "there_id" }) }, rls: [...RLS] });
const slugged = defineTable("slugged", { columns: { ...columns, slug: col.text().unique() }, rls: [...RLS] });
/** Called what an update by filter calls the rows it replaces. */
const replaced = defineTable("replaced", { columns, rls: [...RLS] });
/** Whose hook writes the row once more, with SQL of its own on the write's transaction. */
const rewritten = defineTable("rewritten", {
    columns,
    rls: [...RLS],
    hooks: {
        afterSave: async ({ id, values, context }) => {
            const admin = context.driver.admin;
            if (values.title === "give away" && isSQLAdmin(admin)) await admin.executeSql("UPDATE rewritten SET owner_id = 'u7' WHERE id = $1", { params: [id] });
        }
    }
});
const TREES = [tree("cascading", "cascade"), tree("emptied"), tree("restricted", "restrict")];

const LISTS = 30;
const user = (i: number) => `u${i}`;
const u1 = testUser({ uid: "u1", roles: ["user"] });

let s: PgliteStand;
/** Whose lists each instance read since the last write. */
let read: Map<RealtimeService, string[]>;

/** `LISTS` people, each with the list of their own rows of `table` open on `on`. */
async function openLists(on: RealtimeService, table: string) {
    const readers: string[] = [];
    read.set(on, readers);
    for (let i = 0; i < LISTS; i++) {
        on.addClient(`c${i}`, fakeRealtimeSocket());
        await on.handleClientMessage(`c${i}`,
            { type: "subscribe_collection", payload: { path: table, subscriptionId: "s", filter: { ownerId: ["==", user(i)] } } },
            { uid: user(i), roles: ["user"] });
    }
    const fetch = on["fetchCollectionWithAuth"].bind(on);
    on["fetchCollectionWithAuth"] = (...args) => {
        readers.push(String(args[2]?.uid));
        return fetch(...args);
    };
}
/** Past the debounce, and the reads it starts. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 900));
const readersOn = (on: RealtimeService) => [...read.get(on) ?? []].sort();

beforeEach(async () => {
    read = new Map();
    s = await pgliteStand([plain, kept, binned, boards, cards, there, back, slugged, replaced, rewritten, ...TREES], [...TABLES, "cards", "there", "back", "slugged", "replaced", "rewritten", "cascading", "emptied", "restricted"].map(table =>
        `INSERT INTO ${table} (id, owner_id, title) SELECT i, 'u' || (i % ${LISTS}), 't' FROM generate_series(1, 60) i;`).join("\n")
        + "INSERT INTO boards (id) VALUES (1); UPDATE cards SET board_id = 1;", { policies: true });
}, 60_000);
afterEach(async () => {
    jest.restoreAllMocks();
    await s.close();
});

describe.each(TABLES)("one row of %s, with a list open for each of many owners", (table) => {
    beforeEach(() => openLists(s.realtime, table), 60_000);

    it("a PATCH reads the list the row is in, and no other", async () => {
        expect((await s.rest(u1, `${table}/1`, "PATCH", { title: "new" })).status).toBe(200);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);

    it("a PATCH that moves the row reads the list it left and the one it joined", async () => {
        expect((await s.rest(u1, `${table}/1`, "PATCH", { ownerId: "u7" })).status).toBe(200);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1", "u7"]);
    }, 60_000);

    it("a DELETE reads the list the row was in, and no other", async () => {
        expect((await s.rest(u1, `${table}/1`, "DELETE")).status).toBe(204);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);
});

/** Rows 1 and 31 are u1's, 2 is u2's, 3 is u3's. Each list named once: however many of its rows a write names, it is one read. */
describe.each(TABLES)("several rows of %s in one write", (table) => {
    beforeEach(() => openLists(s.realtime, table), 60_000);

    const cases: [string, string, string, unknown, string[]][] = [
        ["a bulk create reads the lists its rows are in", "bulk", "POST",
            { rows: [["u1", 101], ["u2", 102], ["u1", 103]].map(([ownerId, id]) => ({ id, ownerId, title: "new" })) }, ["u1", "u2"]],
        ["a bulk PATCH reads the lists its rows were in, and the one a row joined", "bulk", "PATCH",
            { updates: [{ id: 31, data: { title: "a" } }, { id: 2, data: { title: "b" } }, { id: 1, data: { title: "c" } }, { id: 3, data: { ownerId: "u9" } }] }, ["u1", "u2", "u3", "u9"]],
        ["an update by filter reads the list its rows were in", "bulk", "PATCH",
            { where: { ownerId: ["==", "u1"] }, data: { title: "new" } }, ["u1"]],
        ["an update by filter that moves its rows reads the list they left and the one they joined", "bulk", "PATCH",
            { where: { ownerId: ["==", "u1"] }, data: { ownerId: "u7" } }, ["u1", "u7"]],
        ["a bulk delete reads the lists its rows were in", "bulk/delete", "POST", { ids: [31, 2, 1] }, ["u1", "u2"]],
        ["a delete by filter reads the lists its rows were in", "bulk/delete", "POST", { where: { id: ["in", [31, 2, 1]] } }, ["u1", "u2"]]
    ];
    it.each(cases)("%s", async (_name, route, method, body, lists) => {
        expect((await s.rest(u1, `${table}/${route}`, method, body)).status).toBeLessThan(300);
        await settle();
        expect(readersOn(s.realtime)).toEqual(lists);
    }, 60_000);

    it.each([["a new row", 101, ["u7"]], ["a stored row", 1, ["u1", "u7"]]] as const)("an upsert of %s reads the lists it was and is in", async (_name, id, lists) => {
        expect((await s.rest(u1, `${table}?on_conflict=id`, "POST", { id, ownerId: "u7", title: "new" })).status).toBeLessThan(300);
        await settle();
        expect(readersOn(s.realtime)).toEqual(lists);
    }, 60_000);
});

describe("a write through a parent's path", () => {
    beforeEach(() => openLists(s.realtime, "cards"), 60_000);

    it.each([
        ["create", "", "POST", { id: 101, ownerId: "u1", title: "new" }, ["u1"]],
        ["PATCH", "/1", "PATCH", { ownerId: "u7" }, ["u1", "u7"]],
        ["DELETE", "/1", "DELETE", undefined, ["u1"]]
    ] as const)("a %s reads the lists the row was and is in", async (_name, id, method, body, lists) => {
        expect((await s.rest(u1, `boards/1/cards${id}`, method, body)).status).toBeLessThan(300);
        await settle();
        expect(readersOn(s.realtime)).toEqual(lists);
    }, 60_000);
});

it("a row restored from the trash reads the list it comes back to", async () => {
    await s.rest(u1, "binned/1", "DELETE");
    await openLists(s.realtime, "binned");
    expect((await s.rest(u1, "binned/1", "PATCH", { deletedAt: null })).status).toBe(200);
    await settle();
    expect(readersOn(s.realtime)).toEqual(["u1"]);
}, 60_000);

// Trigger capture does not tell the second write from the first: Postgres sends one of two equal notifications.
it("a write whose hook writes the row again with SQL of its own reads every list, and one whose hook does not only its own", async () => {
    await openLists(s.realtime, "rewritten");
    expect((await s.rest(u1, "rewritten/1", "PATCH", { title: "keep" })).status).toBe(200);
    await settle();
    expect(readersOn(s.realtime)).toEqual(["u1"]);
    expect((await s.rest(u1, "rewritten/1", "PATCH", { title: "give away" })).status).toBe(200);
    await settle();
    expect(readersOn(s.realtime)).toContain("u7");
}, 60_000);

describe("the statements a write of several rows sends", () => {
    const verbs = async () => {
        const statements: string[] = [];
        const query = s.db.query.bind(s.db);
        const spy = jest.spyOn(s.db, "query").mockImplementation((text, ...rest) => { statements.push(text); return query(text, ...rest); });
        await s.rest(u1, "plain/bulk", "POST", { rows: [101, 102].map(id => ({ id, ownerId: "u1" })) });
        await s.rest(u1, "plain/bulk", "PATCH", { where: { ownerId: ["==", "u1"] }, data: { title: "new" } });
        await s.rest(u1, "plain/bulk/delete", "POST", { where: { ownerId: ["==", "u1"] } });
        await s.rest(u1, "plain/bulk", "PATCH", { updates: [2, 3].map(id => ({ id, data: { title: "new" } })) });
        spy.mockRestore();
        return statements.filter(text => /"plain"/.test(text)).map(text => text.trim().split(/\s/)[0].toLowerCase());
    };

    it("are one each while no list is open that a filter narrows", async () => {
        expect(await verbs()).toEqual(["insert", "update", "delete", "with"]);
    }, 60_000);

    it("are one each with such a list open too, and a bulk PATCH's locks one more", async () => {
        await openLists(s.realtime, "plain");
        expect(await verbs()).toEqual(["insert", "with", "delete", "select", "update"]);
        await settle();
    }, 60_000);
});

describe("a DELETE of a row whose children, in the same table and on other lists, the database changes", () => {
    const children = (table: string) => s.db.exec(`UPDATE ${table} SET parent_id = 1 WHERE id = 2`);
    const deletes = [["by id", (table: string) => s.rest(u1, `${table}/1`, "DELETE")],
        ["by filter", (table: string) => s.rest(u1, `${table}/bulk/delete`, "POST", { where: { id: ["==", 1] } })]] as const;

    it.each(["cascading", "emptied"].flatMap(table => deletes.map(([how, run]) => [table, how, run] as const)))("on %s, %s, reads every list: nobody announces the children", async (table, _how, run) => {
        await children(table);
        await openLists(s.realtime, table);
        expect((await run(table)).status).toBeLessThan(300);
        await settle();
        expect(readersOn(s.realtime)).toHaveLength(LISTS);
    }, 60_000);

    it.each(deletes)("through another table, %s, reads every list too", async (_how, run) => {
        await s.db.exec("UPDATE there SET back_id = 1 WHERE id = 3; UPDATE back SET there_id = 3 WHERE id = 2");
        await openLists(s.realtime, "back");
        expect((await run("back")).status).toBeLessThan(300);
        await settle();
        expect((await s.rows("SELECT there_id FROM back WHERE id = 2"))[0].there_id).toBeNull();
        expect(readersOn(s.realtime)).toHaveLength(LISTS);
    }, 60_000);

    it.each(deletes)("on a table that refuses it, %s, reads the list the row was in", async (_how, run) => {
        await openLists(s.realtime, "restricted");
        expect((await run("restricted")).status).toBeLessThan(300);
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);
});

it("a table whose related table masks its rows on read still narrows the lists that load no relation", async () => {
    s.registry.setTableHooks("boards", { afterRead: ({ values }) => values });
    await openLists(s.realtime, "cards");
    await s.rest(u1, "cards/1", "PATCH", { title: "new" });
    await settle();
    expect(readersOn(s.realtime)).toEqual(["u1"]);
}, 60_000);

it("an update by filter works on a table called `replaced` too", async () => {
    await openLists(s.realtime, "replaced");
    expect((await s.rest(u1, "replaced/bulk", "PATCH", { where: { ownerId: ["==", "u1"] }, data: { title: "new" } })).status).toBe(200);
    await settle();
    expect(readersOn(s.realtime)).toEqual(["u1"]);
}, 60_000);

describe("the lock a write takes before its UPDATE", () => {
    const locks = async (data: Record<string, unknown>) => {
        const taken: string[] = [];
        const query = s.db.query.bind(s.db);
        const spy = jest.spyOn(s.db, "query").mockImplementation((text, ...rest) => { taken.push(...text.toLowerCase().match(/for (no key )?update/g) ?? []); return query(text, ...rest); });
        const statuses = [
            await s.rest(u1, "slugged/1", "PATCH", data),
            await s.rest(u1, "slugged/bulk", "PATCH", { where: { id: ["==", 1] }, data }),
            await s.rest(u1, "slugged/bulk", "PATCH", { updates: [{ id: 1, data }, { id: 2, data: { title: "b" } }] }),
            await s.rest(u1, "slugged?onConflict=id", "POST", { id: 1, ownerId: "u1", ...data })
        ].map(({ status }) => Math.floor(status / 100));
        spy.mockRestore();
        expect(statuses).toEqual([2, 2, 2, 2]);
        return taken;
    };

    // The weaker lock lets in the key-share lock of a row that points here
    // being added, and an UPDATE of a unique column then waits for that row's
    // transaction: a deadlock when it goes on to update this row (a rollup).
    it("is the UPDATE's own: the stronger one where it sets a unique column", async () => {
        await openLists(s.realtime, "slugged");
        expect(new Set(await locks({ slug: "new" }))).toEqual(new Set(["for update"]));
        expect(new Set(await locks({ title: "new" }))).toEqual(new Set(["for no key update"]));
        await settle();
    }, 60_000);
});

describe("with change capture on", () => {
    it.each([["PATCH", "UPDATE"], ["DELETE", "DELETE"]] as const)("a %s and its echo from a capture trigger, which names the key alone, read one list", async (method, op) => {
        s.realtime["cdcActive"] = true;
        await openLists(s.realtime, "plain");
        await s.rest(u1, "plain/1", method, method === "PATCH" ? { title: "new" } : undefined);
        await s.realtime["handleCdcEvent"]({ schema: "public", table: "plain", op, row: { id: 1 } });
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);
    }, 60_000);

    it("a bulk PATCH that changes nothing, and a PATCH through a parent's path, are paired with their echoes too", async () => {
        s.realtime["cdcActive"] = true;
        await openLists(s.realtime, "plain");
        await s.rest(u1, "plain/bulk", "PATCH", { updates: [1, 31].map(id => ({ id, data: { title: "t" } })) });
        for (const id of [1, 31]) await s.realtime["handleCdcEvent"]({ schema: "public", table: "plain", op: "UPDATE", row: { id } });
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u1"]);

        await openLists(s.realtime, "cards");
        await s.rest(u1, "boards/1/cards/2", "PATCH", { title: "new" });
        await s.realtime["handleCdcEvent"]({ schema: "public", table: "cards", op: "UPDATE", row: { id: 2 } });
        await settle();
        expect(readersOn(s.realtime)).toEqual(["u2"]);
    }, 60_000);
});

describe("on two instances", () => {
    it.each(["PATCH", "DELETE"])("a %s reads one list where it was made; the other is told the row's address, and asks each of its lists", async (method) => {
        const other = new RealtimeService(s.realtime["db"], s.registry);
        other.setDataDriver(s.driver);
        await openLists(s.realtime, "plain");
        await openLists(other, "plain");
        s.realtime["broadcasting"] = true;
        await s.db.listen(PG_NOTIFY_CHANNEL, (payload) => { void other["handleCrossInstanceNotification"](payload); });
        try {
            await s.rest(u1, "plain/1", method, method === "PATCH" ? { title: "new" } : undefined);
            await settle();
            await settle();
            expect(readersOn(s.realtime)).toEqual(["u1"]);
            expect(new Set(readersOn(other)).size).toBe(LISTS);
        } finally {
            await other.destroy();
        }
    }, 60_000);
});
