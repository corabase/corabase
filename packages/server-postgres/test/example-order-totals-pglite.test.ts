/**
 * The example app's order lines keep their order's subtotal, and Postgres
 * keeps its total.
 *
 * `orders.total` is a generated column, so a write may not name it. The
 * `order_items` hooks that recompute an order after a line is saved or
 * deleted once wrote `total` too, and every line created through the API was
 * refused with FIELD_NOT_WRITABLE. This boots the app's own tables on PGlite
 * and writes through `withAuth`, the way a request does, so those hooks run.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import type { DataDriver } from "@corabase/types";
import { compileSchema } from "@corabase/common";

import { customers, defaultRls, orderItems, orders, productLocales, products } from "../../../app/backend/schema";
import { planSchema } from "../src/schema/plan/plan-schema";
import { renderPostgresDdl } from "../src/schema/plan/render-ddl";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { PostgresBackendDriver } from "../src/PostgresBackendDriver";
import { RealtimeService } from "../src/services/realtimeService";
import { PostgresTableRegistry } from "../src/model/PostgresTableRegistry";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";
import { testUser } from "./helpers/spg-a-driver";

let db: PGlite;
let user: DataDriver;

const queryable = (pglite: PGlite) => ({
    query: async <T = unknown>(statement: string, values?: unknown[]) => ({ rows: (await pglite.query<T>(statement, values)).rows })
});

beforeAll(async () => {
    db = new PGlite();
    await db.waitReady;
    const compiled = compileSchema([products, productLocales, orders, customers, orderItems], { defaultRls });
    await db.exec(renderPostgresDdl(planSchema(compiled, { databaseExtensions: [] }), {
        includePolicies: false, includeSearch: false, includeVector: false
    }));
    const catalogue = await readCatalogueSchema({ client: queryable(db), tables: compiled.map(t => t.descriptor), defaultSchema: "public" });
    const registry = new PostgresTableRegistry();
    registry.registerTables(compiled);
    for (const [name, table] of Object.entries(catalogue.tables)) registry.registerPgTable(table, name);
    const orm = pgliteNodePg(db, { schema: catalogue.tables });
    const base = new PostgresBackendDriver(orm, new RealtimeService(orm, registry), registry);
    user = await base.withAuth(testUser("u1", ["admin"]));
});

afterAll(async () => {
    await db.close();
});

const orderRow = async (id: string): Promise<{ subtotal: number; total: number }> => {
    const { rows } = await db.query<{ subtotal: string | null; total: string | null }>(
        "SELECT subtotal, total FROM orders WHERE id = $1", [id]
    );
    return { subtotal: Number(rows[0].subtotal), total: Number(rows[0].total) };
};

/** The one line of the order, as Postgres holds it. */
const lineId = async (orderId: string): Promise<string> => {
    const { rows } = await db.query<{ id: string }>("SELECT id FROM order_items WHERE order_id = $1", [orderId]);
    expect(rows).toHaveLength(1);
    return rows[0].id;
};

describe("example app: order lines and the order total", () => {
    let orderId: string;
    let productId: string;

    beforeAll(async () => {
        const customer = await user.save({
            path: "customers", status: "new",
            values: { first_name: "Ada", last_name: "Lovelace", email: "ada@example.com" }
        });
        const product = await user.save({
            path: "products", status: "new",
            values: { name: "Lamp", sku: "LAMP-1", category: "home_garden", price: 25, stock_quantity: 10 }
        });
        productId = String(product.id);
        const order = await user.save({
            path: "orders", status: "new",
            values: {
                order_number: "ORD-T-1",
                customerId: customer.id,
                order_date: new Date().toISOString(),
                tax_amount: 5,
                shipping_cost: 10,
                discount_amount: 2
            }
        });
        orderId = String(order.id);
    });

    it("creating a line sets the order's subtotal, and Postgres derives the total from it", async () => {
        await user.save({ path: "order_items", status: "new", values: { orderId, productId, quantity: 2 } });
        // 2 × 25 = 50; 50 + 5 tax + 10 shipping - 2 discount = 63.
        expect(await orderRow(orderId)).toEqual({ subtotal: 50, total: 63 });
    });

    it("editing a line's quantity follows through to the subtotal and the total", async () => {
        await user.save({ path: "order_items", id: await lineId(orderId), status: "existing", values: { quantity: 3 } });
        expect(await orderRow(orderId)).toEqual({ subtotal: 75, total: 88 });
    });

    it("deleting the line brings the subtotal back to zero", async () => {
        await user.delete({ row: { id: await lineId(orderId), path: "order_items" } });
        expect(await orderRow(orderId)).toEqual({ subtotal: 0, total: 13 });
    });
});
