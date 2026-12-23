/**
 * Declared read masks (`access: { read, mask }`) at every read door.
 *
 * A caller outside `read` is served the mask in place of the value — through
 * REST lists and single reads, relation includes (to-one and to-many),
 * search results, the driver's own reads (the socket one-shots and the MCP
 * data tools), realtime frames (the first and a refetch), history entries and
 * SQL run as the caller (which drops the column). A caller in `read`, and the
 * admin, get the value. And the value cannot be recovered by probing: a
 * filter, a sort, a count or a search on a masked column is refused or finds
 * nothing.
 *
 * Against a real Postgres (PGlite), with the tables created from the plan of
 * the same definitions.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineTable, rel, type DataDriver, type User } from "@corabase/types";
import { compileSchema, maskValue } from "@corabase/common";
import { assertWriteRequestValid, createHistoryRoutes, type HonoEnv } from "@corabase/server";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { HistoryService } from "../src/history/HistoryService";
import { ensureHistoryTableExists } from "../src/history/ensure-history-table";
import { callerSqlTable, ColumnOrigins, withoutUnreadableColumns } from "../src/security/caller-sql-columns";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { testUser } from "./helpers/spg-b-fixtures";

type Row = Record<string, unknown>;

const customers = defineTable("customers", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        name: col.text(),
        email: col.text().access({ read: ["support"], mask: { kind: "email-domain" } }),
        card: col.text("card_number").access({ read: ["billing"], mask: { kind: "last", keep: 4 } }),
        note: col.text().access({ read: ["support"], mask: { kind: "redact", value: "[hidden]" } })
    },
    relations: {
        orders: rel.hasMany(() => orders, { foreignKey: "customer_id", orderBy: [["id", "asc"]] })
    },
    history: true,
    rls: "admin-only"
});

const orders = defineTable("orders", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        title: col.text()
    },
    relations: { customer: rel.belongsTo(() => customers, { localKey: "customer_id" }) },
    rls: "admin-only"
});

const DEFS = [customers, orders];
const COMPILED = compileSchema(DEFS);
const PLAIN = testUser({ uid: "u1", roles: ["user"] });
const SUPPORT = testUser({ uid: "u2", roles: ["support"] });
const ADMIN = testUser({ uid: "u3", roles: ["admin"] });

/** What a caller outside every list is served for Ada. */
const MASKED = { email: "***@real.example", card: "****4242", note: "[hidden]" };
/** Ada's stored values: none may appear in anything a plain caller receives. */
const RAW = ["ada.lovelace@real.example", "4111111111114242", "VIP since 1843"];

const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const queryable = (db: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await db.query<T>(statement, values)).rows })
});

let db: PGlite;
let registry: PostgresTableRegistry;
let driver: PostgresBackendDriver;
let realtime: RealtimeService;
let historyService: HistoryService;

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    await db.exec(renderPostgresDdl(planSchema(COMPILED, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: COMPILED.map(t => t.descriptor), defaultSchema: "public" });
    registry = new PostgresTableRegistry();
    registry.registerTables(COMPILED);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const state = await ensureHistoryTableExists(orm);
    historyService = new HistoryService(orm, undefined, { ...state, pruneOnRecord: false });
    realtime = new RealtimeService(orm, registry);
    driver = new PostgresBackendDriver(orm, realtime, registry, undefined, undefined, historyService);
    realtime.setDataDriver(driver);

    await db.exec(`
        INSERT INTO customers (name, email, card_number, note) VALUES
            ('Ada', 'ada.lovelace@real.example', '4111111111114242', 'VIP since 1843'),
            ('Bo', NULL, '12', NULL);
        INSERT INTO orders (title, customer_id) VALUES ('first', 1), ('second', 1);
    `);
    // One history entry for Ada, written on the trusted plane.
    await driver.save({ path: "customers", id: "1", status: "existing", values: { name: "Ada L." } });
    await driver.save({ path: "customers", id: "1", status: "existing", values: { name: "Ada" } });
});

afterAll(async () => {
    await realtime.destroy();
    await db.close();
});

/** Ada's row among `rows`: no order is asked for. */
const ada = (rows: Row[]): Row => {
    const found = rows.find(row => row.id === 1);
    if (!found) throw new Error(`no row 1 in ${JSON.stringify(rows)}`);
    return found;
};

/** Every raw value in `value`. */
function leaks(value: unknown): string[] {
    const text = JSON.stringify(value);
    return RAW.filter(raw => text.includes(raw));
}

const scoped = (user: User): Promise<DataDriver> => driver.withAuth(user);

/** Each read door, as `user` reaches it: Ada's row as it is served. */
const DOORS: Record<string, (user: User) => Promise<Row>> = {
    "REST/SDK list": async user => ada(await (await scoped(user)).restFetchService!.fetchCollectionForRest("customers", {})),
    "REST/SDK get": async user => (await (await scoped(user)).restFetchService!.fetchOneForRest("customers", "1"))!,
    "REST include, to-one": async user => {
        const [order] = await (await scoped(user)).restFetchService!.fetchCollectionForRest("orders", {}, ["customer"]);
        return order.customer as Row;
    },
    "REST include, to-many (from the other side)": async user => {
        const [order] = await (await scoped(user)).restFetchService!.fetchCollectionForRest("orders", {}, { customer: { include: ["orders"] } });
        return order.customer as Row;
    },
    "search result": async user => {
        return ada(await (await scoped(user)).restFetchService!.fetchCollectionForRest("customers", { searchString: "Ada" }));
    },
    "driver fetchCollection (socket one-shot, MCP data tools)": async user =>
        ada(await (await scoped(user)).fetchCollection({ path: "customers" })),
    "driver fetchOne": async user => (await (await scoped(user)).fetchOne({ path: "customers", id: "1" }))!,
    "realtime collection frame": async user => {
        const live = await scoped(user);
        const frames: Row[][] = [];
        const unsubscribe = live.listenCollection!({ path: "customers", onUpdate: rows => frames.push(rows) });
        await wait(200);
        unsubscribe();
        return ada(frames.at(-1)!);
    },
    "realtime one frame, after a refetch": async user => {
        const live = await scoped(user);
        const frames: (Row | null)[] = [];
        const unsubscribe = live.listenOne!({ path: "customers", id: "1", onUpdate: row => frames.push(row) });
        await wait(150);
        await db.query("UPDATE customers SET name = name || '!' WHERE id = 1");
        await realtime.notifyUpdate("customers", "1", { _corabase_invalidated: true });
        await wait(600);
        unsubscribe();
        await db.query("UPDATE customers SET name = rtrim(name, '!') WHERE id = 1");
        const served = frames.filter((row): row is Row => row !== null);
        if (served.length < 2) throw new Error(`expected a first frame and a refetch, got ${JSON.stringify(frames)}`);
        // Every frame, the first and the refetch, for a caller outside `read`.
        if (user === PLAIN) for (const frame of served) expect(leaks(frame)).toEqual([]);
        return served.at(-1)!;
    },
    "history entry": async user => {
        const router = new Hono<HonoEnv>();
        router.use("/*", async (c, next) => {
            c.set("driver", await driver.withAuth(user));
            c.set("user", user);
            await next();
        });
        router.route("/api/data", createHistoryRoutes({
            historyService,
            tables: () => ({ descriptors: COMPILED.map(t => t.descriptor) }),
            driver
        }));
        const res = await router.request("/api/data/customers/1/history");
        const body = await res.json() as { data: { values: Row; previous_values: Row | null }[] };
        expect(res.status).toBe(200);
        expect(body.data.length).toBeGreaterThan(0);
        for (const entry of body.data) {
            if (user !== PLAIN) break;
            expect(leaks(entry)).toEqual([]);
            if (entry.previous_values) expect(leaks(entry.previous_values)).toEqual([]);
        }
        return body.data[0].values;
    }
};

describe("a masked column, through every read door", () => {
    for (const [door, read] of Object.entries(DOORS)) {
        it(`${door}: masked for a caller outside \`read\``, async () => {
            const row = await read(PLAIN);
            expect(leaks(row)).toEqual([]);
            expect({ email: row.email, card: row.card, note: row.note }).toEqual(MASKED);
        });

        it(`${door}: the value for a caller in \`read\`, and for the admin`, async () => {
            const support = await read(SUPPORT);
            expect({ email: support.email, card: support.card, note: support.note })
                .toEqual({ email: "ada.lovelace@real.example", card: "****4242", note: "VIP since 1843" });
            const admin = await read(ADMIN);
            expect({ email: admin.email, card: admin.card, note: admin.note })
                .toEqual({ email: "ada.lovelace@real.example", card: "4111111111114242", note: "VIP since 1843" });
        });
    }

    it("serves a stored null as null, and a value no longer than `keep` as the fill alone", async () => {
        const rows = await (await scoped(PLAIN)).restFetchService!.fetchCollectionForRest("customers", {});
        const bo = rows.find(row => row.name === "Bo")!;
        expect({ email: bo.email, card: bo.card, note: bo.note }).toEqual({ email: null, card: "****", note: null });
    });

    it("caller SQL: the column is dropped, never served in clear", async () => {
        const result = await db.query<Row>("SELECT * FROM customers WHERE id = 1");
        const rows = result.rows.map(row => ({ ...row }));
        const fields = result.fields.map(field => ({ name: field.name }));
        const [row] = await withoutUnreadableColumns(rows, fields, { roles: PLAIN.roles }, registry.tables().map(t => callerSqlTable(t, "public")), new ColumnOrigins(), async () => []);
        expect(leaks(row)).toEqual([]);
        expect(row).not.toHaveProperty("email");
        expect(row).not.toHaveProperty("card_number");
    });
});

describe("probing a masked column", () => {
    /** The code a read is refused with. */
    async function refusalCode(read: () => Promise<unknown>): Promise<string | undefined> {
        try {
            await read();
        } catch (error) {
            return (error as { code?: string }).code;
        }
        return undefined;
    }

    it("is refused as a filter, a sort, a count filter, a uniqueness probe and an aggregate", async () => {
        const live = await scoped(PLAIN);
        for (const read of [
            () => live.fetchCollection({ path: "customers", filter: { email: ["==", "ada.lovelace@real.example"] } }),
            () => live.fetchCollection({ path: "customers", filter: { card: ["like", "4111%"] } }),
            () => live.fetchCollection({ path: "customers", orderBy: "email" }),
            () => live.count!({ path: "customers", filter: { note: ["==", "VIP since 1843"] } }),
            () => live.checkUniqueField("customers", "email", "ada.lovelace@real.example"),
            () => live.restFetchService!.aggregate!("customers", { aggregates: [{ fn: "max", field: "card", alias: "m" }] }),
            () => live.restFetchService!.fetchCollectionForRest("orders", { filter: { "customer.email": ["==", "ada.lovelace@real.example"] } })
        ]) {
            expect(await refusalCode(read)).toBe("FIELD_NOT_READABLE");
        }
    });

    it("finds nothing by searching for the hidden value", async () => {
        expect(await (await scoped(PLAIN)).fetchCollection({ path: "customers", searchString: "lovelace" })).toEqual([]);
        expect(await (await scoped(PLAIN)).fetchCollection({ path: "customers", searchString: "1843" })).toEqual([]);
        const found = await (await scoped(SUPPORT)).fetchCollection({ path: "customers", searchString: "lovelace" });
        expect(found.map(row => row.name)).toEqual(["Ada"]);
    });
});

describe("writing a masked column", () => {
    // The one check every API door runs on a caller's payload: REST, the
    // socket's SAVE and MCP's write tools (`assertWriteRequestValid`).
    const descriptor = COMPILED.find(table => table.descriptor.slug === "customers")!.descriptor;
    const write = (values: Row, roles: string[]): void =>
        assertWriteRequestValid(values, descriptor, { status: "existing", viewer: { roles } });

    it("refuses a caller who is served the mask, so the mask is never saved over the value", () => {
        expect(() => write({ card: MASKED.card }, ["user"])).toThrow(expect.objectContaining({ code: "FIELD_NOT_WRITABLE" }));
        expect(() => write({ name: "Ada", email: MASKED.email }, ["user"])).toThrow(expect.objectContaining({ code: "FIELD_NOT_WRITABLE" }));
        // `support` reads the email and the note, not the card.
        expect(() => write({ card: MASKED.card }, ["support"])).toThrow(expect.objectContaining({ code: "FIELD_NOT_WRITABLE" }));
    });

    it("lets a caller in `read` write it, and leaves the other columns to everyone", () => {
        expect(() => write({ email: "ada@new.example" }, ["support"])).not.toThrow();
        expect(() => write({ card: "4000000000000002" }, ["billing"])).not.toThrow();
        expect(() => write({ card: "4000000000000002" }, ["admin"])).not.toThrow();
        expect(() => write({ name: "Ada L." }, ["user"])).not.toThrow();
    });
});

describe("maskValue", () => {
    it("is idempotent for every kind on a text value longer than what it keeps", () => {
        for (const mask of [
            { kind: "redact", value: "[x]" },
            { kind: "last", keep: 4 },
            { kind: "first", keep: 2, fill: "…" },
            { kind: "email-domain" }
        ] as const) {
            const once = maskValue(mask, "someone@example.com");
            expect(maskValue(mask, once)).toBe(once);
        }
    });

    it("keeps whole characters, never half of an emoji", () => {
        expect(maskValue({ kind: "last", keep: 2 }, "abc😀d")).toBe("****😀d");
        expect(maskValue({ kind: "first", keep: 1 }, "😀bc")).toBe("😀****");
    });
});
