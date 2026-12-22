import { describe, expect, it } from "@jest/globals";
import type { SQLAdmin } from "@corabase/types";
import { missingBaasCatalogTables } from "../src/baas/catalog-ddl";
import { createStoragePoliciesStore } from "../src/baas/storage-policies-store";
import { createWebhooksStore } from "../src/baas/webhooks-store";
import { createRolesStore } from "../src/baas/roles-and-crons-store";
import { WebhookDispatcher } from "../src/services/webhook-service";

/**
 * A backend that provisions nothing, on a database `cora db push` made: none of
 * the zero-code catalog's tables is there, and the driver's error is the cause
 * of the one Drizzle throws. It used to fail the boot.
 */
describe("a database without the zero-code catalog", () => {
    const failing = (code: string): SQLAdmin => ({
        executeSql: async () => { throw new Error("Failed query: SELECT …", { cause: Object.assign(new Error("does not exist"), { code }) }); }
    });

    it.each(["42P01", "3F000"])("reads as empty (%s)", async (code) => {
        const policies = createStoragePoliciesStore(failing(code));
        await expect(policies.reload()).resolves.toBeUndefined();
        expect(policies.hasEnabledPolicies()).toBe(false);
        await expect(createWebhooksStore(failing(code), new WebhookDispatcher()).list()).resolves.toEqual([]);
        await expect(createRolesStore(failing(code)).list()).resolves.toEqual([]);
    });

    it("still says what else is wrong", async () => {
        await expect(createStoragePoliciesStore(failing("42501")).reload()).rejects.toThrow("Failed query");
    });

    it("is named, table by table", async () => {
        const asked: unknown[] = [];
        const admin: SQLAdmin = { executeSql: async (_sql, options) => { asked.push(...options?.params ?? []); return [{ name: "roles" }, { name: "webhooks" }]; } };
        expect(await missingBaasCatalogTables(admin)).toEqual(["cora.roles", "cora.webhooks"]);
        expect(asked).toEqual([["table_meta", "storage_policies", "webhooks", "cron_jobs", "roles"]]);
    });
});
