import { afterAll, afterEach, beforeAll, describe, expect, it } from "@jest/globals";
import { Hono } from "hono";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import type { BackendBootstrapper, InitializedDriver } from "@corabase/types";
import type { LegacyCollectionConfig } from "@corabase/common/migrate";
import type { HonoEnv } from "../src/api/types";
import { fakeDataDriver } from "./helpers/server-a-fakes";
import { initializeCorabaseBackend } from "../src/init";
import { generateAccessToken } from "../src/auth/jwt";
import { tablesFrom } from "./helpers/tables";
import { schemaViolations, wireSchema } from "./helpers/wire-schemas";

/**
 * One refusal per route family, against the published error envelope
 * (`website/public/schemas/error-envelope.json`).
 *
 * A backend booted the way a project boots one — data, auth, storage, cron,
 * functions and the root's own 404 — and asked for something each family
 * refuses, as an SDK of 0.43 or later asks (`x-corabase-client`). Every
 * answer has to be the envelope and nothing else. The storage half also pins
 * the gate: the two storage answers that were not the envelope are, for the
 * new SDK, and are what they always were for an older one.
 */

const JWT_SECRET = "wire-error-envelope-test-secret-1234567890";
const NEW_CLIENT = { "x-corabase-client": "js/0.43.0" };
const OLD_CLIENT = { "x-corabase-client": "js/0.42.0" };
const envelope = wireSchema("error-envelope.json");

function collection(slug: string): LegacyCollectionConfig {
    return { name: slug, slug, table: slug, properties: { id: { name: "ID", type: "string", isId: "uuid" } } };
}

const bootstrapper: BackendBootstrapper = {
    type: "fake",
    isDefault: true,
    async initializeDriver(): Promise<InitializedDriver> {
        return {
            driver: fakeDataDriver({ fetchCollection: async () => [], count: async () => 0, checkUniqueField: async () => true }),
            tables: [],
            internals: {}
        };
    },
    async initializeAuth() {
        const authRepository = { getUserRoleIds: async (uid: string) => (uid === "admin-1" ? ["admin"] : []) };
        return { userService: authRepository, authRepository };
    }
};

let tempDir: string;
let app: Hono<HonoEnv>;
let stop: () => void = () => undefined;
const originalNodeEnv = process.env.NODE_ENV;

beforeAll(async () => {
    process.env.NODE_ENV = "development";
    tempDir = await fs.promises.mkdtemp(path.join(os.tmpdir(), "corabase-envelope-"));
    fs.mkdirSync(path.join(tempDir, "default", "photos"), { recursive: true });
    fs.writeFileSync(path.join(tempDir, "default", "photos", "a.txt"), "a");
    app = new Hono<HonoEnv>();
    const backend = await initializeCorabaseBackend({
        app,
        server: createServer(),
        ...tablesFrom([collection("jobs")]),
        cronPersistence: false,
        bootstrappers: [bootstrapper],
        auth: { requireAuth: true, jwtSecret: JWT_SECRET },
        storage: { type: "local", basePath: tempDir }
    });
    stop = () => backend.cronScheduler?.stop();
});

afterAll(async () => {
    stop();
    await fs.promises.rm(tempDir, { recursive: true, force: true });
    process.env.NODE_ENV = originalNodeEnv;
});

afterEach(() => undefined);

async function admin(): Promise<Record<string, string>> {
    return { authorization: `Bearer ${await generateAccessToken("admin-1", ["admin"])}` };
}

async function refusal(url: string, init: RequestInit = {}): Promise<{ status: number; body: unknown }> {
    const response = await app.request(url, { ...init, headers: { ...NEW_CLIENT, ...(init.headers as Record<string, string> | undefined) } });
    return { status: response.status, body: await response.json() };
}

describe("one refusal per route family is the published envelope", () => {
    it.each([
        ["data: no credential", "/api/data/jobs", {}, 401],
        ["data: a malformed sort", "/api/data/jobs?orderBy=id:sideways", { auth: true }, 400],
        ["data: a table that is not served", "/api/data/nope", { auth: true }, 404],
        ["data: a malformed body", "/api/data/jobs", { auth: true, method: "POST", body: "{not json" }, 400],
        ["auth: a body that is not JSON", "/api/auth/login", { method: "POST", body: "{not json" }, 400],
        ["storage: no credential", "/api/storage/list", {}, 401],
        ["storage: a page size below one", "/api/storage/list?limit=0", { auth: true }, 400],
        ["storage: metadata naming no object", "/api/storage/metadata/", { auth: true }, 404],
        ["storage: a delete naming no file", "/api/storage/file/", { auth: true, method: "DELETE" }, 400],
        ["cron: no credential", "/api/cron", {}, 401],
        ["the root: a route that does not exist", "/api/nothing-here", {}, 404]
    ] as const)("%s", async (_family, url, options, status) => {
        const opts: { auth?: boolean; method?: string; body?: string } = options;
        const headers: Record<string, string> = {
            ...(opts.auth ? await admin() : {}),
            ...(opts.body ? { "content-type": "application/json" } : {})
        };
        const answer = await refusal(url, { method: opts.method ?? "GET", headers, ...(opts.body ? { body: opts.body } : {}) });

        expect(answer.status).toBe(status);
        expect(schemaViolations(envelope, answer.body)).toEqual([]);
    });

    it("refuses a body that is not the envelope (the validator is not a pass-through)", () => {
        expect(schemaViolations(envelope, { data: null, fileNotFound: true })).not.toEqual([]);
        expect(schemaViolations(envelope, { error: "invalid_grant", error_description: "x" })).not.toEqual([]);
        expect(schemaViolations(envelope, { error: { message: "m", code: "lower_case" } })).not.toEqual([]);
        expect(schemaViolations(envelope, { error: { message: "m", code: "X", extra: 1 } })).not.toEqual([]);
    });
});

describe("storage answers an older SDK what it always did", () => {
    it("metadata naming no object: { data: null, fileNotFound: true }", async () => {
        const response = await app.request("/api/storage/metadata/", { headers: { ...OLD_CLIENT, ...(await admin()) } });
        expect(response.status).toBe(404);
        expect(await response.json()).toEqual({ data: null, fileNotFound: true });
    });

    it("a delete naming no file: 200 { message }", async () => {
        const response = await app.request("/api/storage/file/", { method: "DELETE", headers: await admin() });
        expect(response.status).toBe(200);
        expect(await response.json()).toEqual({ message: "No file to delete" });
    });
});

describe("a storage listing", () => {
    it("is { data, meta } to an SDK of 0.43 or later, paged by limit and after", async () => {
        fs.writeFileSync(path.join(tempDir, "default", "photos", "b.txt"), "b");
        const first = await app.request("/api/storage/list?prefix=photos/&limit=1", { headers: { ...NEW_CLIENT, ...(await admin()) } });
        const page = await first.json() as { data: { prefixes: unknown[]; items: { path?: string; fullPath?: string }[]; nextPageToken?: string }; meta: { limit: number; hasMore: boolean; nextCursor?: string } };

        expect(first.status).toBe(200);
        expect(Object.keys(page).sort()).toEqual(["data", "meta"]);
        expect(Object.keys(page.data).sort()).toEqual(["items", "prefixes"]);
        expect(page.data.items).toHaveLength(1);
        expect(page.meta.limit).toBe(1);
        expect(page.meta.hasMore).toBe(true);
        expect(typeof page.meta.nextCursor).toBe("string");

        const second = await app.request(`/api/storage/list?prefix=photos/&limit=1&after=${encodeURIComponent(page.meta.nextCursor ?? "")}`, { headers: { ...NEW_CLIENT, ...(await admin()) } });
        const rest = await second.json() as typeof page;
        expect(rest.data.items).toHaveLength(1);
        expect(rest.data.items[0]).not.toEqual(page.data.items[0]);
        expect(rest.meta.hasMore).toBe(false);
        expect(rest.meta.nextCursor).toBeUndefined();
    });

    it("is { data: { prefixes, items, nextPageToken } } to an older one, paged by maxResults and pageToken", async () => {
        const response = await app.request("/api/storage/list?prefix=photos/&maxResults=1", { headers: { ...OLD_CLIENT, ...(await admin()) } });
        const body = await response.json() as { data: { items: unknown[]; nextPageToken?: string }; meta?: unknown };

        expect(response.status).toBe(200);
        expect(body.meta).toBeUndefined();
        expect(body.data.items).toHaveLength(1);
        expect(typeof body.data.nextPageToken).toBe("string");
    });
});
