/**
 * A declared table serves the columns it declares. A column the database has
 * and the table file does not — one whose line was removed, `.private()` or
 * `.access()` with it, or one added with SQL — reached every reader of the
 * table, because the runtime's tables are read back from the catalogue.
 */
import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { col, defineAuthTable, defineTable, defineView, rel } from "@corabase/types";
import { compileSchema } from "@corabase/common";
import { getTableColumns } from "drizzle-orm";

import { UserService } from "../src/auth/services";
import { asCorabasePgTable } from "../src/types";
import { readCatalogueSchema } from "../src/schema/catalogue-schema";
import { authTableOf, describeUndeclaredColumns, undeclaredColumnsOf } from "../src/schema/undeclared-columns";
import { ADMIN, PLAIN, pgliteStand, type PgliteStand } from "./helpers/pglite-tables-stand";

const RLS = [{ operations: ["select", "insert", "update", "delete"], access: "public" }] as const;
const categories = defineTable("categories", {
    columns: { id: col.integer().primaryKey(), name: col.text() },
    relations: { products: rel.hasMany(() => products) },
    rls: [...RLS]
});
const products = defineTable("products", {
    columns: { id: col.integer().primaryKey(), name: col.text().notNull(), categoryId: col.integer() },
    relations: {
        category: rel.belongsTo(() => categories),
        // `reviews` does not declare the column this joins on.
        reviews: rel.hasMany(() => reviews, { foreignKey: "product_ref" }),
        labels: rel.manyToMany(() => labels, { through: "product_labels", pivot: { note: col.text() } })
    },
    history: true,
    rls: [...RLS]
});
const reviews = defineTable("reviews", { columns: { id: col.integer().primaryKey(), body: col.text() }, rls: [...RLS] });
const labels = defineTable("labels", { columns: { id: col.integer().primaryKey(), name: col.text() }, rls: [...RLS] });
/** Takes a write that names a column it does not declare. */
const loose = defineTable("loose", { columns: { id: col.integer().primaryKey(), name: col.text() }, strictWrites: false, rls: [...RLS] });
/** The database requires a column this no longer declares. */
const orders = defineTable("orders", { columns: { id: col.integer().primaryKey(), total: col.integer() }, rls: [...RLS] });

const SECRET = "costPrice";
let s: PgliteStand;
beforeAll(async () => {
    s = await pgliteStand([categories, products, reviews, labels, loose, orders], `
        INSERT INTO categories VALUES (1, 'tea');
        INSERT INTO products (id, name, category_id, cost_price, supplier) VALUES (1, 'green', 1, 4, 'hidden-supplier'), (2, 'black', 1, 9, 'other');
        INSERT INTO reviews (id, body, product_ref) VALUES (1, 'good', 1), (2, 'bad', 2);
        INSERT INTO labels VALUES (1, 'new');
        INSERT INTO product_labels (product_id, label_id, note, added_by) VALUES (1, 1, 'shown', 'hidden-person');
        INSERT INTO loose VALUES (1, 'one', 'shelf 3');
    `, {
        beforeRead: `
            ALTER TABLE products ADD COLUMN cost_price integer, ADD COLUMN supplier text;
            ALTER TABLE reviews ADD COLUMN product_ref integer;
            ALTER TABLE product_labels ADD COLUMN added_by text;
            ALTER TABLE loose ADD COLUMN shelf_code text;
            ALTER TABLE orders ADD COLUMN sales_rep text NOT NULL;
        `
    });
}, 60_000);
afterAll(async () => { await s.close(); });

const settle = () => new Promise(resolve => setTimeout(resolve, 300));

describe("a column the database has and the table does not declare", () => {
    it.each([["a user", PLAIN], ["an admin", ADMIN]])("is on no row REST serves %s", async (_who, user) => {
        const one = { id: 1, name: "green", categoryId: 1 };
        expect((await s.rest(user, "products/1")).body).toEqual(one);
        expect((await s.rest(user, "products?orderBy=id:asc")).body.data?.[0]).toEqual(one);
        expect((await s.rest(user, "products?searchString=green")).body.data).toEqual([one]);
        expect((await s.rest(user, "categories/1/products?orderBy=id:asc")).body.data?.[0]).toEqual(one);
        expect((await s.rest(user, "categories/1?include=products")).body.products).toContainEqual(one);
        expect((await s.rest(user, "reviews?orderBy=id:asc")).body.data).toEqual([{ id: 1, body: "good" }, { id: 2, body: "bad" }]);
    });

    it("is answered as a name the table does not have, wherever a request names it", async () => {
        const answers = async (name: string) => {
            const asked = await Promise.all([
                `products?fields=id,${name}`,
                `products?${name}=eq.4`,
                `products?orderBy=${name}:asc`,
                `products/aggregate?select=sum(${name})`,
                `products/aggregate?select=count()&groupBy=${name}`,
                `products?distinct=true&fields=${name}`,
                `categories?products.${name}=eq.4`,
                `categories?orderBy=products.max(${name}):asc`,
                `reviews?${name}=eq.1`,
                `reviews?fields=id,${name}`
            ].map(path => s.rest(PLAIN, path)));
            return asked.map(({ status, body }) => [status, JSON.stringify(body).replaceAll(name, "NAME")]);
        };
        const typo = await answers("nothingAtAll");
        expect(typo.map(([status]) => status)).toEqual(typo.map(() => 400));
        expect(await answers(SECRET)).toEqual(typo);
        expect(await answers("productRef")).toEqual(typo);
    });

    it("is not found by a search", async () => {
        expect((await s.rest(PLAIN, "products?searchString=hidden-supplier")).body.data).toEqual([]);
    });

    it("still joins a relation that names it", async () => {
        expect((await s.rest(PLAIN, "products/1?include=reviews")).body.reviews).toEqual([{ id: 1, body: "good" }]);
        expect((await s.rest(PLAIN, "products?reviews.body=eq.bad")).body.data?.map(row => row.id)).toEqual([2]);
        expect((await s.rest(PLAIN, "products/1/reviews")).body.data).toEqual([{ id: 1, body: "good" }]);
        const added = await s.rest(PLAIN, "products/1/reviews", "POST", { id: 3, body: "third" });
        expect([added.status, added.body]).toEqual([201, { id: 3, body: "third" }]);
        expect(await s.rows("SELECT product_ref FROM reviews WHERE id = 3")).toEqual([{ product_ref: 1 }]);
        await s.db.exec("DELETE FROM reviews WHERE id = 3");
    });

    it("is not in a link's own data", async () => {
        const { body } = await s.rest(PLAIN, "products/1?include=labels");
        expect(body.labels).toEqual([{ id: 1, name: "new", _pivot: { note: "shown" } }]);
    });

    it("reaches neither the SDK, nor a live reader, nor the history", async () => {
        const one = { id: 1, name: "green", categoryId: 1 };
        for (const user of [PLAIN, undefined]) {
            const data = await s.sdk(user);
            expect(await data.products.findById(1)).toEqual(one);
            expect((await data.products.find({ where: { id: ["==", 1] } })).data).toEqual([one]);
        }
        const heard: unknown[] = [];
        const stop = s.driver.listenOne!({ path: "products", id: 1, onUpdate: row => heard.push(row) });
        await settle();
        const saved = await s.rest(PLAIN, "products/1", "PATCH", { name: "sencha" });
        await settle();
        stop();
        expect(saved.body).toEqual({ ...one, name: "sencha" });
        expect(heard.at(-1)).toEqual({ ...one, name: "sencha" });
        const entries = await s.rows("SELECT values, previous_values FROM cora.entity_history WHERE entity_id = '1'");
        expect(entries.length).toBeGreaterThan(0);
        expect(JSON.stringify(entries)).not.toMatch(/cost|supplier/i);
        await s.rest(PLAIN, "products/1", "PATCH", { name: "green" });
    });

    it("is taken out of what a caller's own SQL returns", async () => {
        const caller = await s.driver.withAuth(PLAIN);
        const rows = await caller.sql!("SELECT * FROM products WHERE id = 1");
        expect(rows).toEqual([{ id: 1, name: "green", category_id: 1 }]);
    });

    it("is taken out for a table that is declared and not served, which SQL reaches all the same", async () => {
        const people = defineTable("people", { columns: { id: col.integer().primaryKey(), pin: col.text().private() }, rls: [...RLS] });
        const own = await pgliteStand([people], "INSERT INTO people VALUES (1, 'p', 's')", { beforeRead: "ALTER TABLE people ADD COLUMN ssn text" });
        own.registry.withhold("people", "not served");
        expect(await (await own.driver.withAuth(PLAIN)).sql!("SELECT * FROM people")).toEqual([{ id: 1 }]);
        await own.close();
    });

    // This database does not say which table a result column came from.
    it("costs a function or an alias no column of that name", async () => {
        const caller = await s.driver.withAuth(PLAIN);
        await s.rows("CREATE FUNCTION suppliers() RETURNS TABLE (supplier text) LANGUAGE sql AS $$ SELECT 'made' $$");
        expect(await caller.sql!("SELECT * FROM suppliers()")).toEqual([{ supplier: "made" }]);
        expect(await caller.sql!("SELECT count(*)::int AS cost_price FROM reviews")).toEqual([{ cost_price: 2 }]);
    });

    it("keeps its value, and is still read by a scan for the files rows name", async () => {
        expect(await s.rows("SELECT cost_price, supplier FROM products WHERE id = 1")).toEqual([{ cost_price: 4, supplier: "hidden-supplier" }]);
        const seen: unknown[] = [];
        for await (const page of s.driver.scanStoredRows({ path: "products" })) seen.push(...page);
        expect(JSON.stringify(seen)).toContain("hidden-supplier");
    });

    it("takes a write where the table asks for that, and is not in the answer", async () => {
        const written = await s.rest(PLAIN, "loose/1", "PATCH", { shelfCode: "shelf 9" });
        expect([written.status, written.body]).toEqual([200, { id: 1, name: "one" }]);
        expect(await s.rows("SELECT shelf_code FROM loose")).toEqual([{ shelf_code: "shelf 9" }]);
        const made = await s.rest(PLAIN, "loose", "POST", { id: 2, name: "two", shelfCode: "shelf 1" });
        expect([made.status, made.body]).toEqual([201, { id: 2, name: "two" }]);
        const many = await s.rest(PLAIN, "loose/bulk", "POST", { rows: [{ id: 3, shelfCode: "a" }, { id: 4, shelfCode: "b" }] });
        expect(many.body).toEqual({ data: [{ id: 3, name: null }, { id: 4, name: null }], meta: { written: 2 } });
        expect(await s.rows("SELECT id, shelf_code FROM loose WHERE id > 1 ORDER BY id"))
            .toEqual([{ id: 2, shelf_code: "shelf 1" }, { id: 3, shelf_code: "a" }, { id: 4, shelf_code: "b" }]);
        expect((await s.rest(PLAIN, "products/1", "PATCH", { costPrice: 1 })).body.error?.code).toBe("VALIDATION_UNKNOWN_FIELDS");
    });

    it("is said to be the table's to fix when the database requires it", async () => {
        const refused = await s.rest(PLAIN, "orders", "POST", { id: 1, total: 3 });
        expect([refused.status, refused.body.error?.code]).toEqual([400, "PG_23502"]);
        expect(refused.body.error?.message).toMatch(/requires a column "sales_rep" that "orders" does not declare/);
        expect(JSON.stringify(refused.body)).not.toContain("salesRep");
        const before = process.env.NODE_ENV;
        process.env.NODE_ENV = "production";
        try {
            const strangers = await s.rest(PLAIN, "orders", "POST", { id: 1, total: 3 });
            expect(JSON.stringify(strangers.body)).not.toMatch(/sales.?rep/i);
        } finally {
            process.env.NODE_ENV = before;
        }
    });
});

describe("reading the tables back", () => {
    const totals = defineView("totals", {
        query: "SELECT 1 AS id, 2 AS paid, 3 AS margin",
        columns: { id: col.integer().primaryKey(), paid: col.integer() }
    });
    const users = defineAuthTable("users", { columns: { id: col.text().primaryKey(), email: col.text() }, rls: "admin-only" });

    it("names what the declared tables leave out, but not the columns auth makes", async () => {
        const stand = await pgliteStand([products, categories, reviews, labels, totals, users], "", {
            beforeRead: "ALTER TABLE products ADD COLUMN cost_price integer; ALTER TABLE users ADD COLUMN salary_band text; ALTER TABLE reviews ADD COLUMN product_ref integer;"
        });
        try {
            const client = { query: async <T>(text: string, values?: unknown[]) => ({ rows: (await stand.db.query<T>(text, values)).rows }) };
            const tables = compileSchema([products, categories, reviews, labels, totals, users]).map(table => table.descriptor);
            const read = await readCatalogueSchema({ client, tables, defaultSchema: "public" });
            expect(read.undeclared).toEqual(expect.arrayContaining([
                { slug: "products", table: "public.products", columns: ["cost_price"], view: false },
                { slug: "reviews", table: "public.reviews", columns: ["product_ref"], view: false },
                { slug: "totals", table: "public.totals", columns: ["margin"], view: true },
                { slug: "users", table: "public.users", columns: ["salary_band"], view: false }
            ]));
            expect(read.undeclared).toHaveLength(4);
            expect(Object.keys(getTableColumns(read.tables.products))).toEqual(["id", "name", "categoryId"]);
            expect(describeUndeclaredColumns(read.undeclared.find(entry => entry.slug === "products")!))
                .toMatch(/"cost_price".*does not serve it.*declare it.*cora schema reconcile --drop products\.cost_price/);

            // A project that declares no table has no file to declare one in.
            const whole = await readCatalogueSchema({ client, tables, defaultSchema: "public", everyColumn: true });
            expect(whole.undeclared).toEqual([]);
            expect(Object.keys(getTableColumns(whole.tables.users))).toContain("salaryBand");
        } finally {
            await stand.close();
        }
    });

    it("keeps answering when such a column is dropped underneath", async () => {
        const stand = await pgliteStand([orders], "INSERT INTO orders (id, total, sales_rep) VALUES (1, 5, 'ann')", { beforeRead: "ALTER TABLE orders ADD COLUMN sales_rep text;" });
        try {
            await stand.db.exec("ALTER TABLE orders DROP COLUMN sales_rep");
            expect((await stand.rest(PLAIN, "orders")).body.data).toEqual([{ id: 1, total: 5 }]);
            expect((await stand.rest(PLAIN, "orders", "POST", { id: 2, total: 6 })).body).toEqual({ id: 2, total: 6 });
            expect((await stand.rest(PLAIN, "orders/1", "PATCH", { total: 7 })).body).toEqual({ id: 1, total: 7 });
            expect((await stand.rest(PLAIN, "orders/bulk", "POST", { rows: [{ id: 3, total: 1 }] })).body.data).toEqual([{ id: 3, total: 1 }]);
        } finally {
            await stand.close();
        }
    });
});

describe("the users table", () => {
    const users = defineAuthTable("users", {
        columns: { id: col.text().primaryKey(), email: col.text().notNull(), displayName: col.text(), metadata: col.jsonb() },
        rls: [...RLS]
    });

    it("keeps what auth needs working, and serves what it declares", async () => {
        const stand = await pgliteStand([users], "", { beforeRead: "ALTER TABLE users ADD COLUMN salary_band text;" });
        try {
            const table = stand.registry.requireTable("users").pg!;
            expect([...undeclaredColumnsOf(table).values()]).toEqual(expect.arrayContaining(["password_hash", "disabled_at", "salary_band"]));
            await stand.db.exec("INSERT INTO users (id, email, password_hash, salary_band, pending_email) VALUES ('plain', 'a@x.io', 'hash', 'B7', 'new@x.io')");
            expect((await stand.rest(PLAIN, "users/plain")).body).toEqual({ id: "plain", email: "a@x.io", displayName: null, metadata: {} });

            const service = new UserService(stand.driver.db, asCorabasePgTable(authTableOf(table)));
            const found = await service.getUserByEmail("a@x.io");
            expect(found).toMatchObject({ id: "plain", passwordHash: "hash", metadata: {} });
            expect(JSON.stringify(found)).not.toContain("B7");
        } finally {
            await stand.close();
        }
    });
});
