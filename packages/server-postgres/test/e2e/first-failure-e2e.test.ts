/**
 * E2E: a write whose transaction a statement aborted is answered with what that
 * statement failed on.
 *
 * A queue insert a hook does not wait for fails on a full disk. What the hook
 * does next is refused because the transaction is aborted, and the savepoint it
 * would go back to was never set: `3B001`, a fault of nobody's, told to the
 * caller as 500 INTERNAL_ERROR where the database had no disk space left.
 *
 * Requires Docker.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { drizzle } from "drizzle-orm/node-postgres";
import pg from "pg";
import { compileSchema } from "@corabase/common";
import { declaredErrorAnswer } from "@corabase/server";
import { col, defineTable, type TableHookContext } from "@corabase/types";

import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";
import { createPostgresBootstrapper, openCorabase, type OpenedCorabase } from "../../src/index.js";
import { currentWriteScope } from "../../src/services/write-transaction-scope.js";
import { databaseStateRefusal, extractPgError } from "../../src/utils/pg-error-utils.js";

type Data = TableHookContext["data"];
/** What the hook under test does. */
let hook: (data: Data) => Promise<unknown>;
const ORDERS = compileSchema([
    defineTable("orders", {
        columns: { id: col.integer().primaryKey(), note: col.text() },
        rls: "admin-only",
        hooks: { afterSave: async ({ context }) => { await hook(context.data); } }
    }),
    defineTable("audit", { columns: { id: col.integer().primaryKey(), note: col.text().notNull() }, rls: "admin-only" })
]);

/** How REST answers a failed write: as the error says, or by the state of the database. */
const answered = (error: unknown) => declaredErrorAnswer(error) ?? databaseStateRefusal(error);
/** A statement of the server's own on the write's transaction, as a queue sends its insert, on a disk that is full. */
const enqueue = () => currentWriteScope()!.exec("INSERT INTO public.full_disk VALUES (1)");

describe("a write aborted by a statement its hook did not wait for", () => {
    let container: PgContainer;
    let corabase: OpenedCorabase;

    beforeAll(async () => {
        container = await startPgContainer();
        const url = container.connectionString;
        const pool = new pg.Pool({ connectionString: url, max: 1 });
        const bootstrapper = createPostgresBootstrapper({ connectionString: url, connection: drizzle(pool) });
        const driverResult = await bootstrapper.initializeDriver({ tables: ORDERS, realtime: { subscribe: false, provision: false } });
        await bootstrapper.ensureTableSchema!(ORDERS, driverResult);
        await bootstrapper.ensureRlsRuntime!(driverResult);
        await bootstrapper.ensureTablePolicies!(ORDERS, driverResult);
        await bootstrapper.finalizeSecurityPosture!(driverResult);
        await pool.query(`CREATE TABLE public.full_disk (id integer);
            CREATE FUNCTION public.no_space() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'could not extend file' USING ERRCODE = '53100'; END $$;
            CREATE TRIGGER no_space BEFORE INSERT ON public.full_disk FOR EACH ROW EXECUTE FUNCTION public.no_space();
            GRANT INSERT ON public.full_disk TO PUBLIC`);
        await pool.end();
        corabase = await openCorabase({ databaseUrl: url, tables: ORDERS, pool: { max: 1 } });
    }, 120_000);
    afterAll(async () => {
        await corabase?.close();
        if (container) await stopPgContainer(container.containerName);
    }, 60_000);
    beforeEach(async () => { await corabase.sql("DELETE FROM orders"); });

    const refusal = async () => {
        const failed: unknown = await corabase.dataAsAdmin.orders.create({ id: 1, note: "a" }).then(() => undefined, (error: unknown) => error);
        expect(await corabase.sql("SELECT * FROM orders")).toEqual([]);
        return failed;
    };

    it("says what it failed on, not that the next savepoint was not there", async () => {
        hook = async (data) => {
            void enqueue().catch(() => undefined);
            await data.audit.create({ id: 1, note: "a" });
        };
        expect(answered(await refusal())).toMatchObject({ code: "DATABASE_DISK_FULL" });
    });

    it("says so too when nothing else was sent before the commit", async () => {
        hook = async () => { void enqueue().catch(() => undefined); };
        expect(answered(await refusal())).toMatchObject({ code: "DATABASE_DISK_FULL" });
    });

    it("does not name a failure that was undone on its own", async () => {
        hook = async (data) => {
            await data.audit.create({ id: 1, note: "a" });
            await data.audit.create({ id: 1, note: "a second" }).catch(() => undefined);
            void enqueue().catch(() => undefined);
            await data.audit.create({ id: 2, note: "a" });
        };
        expect(extractPgError(await refusal())).toMatchObject({ code: "53100" });
    });

    it("leaves a refusal of the application's as it is", async () => {
        hook = async (data) => {
            void enqueue().catch(() => undefined);
            await data.audit.create({ id: 1, note: "a" }).catch((cause: unknown) => { throw Object.assign(new Error("no", { cause }), { status: 409, code: "NOT_NOW", name: "CorabaseApiError" }); });
        };
        expect(await refusal()).toMatchObject({ code: "NOT_NOW" });
    });
});
