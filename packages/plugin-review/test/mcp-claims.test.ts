/** @jest-environment node */
/**
 * The review tools on `/mcp`, for a table whose tenant is a custom claim: the
 * caller's claims, which the auth adapter knows and an MCP token does not
 * carry, reach the queue as they reach the data tools.
 */
import { beforeAll, describe, expect, it } from "@jest/globals";
import { compileTables } from "@corabase/common";
import { col, defineTable, type AuthAdapter } from "@corabase/types";
import { configureJwt } from "../../server/src/auth/jwt";
import { dataVocabularyFor } from "../../server/src/mcp/oauth-metadata";
import { buildApp, connectedClient, JWT_SECRET, rpc, stubDriver } from "../../server/test/helpers/mcp-harness";
import { reviewTools, type ReviewConfig, type StagedChange } from "../src/server";

const TABLES = compileTables([defineTable("orders", {
    columns: { id: col.uuid().primaryKey().defaultRandom(), org: col.text(), name: col.text() },
    tenant: { field: "org", from: { claim: "org_id" } },
    rls: [{ name: "staff", operations: ["select", "insert", "update", "delete"], roles: ["ops"] }]
})]);

const REVIEW: ReviewConfig = { collections: { orders: { mode: "staged-table", agentRoles: ["ops"], reviewerRoles: ["ops"] } } };

const CHANGE: StagedChange = {
    id: "00000000-0000-4000-8000-000000000001",
    collection_slug: "orders",
    operation: "insert",
    target_record_id: null,
    before_data: null,
    proposed_data: { name: "A", org: "acme" },
    status: "pending",
    actor_type: "api_key",
    actor_id: "k",
    actor_label: "k",
    reason: "r",
    reviewed_by: null,
    reviewed_at: null,
    review_note: null,
    created_at: "2026-12-22T00:00:00.000Z"
};

/** The staging table, holding one change of tenant acme and keeping what is proposed. */
async function sql(query: string, params: unknown[] = []): Promise<Record<string, unknown>[]> {
    const text = query.replace(/\s+/g, " ").trim();
    if (text.startsWith("INSERT")) {
        const proposed: unknown = typeof params[5] === "string" ? JSON.parse(params[5]) : params[5];
        return [{ ...CHANGE, proposed_data: proposed }];
    }
    if (text.includes("count(*)")) return [{ total: 1 }];
    return text.startsWith("SELECT") ? [{ ...CHANGE }] : [];
}

/** Calls a review tool as a connected assistant whose person's account carries `claims`. */
async function called(claims: Record<string, unknown> | undefined, name: string, args: Record<string, unknown>) {
    const authAdapter: AuthAdapter = {
        id: "test",
        verifyRequest: async () => null,
        getCapabilities: () => ({
            hasBuiltInAuthRoutes: false, emailPasswordLogin: false, registrationEnabled: false, passwordReset: false, adminPasswordReset: false,
            sessionManagement: false, profileUpdate: false, emailVerification: false, magicLink: false, anonymousLogin: false, enabledProviders: []
        }),
        resolveUser: async () => ({ uid: "user-1", email: "", roles: ["ops"], isAdmin: false, isAnonymous: false, claims })
    };
    const { app } = buildApp({
        vocabulary: dataVocabularyFor([{ requiredScope: "data:stage" }]),
        driver: stubDriver().driver,
        tables: TABLES,
        authAdapter,
        extraTools: reviewTools(REVIEW, { sql })
    });
    const { accessToken } = await connectedClient(app, { uid: "user-1", roles: ["ops"], scope: "data:read data:stage" });
    const response = await rpc(app, accessToken, { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const { result } = await response.json();
    return result;
}

describe("the review tools for a claim-based tenant", () => {
    beforeAll(() => configureJwt({ secret: JWT_SECRET, accessExpiresIn: "1h" }));

    it("proposes into the caller's tenant", async () => {
        const result = await called({ org_id: "acme" }, "propose_change", { table: "orders", operation: "insert", values: { name: "A" }, reason: "r" });
        expect(result.isError ?? false).toBe(false);
        expect(result.structuredContent.values).toEqual({ name: "A", org: "acme" });
    });

    it("lists the caller's tenant's queue, and no other's", async () => {
        const own = await called({ org_id: "acme" }, "list_review_queue", { table: "orders" });
        expect(own.structuredContent.data).toHaveLength(1);
        const other = await called({ org_id: "umbrella" }, "list_review_queue", { table: "orders" });
        expect(other.structuredContent.data).toHaveLength(0);
        const none = await called(undefined, "list_review_queue", { table: "orders" });
        expect(none.structuredContent.data).toHaveLength(0);
    });
});
