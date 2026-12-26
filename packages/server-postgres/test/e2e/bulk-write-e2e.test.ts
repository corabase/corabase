/**
 * E2E: `updateMany` and `deleteMany` against a real Postgres.
 *
 * Two properties need a real database to mean anything, and both are the reason
 * these exist as driver methods rather than as a loop in the REST layer:
 *
 *  1. **Atomicity.** A batch that fails part-way must leave nothing behind. A
 *     loop of single writes would leave the prefix committed, and the caller
 *     cannot tell which half landed without re-reading everything. Only a
 *     transaction gives that, and only a database can prove it.
 *  2. **The pipeline still runs.** `deleteMany` loops the single-row delete
 *     rather than emitting one `DELETE ... WHERE id = ANY($1)`. The single
 *     statement would be faster and would skip every callback — so a collection
 *     relying on `beforeDelete` to veto, or on `afterDelete` to clean up
 *     dependents, would behave differently depending on how many rows the
 *     caller happened to delete at once. That is the kind of difference nobody
 *     finds until production.
 *
 * Requires Docker.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import pg from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import { pgTable, varchar, integer } from "drizzle-orm/pg-core";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { PostgresBackendDriver } from "../../src/PostgresBackendDriver.js";
import { FixtureTableRegistry } from "../helpers/tables";
import { RealtimeService } from "../../src/services/realtimeService.js";

const itemsTable = pgTable("items", {
    id: varchar("id").primaryKey(),
    name: varchar("name"),
    qty: integer("qty")
});

/** `qty` is NOT NULL in the schema, which is how a mid-batch failure is forced. */
const itemsCollection: LegacyCollectionConfig = {
    name: "Items", slug: "items", table: "items",
    properties: {
        id: { name: "ID", type: "string", isId: true, validation: { required: true } },
        name: { name: "Name", type: "string" },
        qty: { name: "Qty", type: "number" }
    }
};

/** A row of `items`, as the updates write it. */
type Item = { name: string; qty: number | null };

describe("bulk update/delete (E2E)", () => {
    let container: PgContainer;
    let admin: pg.Client;
    let pool: pg.Pool;
    let driver: PostgresBackendDriver;
    let registry: FixtureTableRegistry;

    async function rows(): Promise<{ id: string; name: string; qty: number }[]> {
        const r = await admin.query("SELECT id, name, qty FROM public.items ORDER BY id");
        return r.rows;
    }

    beforeAll(async () => {
        container = await startPgContainer();
        for (let i = 0; ; i++) {
            try {
                admin = new pg.Client({ connectionString: container.connectionString });
                await admin.connect();
                break;
            } catch (e) {
                if (i >= 10) throw e;
                await new Promise(r => setTimeout(r, 1000));
            }
        }

        await admin.query(`
            CREATE TABLE public.items (
                id VARCHAR(255) PRIMARY KEY,
                name VARCHAR(255),
                qty INTEGER NOT NULL
            );
        `);

        pool = new pg.Pool({ connectionString: container.connectionString });
        registry = new FixtureTableRegistry();
        registry.registerMultiple([itemsCollection]);
        registry.registerPgTable(itemsTable, "items");

        const db = drizzle(pool);
        const realtime = new RealtimeService(db, registry);
        driver = new PostgresBackendDriver(db, realtime, registry);
        realtime.setDataDriver(driver);
    }, 120_000);

    afterAll(async () => {
        if (pool) await pool.end().catch(() => {});
        if (admin) await admin.end().catch(() => {});
        if (container) await stopPgContainer(container.containerName);
    }, 30_000);

    beforeEach(async () => {
        await admin.query("TRUNCATE public.items");
        await admin.query(`
            INSERT INTO public.items (id, name, qty) VALUES
                ('a', 'alpha', 1), ('b', 'bravo', 2), ('c', 'charlie', 3);
        `);
        // Callbacks are per-collection state on the registry; reset between tests.
        (itemsCollection as { callbacks?: unknown }).callbacks = undefined;
        registry.registerMultiple([itemsCollection]);
    });

    describe("updateMany", () => {
        it("applies every update and returns the rows in order", async () => {
            const written = await driver.updateMany<Item>({
                path: "items",
                updates: [
                    { id: "a", values: { name: "ALPHA" } },
                    { id: "c", values: { name: "CHARLIE", qty: 30 } }
                ]
            });

            expect(written.map(r => r.id)).toEqual(["a", "c"]);
            expect(await rows()).toEqual([
                { id: "a", name: "ALPHA", qty: 1 },
                { id: "b", name: "bravo", qty: 2 },
                { id: "c", name: "CHARLIE", qty: 30 }
            ]);
        });

        it("writes only the columns given, leaving the rest alone", async () => {
            await driver.updateMany<Item>({
                path: "items",
                updates: [{ id: "b", values: { name: "BRAVO" } }],
            });
            // qty survives: a merge, not a replace.
            expect((await rows()).find(r => r.id === "b")).toEqual({ id: "b", name: "BRAVO", qty: 2 });
        });

        it("rolls the whole batch back when one row fails", async () => {
            // The second update violates NOT NULL. The first must not survive.
            await expect(driver.updateMany<Item>({
                path: "items",
                updates: [
                    { id: "a", values: { name: "committed?" } },
                    { id: "b", values: { qty: null } }
                ]
            })).rejects.toThrow();

            expect(await rows()).toEqual([
                { id: "a", name: "alpha", qty: 1 },
                { id: "b", name: "bravo", qty: 2 },
                { id: "c", name: "charlie", qty: 3 }
            ]);
        });

        it("names the offending entry in the error", async () => {
            // "the batch failed" is unactionable at a thousand rows.
            await expect(driver.updateMany<Item>({
                path: "items",
                updates: [
                    { id: "a", values: { name: "ok" } },
                    { id: "b", values: { qty: null } }
                ]
            })).rejects.toThrow(/Update 1 of 2 \(id "b"\)/);
        });

        it("404s the batch on an id that matches no row, writing nothing", async () => {
            await expect(driver.updateMany<Item>({
                path: "items",
                updates: [
                    { id: "a", values: { name: "ok" } },
                    { id: "nope", values: { name: "ghost" } }
                ],
            })).rejects.toMatchObject({ statusCode: 404 });

            expect((await rows()).find(r => r.id === "a")!.name).toBe("alpha");
        });

        it("runs beforeSave for each row", async () => {
            const seen: unknown[] = [];
            (itemsCollection as { callbacks?: unknown }).callbacks = {
                beforeSave: ({ values }: { values: Record<string, unknown> }) => {
                    seen.push(values.name);
                    return { ...values, name: String(values.name).toUpperCase() };
                }
            };
            registry.registerMultiple([itemsCollection]);

            await driver.updateMany<Item>({
                path: "items",
                updates: [{ id: "a", values: { name: "x" } }, { id: "b", values: { name: "y" } }],
            });

            expect(seen).toEqual(["x", "y"]);
            const after = await rows();
            expect(after.find(r => r.id === "a")!.name).toBe("X");
            expect(after.find(r => r.id === "b")!.name).toBe("Y");
        });
    });

    describe("deleteMany", () => {
        it("deletes every id", async () => {
            await driver.deleteMany({ path: "items", ids: ["a", "c"] });
            expect((await rows()).map(r => r.id)).toEqual(["b"]);
        });

        it("rolls back when one id matches no row", async () => {
            await expect(driver.deleteMany({
                path: "items",
                ids: ["a", "nope"],
            })).rejects.toMatchObject({ statusCode: 404 });

            // 'a' is still here: all-or-nothing, so a typo in a list of a
            // thousand ids does not delete the 999 before it.
            expect((await rows()).map(r => r.id)).toEqual(["a", "b", "c"]);
        });

        it("runs beforeDelete and afterDelete for every row", async () => {
            const before: unknown[] = [];
            const after: unknown[] = [];
            (itemsCollection as { callbacks?: unknown }).callbacks = {
                beforeDelete: ({ id }: { id: string | number }) => { before.push(id); },
                afterDelete: ({ id }: { id: string | number }) => { after.push(id); }
            };
            registry.registerMultiple([itemsCollection]);

            await driver.deleteMany({ path: "items", ids: ["a", "b"] });

            // The property that a single `DELETE ... WHERE id = ANY(...)` would
            // have quietly broken.
            expect(before).toEqual(["a", "b"]);
            expect(after).toEqual(["a", "b"]);
            expect((await rows()).map(r => r.id)).toEqual(["c"]);
        });

        it("rolls the batch back when a beforeDelete callback throws", async () => {
            (itemsCollection as { callbacks?: unknown }).callbacks = {
                beforeDelete: ({ id }: { id: string | number }) => {
                    if (id === "b") throw new Error("vetoed");
                }
            };
            registry.registerMultiple([itemsCollection]);

            await expect(driver.deleteMany({
                path: "items",
                ids: ["a", "b"],
            })).rejects.toThrow(/vetoed/);

            expect((await rows()).map(r => r.id)).toEqual(["a", "b", "c"]);
        });
    });

    /**
     * Two batches naming the same rows in opposite order each held a row the
     * other waited for, and Postgres ended one of them. A batch waiting for
     * its first row by key holds none of the others.
     */
    describe("a batch waits for its rows in key order, whatever order it names them in", () => {
        const update = (writer = driver) => writer.updateMany<Item>({ path: "items", updates: ["c", "b", "a"].map(id => ({ id, values: { name: "new" } })) });
        /** The batch, joined to its rows as the planner options leave it to. */
        const updatePlanned = async (options: string) => {
            const planned = new pg.Pool({ connectionString: container.connectionString, options });
            const db = drizzle(planned);
            await update(new PostgresBackendDriver(db, new RealtimeService(db, registry), registry)).finally(() => planned.end());
        };
        it.each<[string, () => Promise<unknown>, (() => unknown)?]>([
            ["deleteMany", () => driver.deleteMany({ path: "items", ids: ["c", "b", "a"] })],
            ["updateMany that looks the rows up one by one", () => updatePlanned("-c enable_hashjoin=off -c enable_mergejoin=off -c enable_seqscan=off")],
            ["updateMany that reads the table through", () => updatePlanned("-c enable_nestloop=off -c enable_mergejoin=off -c enable_indexscan=off"),
                () => admin.query("TRUNCATE public.items; INSERT INTO public.items (id, name, qty) VALUES ('c', 'charlie', 3), ('b', 'bravo', 2), ('a', 'alpha', 1)")],
            ["updateMany that sets different columns", () => driver.updateMany<Item>({
                path: "items",
                updates: [{ id: "c", values: { name: "new" } }, { id: "b", values: { qty: 9 } }, { id: "a", values: { name: "new" } }]
            })],
            ["updateMany with a hook", () => update(), () => {
                (itemsCollection as { callbacks?: unknown }).callbacks = { beforeSave: ({ values }: { values: unknown }) => values };
                registry.registerMultiple([itemsCollection]);
            }]
        ])("%s", async (_name, write, prepare) => {
            await prepare?.();
            await admin.query("BEGIN");
            await admin.query("SELECT 1 FROM public.items WHERE id = 'a' FOR UPDATE");
            const batch = write();
            try {
                await expect.poll(async () => (await pool.query(
                    "SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'"
                )).rows[0].n, { timeout: 10_000 }).toBe(1);
                expect((await admin.query("SELECT id FROM public.items WHERE id IN ('b', 'c') FOR UPDATE NOWAIT")).rows).toHaveLength(2);
            } finally {
                await admin.query("ROLLBACK");
            }
            await batch;
        });

        it("still names an id no row can have", async () => {
            await expect(driver.deleteMany({ path: "items", ids: ["a", "nope"] })).rejects.toThrow(/Delete 1 of 2/);
            expect(await rows()).toHaveLength(3);
        });
    });
});
