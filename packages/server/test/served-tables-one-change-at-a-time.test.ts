import { afterEach, beforeEach, describe, expect, it } from "@jest/globals";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Hono } from "hono";
import type {
    BackendBootstrapper, CompiledTable, ReintrospectOutcome, SchemaChangePlan, SQLAdmin, TableHooks, TableRefreshOutcome
} from "@corabase/types";

import { initializeCorabaseBackend } from "../src/init";
import type { HonoEnv } from "../src/api/types";
import { fakeBootstrapper, fakeDataDriver, idleServer } from "./helpers/server-b-fakes";
import { generateAccessToken } from "../src/auth/jwt";
import { writeSchemaFixture } from "./helpers/schema-source-fixture";
import { compileTables, plainTable } from "./helpers/tables";

/**
 * What a server serves changes for three reasons: a live edit, a notice that
 * the database changed, and a reload somebody asked for. Each takes the
 * declarations as they are when its turn comes, one after the other.
 *
 * An edit's own DDL sends the notice, so the re-read ran beside the edit: it
 * took the declarations before the edit and served them after it. A column
 * just made private was answered again.
 */

const JWT_SECRET = "served-tables-one-change-secret-1234567890";
const BOOTS_A_BACKEND = 30_000;
const masked: TableHooks = { afterRead: ({ values }) => ({ ...values, body: "[masked]" }) };

let fixture: ReturnType<typeof writeSchemaFixture>;
let stop: (() => Promise<void>) | undefined;
const originalNodeEnv = process.env.NODE_ENV;

beforeEach(() => {
    process.env.NODE_ENV = "development";
    fixture = writeSchemaFixture();
    fs.writeFileSync(path.join(fixture.root, "corabase.json"), "{}\n");
    const git = (...args: string[]) => execFileSync("git", args, { cwd: fixture.root, stdio: "pipe" });
    git("init", "-q");
    git("add", "-A");
    git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "init");
});

afterEach(async () => {
    await stop?.();
    stop = undefined;
    process.env.NODE_ENV = originalNodeEnv;
    fixture.cleanup();
});

/** A driver's tables: read back one read at a time, as the Postgres driver does, each read as slow as `gate`. */
class DriverTables {
    readonly served = new Map<string, CompiledTable>();
    reads = 0;
    failing = 0;
    gate: Promise<unknown> = Promise.resolve();
    private inFlight: Promise<unknown> = Promise.resolve();

    setTableHooks(slug: string, hooks: TableHooks): boolean {
        const table = this.served.get(slug);
        if (table) this.served.set(slug, { ...table, hooks });
        return table !== undefined;
    }

    refreshTables(tables: readonly CompiledTable[]): Promise<TableRefreshOutcome> {
        const run = this.inFlight.then(async (): Promise<TableRefreshOutcome> => {
            this.reads++;
            await this.gate;
            if (this.failing > 0) {
                this.failing--;
                throw new Error("timeout exceeded when trying to connect");
            }
            this.served.clear();
            for (const table of tables) this.served.set(table.descriptor.slug, table);
            return { status: "served" };
        });
        this.inFlight = run.catch(() => undefined);
        return run;
    }

    async reintrospectTables(): Promise<ReintrospectOutcome> {
        const { tables } = compileTables([plainTable("notes")]);
        await this.refreshTables(tables);
        return { status: "served", tables: [...tables], descriptors: tables.map(table => table.descriptor), unprotectedTables: [] };
    }
}

async function boot(registry: DriverTables, options: { declared: boolean }) {
    const said = { notice: () => undefined as void };
    const plan: SchemaChangePlan = {
        files: [],
        statements: ['ALTER TABLE "public"."posts" ADD COLUMN "subtitle" text;'],
        classified: { changes: [], verdict: "safe", applicable: true },
        message: "feat(schema): a subtitle\n"
    };
    const admin: SQLAdmin & { planSchemaChange(): Promise<SchemaChangePlan> } = {
        planSchemaChange: async () => plan,
        executeSql: async () => [],
        listen: async (channel, onNotify) => {
            if (channel === "cora_schema_changed") said.notice = () => onNotify("");
            return async () => undefined;
        }
    };
    const driver = Object.assign(fakeDataDriver({ admin }), { registry });
    const introspected = options.declared ? undefined : await registry.reintrospectTables();
    const bootstrapper: BackendBootstrapper = fakeBootstrapper({
        driver,
        tables: introspected?.status === "served" ? introspected.descriptors : undefined,
        refreshTables: tables => registry.refreshTables(tables),
        reintrospectTables: () => registry.reintrospectTables()
    }, {
        getAdmin: () => admin,
        async initializeAuth() {
            const authRepository = {
                getUserRoleIds: async (uid: string) => (uid === "admin-1" ? ["admin"] : []),
                getTokensValidAfter: async () => undefined
            };
            return { userService: authRepository, authRepository };
        }
    });
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: idleServer(),
        ...(options.declared ? { schemaDir: fixture.dir } : {}),
        cronPersistence: false,
        auth: { jwtSecret: JWT_SECRET },
        bootstrappers: [bootstrapper]
    });
    stop = () => backend.shutdown(0);
    // The read made once the server listens.
    await until(() => registry.reads >= (options.declared ? 1 : 2));
    return { app, backend, notice: () => said.notice() };
}

async function until(settled: () => boolean, ms = 8_000): Promise<void> {
    for (const end = Date.now() + ms; !settled() && Date.now() < end;) await new Promise(resolve => setTimeout(resolve, 20));
}

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

async function addSubtitle(app: Hono<HonoEnv>): Promise<number> {
    const applied = await app.request("/api/admin/schema/apply", {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${await generateAccessToken("admin-1", ["admin"])}` },
        body: JSON.stringify({ patches: [{ op: "addColumn", table: "posts", key: "subtitle", column: { type: { kind: "text" } } }] })
    });
    return applied.status;
}

const columnsOf = (table: CompiledTable | undefined) => table?.descriptor.columns.map(column => column.key);

describe("what a server serves changes one change at a time", () => {
    it("keeps a live edit when the notice of its own DDL is read while it is being served", async () => {
        const registry = new DriverTables();
        const { app, notice } = await boot(registry, { declared: true });
        const before = registry.reads;
        let open = (): void => undefined;
        registry.gate = new Promise<void>(resolve => { open = resolve; });

        const applying = addSubtitle(app);
        await until(() => registry.reads > before);
        notice();
        await pause(400);
        open();
        expect(await applying).toBe(200);
        await until(() => registry.reads >= before + 2);
        await pause(100);

        expect(registry.reads).toBe(before + 2);
        expect(columnsOf(registry.served.get("posts"))).toContain("subtitle");
    }, BOOTS_A_BACKEND);

    it("keeps the hooks attached while the tables are being read again", async () => {
        const registry = new DriverTables();
        const { backend, notice } = await boot(registry, { declared: true });
        const before = registry.reads;
        let open = (): void => undefined;
        registry.gate = new Promise<void>(resolve => { open = resolve; });
        notice();
        await until(() => registry.reads > before);
        backend.setTableHooks("posts", masked);
        open();
        await pause(100);

        expect(registry.served.get("posts")?.hooks?.afterRead).toBe(masked.afterRead);
    }, BOOTS_A_BACKEND);

    it("keeps the hooks attached to a table found in the database when the database changes", async () => {
        const registry = new DriverTables();
        const { backend, notice } = await boot(registry, { declared: false });
        backend.setTableHooks("notes", masked);
        const before = registry.reads;
        notice();
        await until(() => registry.reads > before);
        await pause(100);

        expect(registry.served.get("notes")?.hooks?.afterRead).toBe(masked.afterRead);
    }, BOOTS_A_BACKEND);

    it("reads the tables again until a read succeeds, when one fails", async () => {
        const registry = new DriverTables();
        const { notice } = await boot(registry, { declared: true });
        await pause(100);
        const before = registry.reads;
        registry.served.clear();
        registry.failing = 2;
        notice();
        await until(() => registry.served.size > 0);

        expect(registry.reads).toBe(before + 3);
        expect(columnsOf(registry.served.get("posts"))).toContain("title");
        // And then it is quiet.
        await pause(1_500);
        expect(registry.reads).toBe(before + 3);
    }, BOOTS_A_BACKEND);
});
