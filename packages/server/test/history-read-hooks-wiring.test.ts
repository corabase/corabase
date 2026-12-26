import { describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { createServer } from "node:http";
import {
    col,
    defineTable,
    type AuthenticatedUser,
    type BackendBootstrapper,
    type TableHooks,
    type TableRegistryInterface
} from "@corabase/types";
import type { HonoEnv } from "../src/api/types";
import { createCustomAuthAdapter } from "../src/auth/custom-auth-adapter";
import type { HistoryService } from "../src/history/history-routes";
import { initializeCorabaseBackend } from "../src/init";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { historyEntry } from "./helpers/history";

/**
 * An administrator the rules let read every row is served the entries of the
 * earlier rows a key named too — unless a `beforeQuery` hook may narrow what
 * they read. The table's descriptor says so only of a hook the table declares;
 * a global one (`initializeCorabaseBackend({ hooks })`) and one attached with
 * `backend.setTableHooks` are known to the backend alone, so these drive the
 * entrypoint: what the route is told is the thing under test.
 */

const ACCOUNTS: Record<string, AuthenticatedUser> = {
    admin: { uid: "root", email: "root@example.test", roles: ["admin"], isAdmin: true },
    service: { uid: "service", email: "service@example.test", roles: ["admin"], isAdmin: true }
};

/** Row "k" was Ann's, was deleted for good, and is Bob's now. */
const bobs = historyEntry({ id: "2", table_name: "notes", entity_id: "k", action: "create", values: { id: "k", body: "bob" } });
const anns = historyEntry({ id: "1", table_name: "notes", entity_id: "k", action: "create", values: { id: "k", body: "ann" } });
const historyService: HistoryService = {
    fetchHistory: async (_table, _id, { life }) => (life ? { data: [bobs], total: 1 } : { data: [bobs, anns], total: 2 }),
    fetchHistoryEntry: async (id, life) => [bobs, ...(life ? [] : [anns])].find(entry => entry.id === id) ?? null
};

const tableRegistry: TableRegistryInterface = { getTable: () => undefined, setGlobalHooks: () => undefined };

const bootstrapper: BackendBootstrapper = {
    type: "fake",
    isDefault: true,
    initializeDriver: async () => ({
        driver: fakeDataDriver({
            fetchOne: async () => ({ id: "k", body: "bob" }),
            serveStoredRows: async (_path: string, rows: Record<string, unknown>[]) => rows
        }),
        tableRegistry,
        internals: {}
    }),
    initializeHistory: async () => ({ historyService })
};

async function boot(hooks?: TableHooks) {
    const app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        tables: [defineTable("notes", { columns: { id: col.text().primaryKey(), body: col.text() }, history: true, rls: "admin-only" })],
        bootstrappers: [bootstrapper],
        cronPersistence: false,
        history: true,
        auth: createCustomAuthAdapter({
            serviceKey: "service",
            verifyRequest: async request => ACCOUNTS[request.headers.get("authorization")?.slice("Bearer ".length) ?? ""] ?? null
        }),
        ...(hooks ? { hooks } : {})
    });
    const ask = (who: string, path = "", method = "GET") =>
        app.request(`/api/data/notes/k/history${path}`, { method, headers: { authorization: `Bearer ${who}` } });
    const seen = async (who: string) => {
        const response = await ask(who);
        expect(response.status).toBe(200);
        const { data } = await response.json() as { data: { values: { body: string } }[] };
        return data.map(entry => entry.values.body);
    };
    return { backend, ask, seen };
}

const narrowing: TableHooks = { beforeQuery: () => undefined };

describe("the history an administrator is served, by the read hooks of the backend", () => {
    it("is every row's under the key when no hook narrows reads", async () => {
        const { seen } = await boot({ afterSave: () => undefined });
        expect(await seen("admin")).toEqual(["bob", "ann"]);
    });

    it("is the present row's under a global `beforeQuery`, and an earlier row's entry cannot be put back", async () => {
        const { seen, ask } = await boot(narrowing);
        expect(await seen("admin")).toEqual(["bob"]);
        expect((await ask("admin", "/1/revert", "POST")).status).toBe(404);
        // The server's own credential reads the history table itself.
        expect(await seen("service")).toEqual(["bob", "ann"]);
    });

    it("is the present row's from the moment `setTableHooks` attaches a `beforeQuery`", async () => {
        const { backend, seen } = await boot();
        expect(await seen("admin")).toEqual(["bob", "ann"]);
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        backend.setTableHooks("notes", narrowing);
        warn.mockRestore();
        expect(await seen("admin")).toEqual(["bob"]);
    });
});
