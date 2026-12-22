/**
 * E2E: `deleteWhere` on a table with a hook, for a caller whose policies let
 * them read and delete but not update.
 *
 * Postgres asks a row lock for the UPDATE policies too, so such a caller locks
 * nothing, and a row another write moves out of the filter while `beforeDelete`
 * runs must still be left alone. Two connections are needed to see it.
 *
 * Nothing waits for a length of time: the delete is held inside its hook until
 * the other write has committed.
 *
 * Requires Docker.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import { compileSchema } from "@corabase/common";
import { col, defineTable } from "@corabase/types";

import { createPostgresBootstrapper, createPostgresDatabaseConnection, openCorabase, type OpenedCorabase } from "../../src/index.js";
import { startPgContainer, stopPgContainer, type PgContainer } from "./pg-setup.js";

const log = defineTable("del_log", {
    columns: { id: col.integer().primaryKey().generatedByDefaultAsIdentity(), note: col.text() },
    rls: [{ operations: ["select", "insert"], access: "public" }]
});

/** What `beforeDelete` does besides noting the row: wait, in the test that races. */
let inHook: (id: string) => Promise<void> = async () => undefined;

const docs = defineTable("del_docs", {
    columns: {
        id: col.integer().primaryKey(),
        owner_id: col.text(),
        rev: col.integer()
    },
    hooks: {
        beforeDelete: async ({ id, context }) => {
            await context.data.table("del_log").create({ note: `delete ${id}` });
            await inHook(String(id));
        }
    },
    rls: [
        { operation: "select", access: "public" },
        { operation: "delete", ownerField: "owner_id" }
    ]
});

const tables = compileSchema([log, docs]);

let container: PgContainer;
let corabase: OpenedCorabase;

const asAda = async () => (await corabase.withAuth({ uid: "ada", roles: ["user"] })).data.table("del_docs");
const revs = () => corabase.sql("SELECT id, rev FROM public.del_docs ORDER BY id");
const notes = async () => (await corabase.sql("SELECT note FROM public.del_log ORDER BY id")).map(row => row.note);

beforeAll(async () => {
    container = await startPgContainer();
    const connection = createPostgresDatabaseConnection({ connectionString: container.connectionString });
    try {
        const bootstrapper = createPostgresBootstrapper({ connectionString: container.connectionString, connection: connection.db });
        const driver = await bootstrapper.initializeDriver({ tables, realtime: { subscribe: false, provision: false } });
        await bootstrapper.ensureTableSchema!(tables, driver);
        await bootstrapper.ensureRlsRuntime!(driver);
        await bootstrapper.ensureTablePolicies!(tables, driver);
        await bootstrapper.finalizeSecurityPosture!(driver);
    } finally {
        await connection.pool.end();
    }
    corabase = await openCorabase({ databaseUrl: container.connectionString, tables, pool: { max: 3 } });
}, 180_000);

beforeEach(async () => {
    inHook = async () => undefined;
    await corabase.sql("TRUNCATE public.del_docs, public.del_log");
    await corabase.sql("INSERT INTO public.del_docs (id, owner_id, rev) VALUES (1, 'ada', 1), (2, 'ada', 1), (3, 'ada', 5), (4, 'bo', 7)");
});

afterAll(async () => {
    await corabase?.close();
    if (container) await stopPgContainer(container.containerName);
}, 60_000);

describe("deleteWhere for a caller who may not update (E2E)", () => {
    it("leaves a row another write moved out of the filter, and what its hook wrote with it", async () => {
        inHook = async (id) => {
            if (id !== "1") return;
            // On another connection, committed before the hook goes on.
            await corabase.sql("UPDATE public.del_docs SET rev = 2 WHERE id = 1");
        };

        expect(await (await asAda()).deleteWhere({ where: { rev: ["==", 1] } })).toBe(1);
        expect(await revs()).toEqual([{ id: 1, rev: 2 }, { id: 3, rev: 5 }, { id: 4, rev: 7 }]);
        expect(await notes()).toEqual(["delete 2"]);
    });

    it("leaves a row another write deleted meanwhile", async () => {
        let gone = false;
        inHook = async () => {
            if (gone) return;
            gone = true;
            await corabase.sql("DELETE FROM public.del_docs WHERE id IN (1, 2)");
        };

        expect(await (await asAda()).deleteWhere({ where: { rev: ["==", 1] } })).toBe(0);
        expect(await notes()).toEqual([]);
    });

    it("leaves a row the caller may read but not delete, and runs no hook for it", async () => {
        expect(await (await asAda()).deleteWhere({ where: { rev: [">=", 5] } })).toBe(1);
        expect((await revs()).map(row => row.id)).toEqual([1, 2, 4]);
        expect(await notes()).toEqual(["delete 3"]);
    });

    it("deletes for a role that holds no UPDATE privilege on the table at all", async () => {
        const [{ grantee }] = await corabase.sql(
            "SELECT DISTINCT grantee FROM information_schema.role_table_grants WHERE table_name = 'del_docs' AND privilege_type = 'UPDATE' AND grantee = 'cora_user'"
        );
        await corabase.sql(`REVOKE UPDATE ON public.del_docs FROM ${String(grantee)}`);
        try {
            expect(await (await asAda()).deleteWhere({ where: { rev: ["==", 1] } })).toBe(2);
        } finally {
            await corabase.sql(`GRANT UPDATE ON public.del_docs TO ${String(grantee)}`);
        }
    });
});
