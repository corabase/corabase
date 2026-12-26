/**
 * A shutdown sends the webhook deliveries this process holds in memory.
 *
 * Without the job queue a delivery is an entry in a list. A deploy ended the
 * process with the list still in it, and the receiver was never told of the
 * last writes; nothing said so either.
 */
import { afterEach, describe, expect, it, jest } from "@jest/globals";
import { Hono } from "hono";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { BackendBootstrapper, DataDriver, InitializedDriver, SQLAdmin } from "@corabase/types";
import { initializeCorabaseBackend } from "../src/index";
import { createShutdown } from "../src/init/shutdown";
import { WebhookDispatcher } from "../src/services/webhook-service";
import { _resetCorabaseMock } from "../src/singleton";
import { logger } from "../src/utils/logger";
import type { HonoEnv } from "../src/api/types";
import { tablesFrom } from "./helpers/tables";

let receiver: Server | undefined;

afterEach(async () => {
    jest.restoreAllMocks();
    receiver?.closeAllConnections();
    receiver?.close();
    receiver = undefined;
    _resetCorabaseMock();
});

/** A receiver that answers after `delayMs`, and the ids it has answered for. */
async function receiving(delayMs: number): Promise<{ url: string; answered: string[] }> {
    const answered: string[] = [];
    receiver = createServer((req, res) => {
        let body = "";
        req.on("data", chunk => { body += String(chunk); });
        req.on("end", () => setTimeout(() => {
            const sent: { record?: { id?: string } } = JSON.parse(body);
            answered.push(sent.record?.id ?? "?");
            res.end("ok");
        }, delayMs));
    });
    await new Promise<void>(resolve => receiver?.listen(0, "127.0.0.1", resolve));
    const address = receiver.address() as AddressInfo;
    return { url: `http://127.0.0.1:${address.port}/`, answered };
}

function dispatcherTo(url: string): WebhookDispatcher {
    const webhooks = new WebhookDispatcher({ allowPrivateNetworks: true });
    webhooks.setWebhooks([{ id: "w1", table: "orders", events: ["INSERT"], url, enabled: true }]);
    return webhooks;
}

describe("shutting down with webhook deliveries in memory", () => {
    it("waits for the ones still queued", async () => {
        const { url, answered } = await receiving(50);
        const webhooks = dispatcherTo(url);
        for (const id of ["a", "b", "c"]) webhooks.enqueueEntityChange("orders", "INSERT", id, { id }, null);

        await createShutdown({ webhooks, realtimeServices: {} })(5_000);
        expect(answered).toEqual(["a", "b", "c"]);
    });

    it("sends the delivery of a request that was still being answered", async () => {
        const { url, answered } = await receiving(20);
        const webhooks = dispatcherTo(url);
        const server = createServer((_req, res) => setTimeout(() => {
            webhooks.enqueueEntityChange("orders", "INSERT", "late", { id: "late" }, null);
            res.end("saved");
        }, 100));
        await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
        const { port } = server.address() as AddressInfo;
        const request = fetch(`http://127.0.0.1:${port}/`).then(res => res.text());
        await new Promise(resolve => setTimeout(resolve, 30));

        await createShutdown({ server, webhooks, realtimeServices: {} })(5_000);
        expect(await request).toBe("saved");
        expect(answered).toEqual(["late"]);
    });

    it("gives up inside its budget, and says so", async () => {
        const { url } = await receiving(60_000);
        const webhooks = dispatcherTo(url);
        webhooks.enqueueEntityChange("orders", "INSERT", "a", { id: "a" }, null);
        const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);

        const started = Date.now();
        await createShutdown({ webhooks, realtimeServices: {} })(600);
        expect(Date.now() - started).toBeLessThan(600);
        expect(warn.mock.calls.map(call => String(call[0]))).toEqual([expect.stringMatching(/webhook deliveries/)]);
    });

    it("is what the backend's own shutdown does", async () => {
        const flush = jest.spyOn(WebhookDispatcher.prototype, "flush");
        const admin: SQLAdmin = { executeSql: async () => [] };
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
        const backend = await initializeCorabaseBackend({
            app: new Hono<HonoEnv>(),
            server: createServer(),
            ...tablesFrom([{ name: "orders", slug: "orders", table: "orders", properties: { id: { name: "ID", type: "string", isId: "uuid" } } }]),
            bootstrappers: [bootstrapper],
            auth: { jwtSecret: "webhook-flush-test-jwt-secret-0123456789" },
            cronPersistence: false
        });
        await backend.shutdown(1_000);
        expect(flush).toHaveBeenCalledTimes(1);
    });
});
