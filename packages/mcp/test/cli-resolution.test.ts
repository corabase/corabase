/**
 * Which CLI the server runs for its CLI-backed tools (`resolveCorabaseCli`).
 *
 * It used to run `<pm> exec cora`, and under npm that was `npx cora`: with no
 * local CLI, npx (stdin is never a terminal here) installed the unscoped npm
 * package `cora`, which is not ours, and ran it with the developer's
 * environment. A project still on the pre-rename CLI, whose bin is `rebase`,
 * got "command not found" from every such tool.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";

const mockSpawn = {
    stdout: { on: vi.fn() },
    stderr: { on: vi.fn() },
    stdin: { on: vi.fn(), end: vi.fn() },
    on: vi.fn()
};
vi.mock("node:child_process", () => ({ spawn: vi.fn(() => mockSpawn) }));
vi.mock("node:os", async (importOriginal) => {
    const actual = await importOriginal<typeof import("node:os")>();
    return { ...actual, homedir: () => `${actual.tmpdir()}/corabase-mcp-cli-resolution-home` };
});
vi.mock("@corabase/client", () => ({ createCorabaseClient: () => ({}) }));

import { spawn } from "node:child_process";
import { toolCallHandler } from "./helpers/server-handlers";
import { resolveCorabaseCli } from "../src/index";

const isWindows = process.platform === "win32";

function fakeBin(dir: string, name: string): string {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, isWindows ? `${name}.CMD` : name);
    writeFileSync(file, "#!/bin/sh\nexit 0\n");
    chmodSync(file, 0o755);
    return file;
}

describe("resolveCorabaseCli", () => {
    let root: string;
    let projectDir: string;
    const savedPath = process.env.PATH;

    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), "corabase-mcp-cli-"));
        projectDir = join(root, "project");
        mkdirSync(projectDir);
        // Nothing global unless a case puts it there.
        process.env.PATH = "";
    });

    afterEach(() => {
        process.env.PATH = savedPath;
        rmSync(root, { recursive: true, force: true });
    });

    it("runs the project's own `cora` bin directly, with no runner in front", () => {
        const bin = fakeBin(join(projectDir, "node_modules", ".bin"), "cora");
        writeFileSync(join(projectDir, "package-lock.json"), "{}");
        expect(resolveCorabaseCli(projectDir)).toEqual({ ok: true, command: bin, args: [] });
    });

    it("falls back to the pre-rename `rebase` bin of a project not yet upgraded", () => {
        const bin = fakeBin(join(projectDir, "node_modules", ".bin"), "rebase");
        writeFileSync(join(projectDir, "package-lock.json"), "{}");
        expect(resolveCorabaseCli(projectDir)).toEqual({ ok: true, command: bin, args: [] });
    });

    it("prefers `cora` to `rebase` when both are installed", () => {
        fakeBin(join(projectDir, "node_modules", ".bin"), "rebase");
        const cora = fakeBin(join(projectDir, "node_modules", ".bin"), "cora");
        expect(resolveCorabaseCli(projectDir)).toMatchObject({ ok: true, command: cora });
    });

    it("finds the bin in a scaffold's app/ and in a parent workspace that hoisted it", () => {
        const inApp = fakeBin(join(projectDir, "app", "node_modules", ".bin"), "cora");
        expect(resolveCorabaseCli(projectDir)).toMatchObject({ ok: true, command: inApp });
        rmSync(join(projectDir, "app"), { recursive: true });

        const hoisted = fakeBin(join(root, "node_modules", ".bin"), "rebase");
        expect(resolveCorabaseCli(projectDir)).toMatchObject({ ok: true, command: hoisted });
    });

    it("uses a global `cora` on PATH when the project has none", () => {
        const globalBin = fakeBin(join(root, "global-bin"), "cora");
        process.env.PATH = join(root, "global-bin");
        expect(resolveCorabaseCli(projectDir)).toEqual({ ok: true, command: globalBin, args: [] });
    });

    it("never takes a `rebase` from PATH: only the project's own pre-rename CLI counts", () => {
        fakeBin(join(root, "global-bin"), "rebase");
        process.env.PATH = join(root, "global-bin");
        expect(resolveCorabaseCli(projectDir).ok).toBe(false);
    });

    it("runs the declared CLI through `yarn exec` under Yarn PnP, which has no .bin", () => {
        writeFileSync(join(projectDir, ".pnp.cjs"), "");
        writeFileSync(join(projectDir, "package.json"), JSON.stringify({ devDependencies: { "@rebasepro/cli": "0.38.0" } }));
        const cli = resolveCorabaseCli(projectDir);
        expect(cli).toMatchObject({ ok: true, args: ["exec", "rebase"] });
        if (cli.ok) expect(basename(cli.command)).toMatch(/^yarn/);
    });

    it("refuses, naming @corabase/cli, when no CLI is installed: nothing is fetched", () => {
        writeFileSync(join(projectDir, "package-lock.json"), "{}");
        const cli = resolveCorabaseCli(projectDir);
        expect(cli.ok).toBe(false);
        if (!cli.ok) {
            expect(cli.error).toContain("npm install -D @corabase/cli");
            expect(cli.error).toContain("never fetches");
        }
    });
});

describe("a CLI-backed tool", () => {
    let projectDir: string;
    const savedPath = process.env.PATH;
    const savedCwd = process.cwd();
    const savedProjectDir = process.env.CORABASE_PROJECT_DIR;

    beforeEach(() => {
        vi.clearAllMocks();
        vi.resetModules();
        projectDir = mkdtempSync(join(tmpdir(), "corabase-mcp-cli-tool-"));
        writeFileSync(join(projectDir, "rebase.json"), "{}");
        writeFileSync(join(projectDir, "package-lock.json"), "{}");
        process.env.CORABASE_PROJECT_DIR = projectDir;
        process.chdir(projectDir);
        process.env.PATH = "";
        mockSpawn.on.mockImplementation((event: string, cb: (code: number) => void) => {
            if (event === "close") setTimeout(() => cb(0), 0);
            return mockSpawn;
        });
    });

    afterEach(() => {
        process.chdir(savedCwd);
        process.env.PATH = savedPath;
        if (savedProjectDir === undefined) delete process.env.CORABASE_PROJECT_DIR;
        else process.env.CORABASE_PROJECT_DIR = savedProjectDir;
        rmSync(projectDir, { recursive: true, force: true });
    });

    async function runDoctor() {
        const mod = await import("../src/index");
        return toolCallHandler(mod.server)({ method: "tools/call", params: { name: "corabase_doctor", arguments: {} } });
    }

    it("spawns a pre-rename npm project's own `rebase` bin, never `npx`", async () => {
        const bin = fakeBin(join(projectDir, "node_modules", ".bin"), "rebase");
        await runDoctor();
        const [command, argv] = vi.mocked(spawn).mock.calls.at(-1)!;
        expect(command).toBe(bin);
        expect(argv).toEqual(["doctor"]);
    });

    it("answers with a refusal naming @corabase/cli, and spawns nothing, when no CLI is installed", async () => {
        const result = await runDoctor();
        expect(spawn).not.toHaveBeenCalled();
        expect(result.isError).toBe(true);
        expect(result.content[0].text).toContain("@corabase/cli");
    });
});
