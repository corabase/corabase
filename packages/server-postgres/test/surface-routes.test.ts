/**
 * The HTTP routes `contracts/surfaces/http.txt` lists are the ones the server
 * registers: every surface is switched on, and what Hono then holds is compared
 * with the source scan the baseline is rendered from, both ways
 * (`tooling/scripts/live-routes.mjs`, which says why both).
 *
 * A new option that adds routes is switched on here, or its routes are reported
 * as listed and not served.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { describe, expect, it, jest } from "@jest/globals";
import type { Hono } from "hono";
import type { HonoEnv } from "../../server/src/api/types";
import { adapterToBootstrapper, type InitializedDataSource } from "../../server/src/boot/driver";
import { createPostgresAdapter } from "../src/PostgresAdapter";
import { everySurface, routesOf, type LiveRoute } from "./helpers/every-surface";
import { pgliteNodePg } from "./helpers/spg-b-pglite-node-pg";

/** What the booted server connects to: `boot.ts` opens a pool by connection string, and PGlite has none. */
let bootSources: InitializedDataSource[] = [];
jest.mock("../../server/src/boot/driver", () => ({
    ...jest.requireActual<typeof import("../../server/src/boot/driver")>("../../server/src/boot/driver"),
    initializeDataSources: async () => bootSources
}));

const SCRIPT = path.resolve(__dirname, "../../../tooling/scripts/live-routes.mjs");

type Route = LiveRoute["declared"] & { handler: boolean };

const declaredRoutes = (app: Hono<HonoEnv>): Route[] => routesOf(app).map(({ declared, handler }) => ({ ...declared, handler }));

/** Every group the backend mounts, with the options that add routes to one. */
async function backendRoutes(directory: string): Promise<Route[]> {
    const stand = await everySurface(directory);
    try {
        return declaredRoutes(stand.app);
    } finally {
        await stand.close();
    }
}

/** What the runtime mounts beside the backend: health, liveness, metrics. */
async function runtimeRoutes(directory: string): Promise<Route[]> {
    const env = { ...process.env };
    Object.assign(process.env, {
        NODE_ENV: "test",
        DATABASE_URL: "postgresql://surface@127.0.0.1:1/surface",
        JWT_SECRET: "surface-stand-jwt-secret-that-is-long-enough",
        CORABASE_METRICS: "true",
        CORABASE_METRICS_TOKEN: "surface-metrics-token",
        LOG_LEVEL: "error"
    });
    const db = new PGlite();
    const connection = pgliteNodePg(db);
    const adapter = createPostgresAdapter({ connection, rls: { grants: "managed" } });
    bootSources = [{ key: "(default)", engine: "postgres", driverPackage: "@corabase/server-postgres", bootstrapper: adapterToBootstrapper(adapter, "(default)", true), connection: { db: connection } }];
    const { bootFromBundle } = await import("../../server/src/boot/boot");
    const runtime = await bootFromBundle({ zeroCode: true, bundleDir: directory, listen: false, handleSignals: false });
    try {
        return declaredRoutes(runtime.app);
    } finally {
        await runtime.shutdown();
        await db.close();
        for (const name of Object.keys(process.env)) if (!(name in env)) delete process.env[name];
        Object.assign(process.env, env);
    }
}

describe("the HTTP routes", () => {
    it("the server registers are the ones contracts/surfaces/http.txt is rendered from", async () => {
        const directory = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-routes-"));
        const bundle = path.join(directory, "bundle");
        fs.mkdirSync(bundle);
        try {
            const live = [...await backendRoutes(path.join(directory, "project")), ...await runtimeRoutes(bundle)];
            const run = spawnSync(process.execPath, [SCRIPT], { input: JSON.stringify(live), encoding: "utf8" });
            expect(run.status === 0 ? "" : run.stdout.trim() || run.stderr).toBe("");
        } finally {
            fs.rmSync(directory, { recursive: true, force: true });
        }
    }, 120_000);
});
