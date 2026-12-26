/**
 * Ctrl-C while `cora init` installs. The project is complete by then, and
 * init died without a word: the folder was there, a second `cora init` refused
 * it for holding files, and nothing said that an install was all it lacked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const { execa } = vi.hoisted(() => ({ execa: vi.fn() }));
vi.mock("execa", () => ({ execa }));

import { createCorabaseApp } from "./init";

let workdir: string;
let cwd: string;
let output: string[];

beforeEach(() => {
    workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-init-install-")));
    cwd = process.cwd();
    process.chdir(workdir);
    vi.spyOn(os, "homedir").mockReturnValue(workdir);
    vi.stubEnv("HOME", workdir);
    vi.stubEnv("CORABASE_E2E", "1");
    vi.stubEnv("DO_NOT_TRACK", "1");
    vi.stubEnv("npm_config_user_agent", "pnpm/11.0.0 npm/? node/v24.0.0 darwin arm64");
    output = [];
    for (const method of ["log", "warn", "error"] as const) {
        vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { output.push(args.map(String).join(" ")); });
    }
    execa.mockReset();
    execa.mockResolvedValue({ stdout: "", exitCode: 0 });
});

afterEach(() => {
    process.chdir(cwd);
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    fs.rmSync(workdir, { recursive: true, force: true });
});

const init = (...flags: string[]) => createCorabaseApp(["node", "cora", "init", "app", "--yes", "--install", ...flags]);

/** An install stopped by Ctrl-C, which reaches this process as well as the package manager. */
function interruptInstall(failure?: object, step = "install") {
    vi.spyOn(process, "exit").mockImplementation((code) => { throw new Error(`exit ${code}`); });
    const listeners = process.listeners("SIGINT");
    execa.mockImplementation(async (_command: string, args: string[] = []) => {
        if (!args.includes(step)) return { stdout: "", exitCode: 0 };
        // Without a listener of init's own, the signal ends it here.
        const own = process.listeners("SIGINT").filter(listener => !listeners.includes(listener));
        expect(own).toHaveLength(1);
        own[0]("SIGINT");
        if (failure) throw Object.assign(new Error("Command failed"), failure);
        return { stdout: "", exitCode: 0 };
    });
    return () => expect(process.listeners("SIGINT")).toEqual(listeners);
}

describe("init, interrupted while it installs", () => {
    it.each([
        ["killed by the signal", { signal: "SIGINT" }],
        ["exiting on its own", { exitCode: 1 }],
        ["reporting success", undefined]
    ])("says the project is there and what finishes it, with the package manager %s", async (_how, failure) => {
        const listenerGone = interruptInstall(failure);

        await expect(init()).rejects.toThrow("exit 130");

        const said = output.join("\n");
        expect(said).toContain("Stopped. The project is in app, and its install did not finish.");
        expect(said).toContain("Run `pnpm install` there to finish it.");
        expect(said).not.toContain("created successfully");
        expect(fs.existsSync(path.join(workdir, "app", "corabase.json"))).toBe(true);
        listenerGone();
    });

    it("names the introspection that has not run either", async () => {
        interruptInstall({ signal: "SIGINT" });

        await expect(init("--introspect", "--database-url", "postgres://u:p@127.0.0.1:5432/app")).rejects.toThrow("exit 130");

        expect(output.join("\n")).toMatch(/`pnpm install`, then `.*cora schema introspect --force` and `.*cora schema generate` there/);
    });

    it.each([
        ["killed by the signal", { signal: "SIGINT" }],
        ["reporting success", undefined]
    ])("says what is missing when it is the introspection that is stopped, %s", async (_how, failure) => {
        const listenerGone = interruptInstall(failure, "introspect");

        await expect(init("--introspect", "--database-url", "postgres://u:p@127.0.0.1:5432/app")).rejects.toThrow("exit 130");

        expect(output.join("\n")).toMatch(/Stopped\. The project is in app, without the tables of your database\.\n.*cora schema introspect --force` and then `.*cora schema generate` there/);
        expect(execa.mock.calls.filter(([, args]) => args?.includes("generate"))).toEqual([]);
        listenerGone();
    });
});
