/**
 * What `cora start` runs, and what it says when that is not built.
 *
 * Before a build it said "starting the backend workspace instead" and ran a
 * `start` script a managed backend does not have, so the package manager's
 * "Missing script" was the answer. After `cora eject` the bundle of an earlier
 * build was still there and was run in place of the project's own server.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ root: "", booted: 0, spawned: [] as string[] }));

vi.mock("../utils/project", async importOriginal => ({
    ...(await importOriginal<typeof import("../utils/project")>()),
    requireProjectRoot: () => state.root,
    findProjectRoot: () => state.root
}));
vi.mock("@corabase/server", () => ({ runFromBundle: async () => { state.booted++; } }));
vi.mock("../dev-db/daemon", async importOriginal => ({
    ...(await importOriginal<typeof import("../dev-db/daemon")>()),
    findRunningDaemon: async () => null
}));
vi.mock("execa", async importOriginal => ({
    ...(await importOriginal<typeof import("execa")>()),
    execa: async (command: string, args: string[]) => { state.spawned.push([command, ...args].join(" ")); }
}));

const { startCommand } = await import("./start");

let printed: string[];

function project(files: Record<string, unknown>): void {
    for (const [name, content] of Object.entries(files)) {
        const file = path.join(state.root, name);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content));
    }
}
const manifest = (runtime: "managed" | "custom") => ({
    corabase: "^1",
    apps: { backend: { type: "backend", runtime, ...(runtime === "custom" ? { dockerfile: "Dockerfile" } : {}) } }
});
const ejected = {
    "corabase.json": manifest("custom"),
    "backend/package.json": { scripts: { build: "tsc", start: "node dist/src/index.js" } }
};
const bundle = { "dist-bundle/manifest.json": { entry: {} } };

beforeEach(() => {
    state.root = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-start-unbuilt-"));
    state.booted = 0;
    state.spawned = [];
    printed = [];
    const capture = (...parts: unknown[]) => { printed.push(parts.map(String).join(" ")); };
    vi.spyOn(console, "log").mockImplementation(capture);
    vi.spyOn(console, "error").mockImplementation(capture);
    vi.spyOn(process, "exit").mockImplementation((code) => {
        throw new Error(`exit ${code}`);
    });
    vi.stubEnv("DATABASE_URL", "postgres://u:p@127.0.0.1:5432/app");
    vi.stubEnv("CORABASE_BUNDLE", "");
    project({ "pnpm-lock.yaml": "" });
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(state.root, { recursive: true, force: true });
});

describe("cora start", () => {
    it("says to build when a managed project has no bundle", async () => {
        project({ "corabase.json": manifest("managed"), "backend/package.json": { scripts: { build: "cora build" } } });

        await expect(startCommand(["node", "cora", "start"])).rejects.toThrow("exit 1");

        expect(printed.join("\n")).toContain("pnpm exec cora build");
        expect(state.spawned).toEqual([]);
    });

    it("runs a backend's own start script when there is one and no bundle", async () => {
        project({ "backend/package.json": { scripts: { start: "node server.js" } }, "backend/server.js": "" });

        await startCommand(["node", "cora", "start"]);

        expect(state.spawned).toHaveLength(1);
    });

    it("runs an ejected project's own server, not the bundle an earlier build left", async () => {
        project({ ...ejected, ...bundle, "backend/dist/src/index.js": "" });

        await startCommand(["node", "cora", "start"]);

        expect(state.booted).toBe(0);
        expect(state.spawned).toHaveLength(1);
        expect(printed.join("\n")).toContain("dist-bundle");
    });

    it("says how to build an ejected backend that is not built", async () => {
        project({ ...ejected, ...bundle });

        await expect(startCommand(["node", "cora", "start"])).rejects.toThrow("exit 1");

        expect(printed.join("\n")).toContain("backend/dist/src/index.js");
        expect(printed.join("\n")).toMatch(/pnpm .*build/);
        expect(state.spawned).toEqual([]);
    });

    it("still runs a bundle that is named", async () => {
        project({ ...ejected, ...bundle });

        await startCommand(["node", "cora", "start", "--bundle", "dist-bundle"]);

        expect(state.booted).toBe(1);
    });
});
