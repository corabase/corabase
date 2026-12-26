/**
 * Every role hears a change to the catalog made on another process.
 *
 * A webhook, a role or a policy edited in Studio is a row in `cora`, and each
 * process keeps its own copy of them. A `functions` process did not listen, so
 * until it was restarted its functions' writes fired no new webhook — and kept
 * firing a removed one — and ran under the scopes a role used to grant. Nor did
 * a worker that runs the job queue and no crons, which is what sends the
 * webhooks.
 */
import { afterEach, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import { createServer } from "node:http";
import type { BackendBootstrapper, DataDriver, InitializedDriver, SQLAdmin } from "@corabase/types";
import { initializeCorabaseBackend } from "../src/index";
import { _resetCorabaseMock } from "../src/singleton";
import { resolveRole, type RoleEnv } from "../src/boot/role";
import type { HonoEnv } from "../src/api/types";
import { tablesFrom } from "./helpers/tables";
import { patiently } from "./helpers/patiently";

/** A database that records who listens to it, and counts the reads of the webhooks. */
function database() {
    const state = { webhookReads: 0, notify: undefined as (() => void) | undefined };
    const admin: SQLAdmin = {
        executeSql: async (sql: string) => {
            if (/FROM "cora"\."webhooks"/.test(sql)) state.webhookReads++;
            return [];
        },
        listen: async (channel, onNotify) => {
            if (channel === "cora_schema_changed") state.notify = () => onNotify("");
            return async () => undefined;
        }
    };
    const driver: DataDriver & { withAuth(): Promise<DataDriver> } = {
        fetchCollection: async () => [],
        fetchOne: async () => undefined,
        save: async () => ({}),
        delete: async () => undefined,
        checkUniqueField: async () => true,
        withAuth: async () => driver,
        admin
    };
    const bootstrapper: BackendBootstrapper = {
        type: "fake",
        isDefault: true,
        initializeDriver: async (): Promise<InitializedDriver> => ({ driver, tables: undefined, internals: {} }),
        initializeAuth: async () => ({ userService: {}, authRepository: {} }),
        getAdmin: () => admin
    };
    return { state, bootstrapper };
}

let stop: (() => Promise<void>) | undefined;

afterEach(async () => {
    await stop?.();
    stop = undefined;
    _resetCorabaseMock();
});

describe("a change to the catalog reaches", () => {
    it.each<[string, RoleEnv]>([
        ["a functions process", { CORABASE_ROLE: "functions" }],
        ["an api process", { CORABASE_ROLE: "api" }],
        ["a worker", { CORABASE_ROLE: "worker" }],
        ["a worker that runs the jobs and no crons", { CORABASE_ROLE: "worker", CORABASE_CRON_SCHEDULER: false }]
    ])("%s", async (_name, env) => {
        const { state, bootstrapper } = database();
        const { surfaces, ownership } = resolveRole({ CORABASE_MIGRATE_ON_BOOT: "none", ...env });
        const backend = await initializeCorabaseBackend({
            app: new Hono<HonoEnv>(),
            server: createServer(),
            ...tablesFrom([{ name: "widgets", slug: "widgets", table: "widgets", properties: { id: { name: "ID", type: "string", isId: "uuid" } } }]),
            bootstrappers: [bootstrapper],
            auth: { jwtSecret: "live-catalog-test-jwt-secret-0123456789" },
            cronPersistence: false,
            jobs: { enabled: true },
            surfaces,
            ownership
        });
        stop = () => backend.shutdown(0);

        const before = state.webhookReads;
        expect(state.notify).toBeDefined();
        state.notify?.();
        await new Promise(resolve => setTimeout(resolve, 300));
        await patiently(() => expect(state.webhookReads).toBe(before + 1));
    });
});
