/**
 * `validate({ trim, lowercase, uppercase })` change the value that is stored,
 * whichever door the write came through.
 *
 * The rules are documented on the column types as applied "before the value is
 * stored", and only the CMS form applied them: a row written over REST or
 * through the SDK kept its spaces and its case, and a `matches` written for the
 * normalized value refused what the form accepted.
 *
 * Every write door of the driver, over a real Postgres (PGlite) and the real
 * REST routes.
 */
import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { Hono } from "hono";
import { col, defineTable, json, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { createCorabaseClient } from "@corabase/client";

import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { RestApiGenerator } from "../../server/src/api/rest/api-generator";
import { errorHandler } from "../../server/src/api/errors";
import type { HonoEnv } from "../../server/src/api/types";
import { testUser } from "./helpers/spg-b-fixtures";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

/** What the hook on `hooked` was handed, in order. */
let seen: unknown[] = [];

const labels = defineTable("labels", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    rls: "admin-only"
});
const products = defineTable("products", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        sku: col.text().notNull().unique().validate({ trim: true, uppercase: true, matches: "^[A-Z]{2}-[0-9]+$" }),
        title: col.text().validate({ trim: true }),
        raw: col.text(),
        tags: col.text().validate({ trim: true, lowercase: true }).array().validate({ uniqueItems: true }),
        address: col.jsonb(json.object({
            country: json.string().validate({ length: 2, uppercase: true }),
            lines: json.array(json.string().validate({ trim: true }))
        }))
    },
    relations: {
        labels: rel.manyToMany(() => labels, {
            through: "product_labels",
            pivot: { note: col.text().validate({ trim: true }) }
        })
    },
    rls: "admin-only"
});
const hooked = defineTable("hooked", {
    columns: {
        id: col.integer().primaryKey().generatedByDefaultAsIdentity(),
        code: col.text().validate({ trim: true, lowercase: true }),
        secret: col.text().validate({ lowercase: true }).transform({
            beforeSave: ({ value }) => value === null ? null : `Enc:${value}`
        })
    },
    hooks: {
        beforeSave: ({ values }) => {
            seen.push(values.code);
            return values;
        }
    },
    rls: "admin-only"
});
const countries = defineTable("countries", {
    columns: { code: col.text().primaryKey().validate({ uppercase: true }), name: col.text().validate({ trim: true }) },
    rls: "admin-only"
});

const ADMIN = testUser({ uid: "normalize-admin", roles: ["admin"] });

const queryable = (pglite: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await pglite.query<T>(statement, values)).rows })
});

let db: PGlite;
let app: Hono<HonoEnv>;
let driver: PostgresBackendDriver;

beforeEach(async () => {
    seen = [];
    db = new PGlite();
    await db.waitReady;
    const compiled = compileSchema([labels, products, hooked, countries]);
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    await db.exec("INSERT INTO labels (id, name) VALUES (1, 'new'), (2, 'sale')");
    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: compiled.map(t => t.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    driver = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);

    app = new Hono<HonoEnv>();
    app.onError(errorHandler);
    app.use("/api/data/*", async (c, next) => {
        c.set("user", ADMIN);
        c.set("driver", driver);
        await next();
    });
    app.route("/api/data", new RestApiGenerator({ descriptors: compiled.map(table => table.descriptor) }, driver).generateRoutes());
});

afterEach(async () => {
    await db.close();
});

async function send(method: string, path: string, body: unknown): Promise<{ status: number; body: unknown }> {
    const response = await app.request(`/api/data${path}`, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body)
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : undefined };
}

const rows = async (statement: string): Promise<unknown[]> => (await db.query(statement)).rows;
const skus = async (): Promise<unknown[]> =>
    (await db.query<{ sku: string }>("SELECT sku FROM products ORDER BY id")).rows.map(row => row.sku);

describe("trim / lowercase / uppercase are applied to what the API stores", () => {
    it("on a REST create, inside arrays and documents too, and nowhere else", async () => {
        const created = await send("POST", "/products", {
            sku: "  ab-1 ", title: " Mug ", raw: " As Typed ", tags: [" Red", "BLUE "], address: { country: "es", lines: [" Main St "] }
        });
        expect(created).toMatchObject({ status: 201, body: { sku: "AB-1", title: "Mug" } });
        expect(await rows("SELECT sku, title, raw, tags, address FROM products")).toEqual([
            { sku: "AB-1", title: "Mug", raw: " As Typed ", tags: ["red", "blue"], address: { country: "ES", lines: ["Main St"] } }
        ]);
    });

    it("on a REST update, a field operation included", async () => {
        await send("POST", "/products", { sku: "AB-1", tags: ["red"], address: { country: "ES", lines: [] } });
        expect((await send("PATCH", "/products/1", {
            sku: " cd-2 ", tags: { $push: " GREEN " }, address: { $merge: { country: "fr" } }
        })).status).toBe(200);
        expect(await rows("SELECT sku, tags, address FROM products")).toEqual([
            { sku: "CD-2", tags: ["red", "green"], address: { country: "FR", lines: [] } }
        ]);
    });

    it("through the SDK, and in-process", async () => {
        const client = createCorabaseClient({
            baseUrl: "http://normalize.test",
            token: "normalize-test-token",
            fetch: ((input: RequestInfo | URL, init?: RequestInit) =>
                app.request(input instanceof Request ? input : String(input), init)) as typeof fetch
        });
        await client.data.table("products").create({ sku: " ab-1 " });
        await driver.data.table("products").create({ sku: " ab-2 " });
        expect(await skus()).toEqual(["AB-1", "AB-2"]);
    });

    it("on every batch write", async () => {
        await driver.saveMany({ path: "products", rows: [{ sku: " ab-1" }, { sku: "ab-2 " }] });
        expect(await skus()).toEqual(["AB-1", "AB-2"]);
        // The conflict target is looked up by the value that is stored.
        await driver.saveMany<{ sku: string; title?: string }>({ path: "products", rows: [{ sku: "ab-1", title: " One " }, { sku: "ab-3" }], upsert: true, onConflict: ["sku"] });
        await driver.save({ path: "products", values: { sku: " ab-2", title: " Two " }, status: "new", upsert: true, onConflict: ["sku"] });
        expect(await rows("SELECT sku, title FROM products ORDER BY sku")).toEqual([
            { sku: "AB-1", title: "One" }, { sku: "AB-2", title: "Two" }, { sku: "AB-3", title: null }
        ]);
        await driver.updateMany({ path: "products", updates: [{ id: 1, values: { title: " a " } }, { id: 2, values: { title: " b " } }] });
        await driver.updateWhere({ path: "products", filter: { sku: ["==", "AB-3"] }, values: { title: " c " } });
        expect(await rows("SELECT title FROM products ORDER BY sku")).toEqual([{ title: "a" }, { title: "b" }, { title: "c" }]);
    });

    it("on a link's own columns, from the parent and at the link's address", async () => {
        expect((await send("POST", "/products", { sku: "AB-1", labels: [{ id: 1, _pivot: { note: " hi " } }] })).status).toBe(201);
        expect(await rows("SELECT note FROM product_labels")).toEqual([{ note: "hi" }]);
        expect((await send("PATCH", "/products/1/labels/1", { _pivot: { note: " bye " } })).status).toBe(204);
        expect(await rows("SELECT note FROM product_labels")).toEqual([{ note: "bye" }]);
    });

    it("before the hooks, whose own values are stored as they return them", async () => {
        expect((await send("POST", "/hooked", { code: " ABC ", secret: "XyZ" })).status).toBe(201);
        expect(seen).toEqual(["abc"]);
        expect(await rows("SELECT code, secret FROM hooked")).toEqual([{ code: "abc", secret: "Enc:xyz" }]);
    });
});

describe("the other rules judge the normalized value", () => {
    it("refuses what is wrong once normalized", async () => {
        expect(await send("POST", "/products", { sku: " nope " })).toMatchObject({
            status: 400, body: { error: { code: "VALIDATION_CONSTRAINT" } }
        });
        // Only spaces is empty, and a required text may not be.
        expect(await send("POST", "/products", { sku: "   " })).toMatchObject({ status: 400 });
        expect(await send("POST", "/products", { sku: "AB-1", tags: ["red", " RED "] })).toMatchObject({ status: 400 });
    });
});

describe("a key", () => {
    it("is normalized on a create, by either spelling, and left alone on an update of a row stored before the rule", async () => {
        expect((await send("POST", "/countries", { code: "es", name: "Spain" })).status).toBe(201);
        await driver.save({ path: "countries", id: "fr", values: { name: " France " }, status: "new" });
        expect(await rows("SELECT code, name FROM countries ORDER BY code")).toEqual([
            { code: "ES", name: "Spain" }, { code: "FR", name: "France" }
        ]);
        await db.exec("INSERT INTO countries (code, name) VALUES ('it', 'Italy')");
        expect((await send("PATCH", "/countries/it", { code: "it", name: " Italia " })).status).toBe(200);
        expect(await rows("SELECT name FROM countries WHERE code = 'it'")).toEqual([{ name: "Italia" }]);
    });
});
