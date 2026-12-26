import { afterEach, describe, expect, it } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";

import { BranchService } from "../src/services/BranchService";
import { DatabasePoolManager } from "../src/databasePoolManager";
import { CoraSchemaConflictError, readCoraSchemaState } from "../src/schema/legacy-schema";

/**
 * The branch registry lives where the framework's schema is. A database still
 * on the pre-0.40 `rebase` schema keeps it in `rebase.branches`, as 0.39 did,
 * and the move to `cora` carries it along. Before, `cora db branch create |
 * delete | prune` ran `CREATE SCHEMA IF NOT EXISTS cora` on such a database:
 * a `cora` holding only `branches` beside the `rebase` holding every user row,
 * after which every boot, push and migrate refused with a schema conflict.
 */
const open: PGlite[] = [];

afterEach(async () => {
    await Promise.all(open.splice(0).map(db => db.close()));
});

async function database(setup: string): Promise<{ pglite: PGlite; service: BranchService }> {
    const pglite = new PGlite();
    open.push(pglite);
    if (setup) await pglite.exec(setup);
    const db = drizzle(pglite);
    // `ensureBranchMetadataTable`, `hasBranchRegistry` and the registry reads
    // touch only the registry connection; the pool manager is never asked.
    const service = new BranchService(db, new DatabasePoolManager("postgres://localhost:1/app"));
    return { pglite, service };
}

async function rows(pglite: PGlite, text: string): Promise<Record<string, unknown>[]> {
    const result = await pglite.query<Record<string, unknown>>(text);
    return result.rows;
}

const LEGACY = `
    CREATE SCHEMA rebase;
    CREATE TABLE rebase.users (id int PRIMARY KEY, email text);
    CREATE TABLE rebase.schema_meta (key text PRIMARY KEY, value text);
    INSERT INTO rebase.users VALUES (1, 'a@x.test'), (2, 'b@x.test');
`;

describe("the branch registry on a database still on the rebase schema", () => {
    it("is kept in rebase.branches, and no cora schema is created beside rebase", async () => {
        const { pglite, service } = await database(LEGACY);

        await service.ensureBranchMetadataTable();

        const run = async (text: string) => rows(pglite, text);
        expect((await readCoraSchemaState(run)).state).toBe("legacy");
        const [where] = await rows(pglite, `
            SELECT to_regnamespace('cora') IS NOT NULL AS cora,
                   to_regclass('rebase.branches') IS NOT NULL AS legacy_registry
        `);
        expect(where).toEqual({ cora: false, legacy_registry: true });
        expect(await service.hasBranchRegistry()).toBe(true);
    });

    it("reads and forgets the branches 0.39 registered in rebase.branches", async () => {
        const { pglite, service } = await database(`${LEGACY}
            CREATE TABLE rebase.branches (
                name TEXT PRIMARY KEY, db_name TEXT NOT NULL UNIQUE, parent_db TEXT NOT NULL,
                created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), metadata JSONB DEFAULT '{}'
            );
            INSERT INTO rebase.branches (name, db_name, parent_db) VALUES ('feature', 'rb_feature', 'app');
        `);

        expect(await service.hasBranchRegistry()).toBe(true);
        const info = await service.getBranchInfo("feature");
        expect(info?.database).toBe("rb_feature");
        expect((await service.pruneCandidates()).rows.map(row => row.name)).toEqual(["feature"]);

        await service.forgetBranchRow("feature");
        expect(await rows(pglite, "SELECT name FROM rebase.branches")).toEqual([]);
        expect((await readCoraSchemaState(async (text) => rows(pglite, text))).state).toBe("legacy");
    });

    it("refuses a database that holds both schemas, and creates nothing", async () => {
        const { pglite, service } = await database(`${LEGACY} CREATE SCHEMA cora;`);

        await expect(service.ensureBranchMetadataTable()).rejects.toBeInstanceOf(CoraSchemaConflictError);
        const [where] = await rows(pglite, `
            SELECT to_regclass('cora.branches') IS NOT NULL AS cora_registry,
                   to_regclass('rebase.branches') IS NOT NULL AS legacy_registry
        `);
        expect(where).toEqual({ cora_registry: false, legacy_registry: false });
    });
});

describe("the branch registry on a database on the cora schema", () => {
    it("is kept in cora.branches on a fresh database", async () => {
        const { pglite, service } = await database("");

        await service.ensureBranchMetadataTable();

        const [where] = await rows(pglite, "SELECT to_regclass('cora.branches') IS NOT NULL AS present");
        expect(where).toEqual({ present: true });
        expect(await service.hasBranchRegistry()).toBe(true);
    });

    it("is kept in cora.branches beside the compatibility schema", async () => {
        const { pglite, service } = await database(`
            CREATE SCHEMA cora;
            CREATE TABLE cora.users (id int PRIMARY KEY);
            CREATE SCHEMA rebase;
            COMMENT ON SCHEMA rebase IS 'corabase:compat — the names Corabase used before 0.40';
        `);

        await service.ensureBranchMetadataTable();

        const [where] = await rows(pglite, `
            SELECT to_regclass('cora.branches') IS NOT NULL AS cora_registry,
                   to_regclass('rebase.branches') IS NOT NULL AS legacy_registry
        `);
        expect(where).toEqual({ cora_registry: true, legacy_registry: false });
    });
});

describe("the schema-conflict refusal", () => {
    it("never tells the user to drop a schema, and says how to tell which one holds the rows", () => {
        const message = new CoraSchemaConflictError().message;
        expect(message).not.toMatch(/\bdrop\b/i);
        expect(message).toContain("cora db schema-rename");
        expect(message).toContain("ALTER SCHEMA");
        expect(message).toContain("pg_tables");
    });
});
