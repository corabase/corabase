/**
 * What `init --introspect` does about the introspector's one question.
 *
 * `--yes` answers every question, but the introspector asked whether to sample
 * rows all the same: it reads the terminal it inherits, not init's flags. And
 * Ctrl-C at that question counted as a no, so the files were written and init
 * went on to say the project was ready.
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
    workdir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-init-introspect-")));
    cwd = process.cwd();
    process.chdir(workdir);
    vi.spyOn(os, "homedir").mockReturnValue(workdir);
    vi.stubEnv("HOME", workdir);
    vi.stubEnv("CORABASE_E2E", "1");
    vi.stubEnv("DO_NOT_TRACK", "1");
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

const init = () => createCorabaseApp(["node", "cora", "init", "app", "--yes", "--install", "--introspect",
    "--database-url", "postgres://u:p@127.0.0.1:5432/app"]);

const words = () => execa.mock.calls.map(call => [call[0], ...(Array.isArray(call[1]) ? call[1] : [])].join(" "));

describe("init --yes --introspect", () => {
    it("tells the introspector not to ask", async () => {
        await init();

        expect(words().find(line => line.includes("schema introspect"))).toContain("--no-data-inference");
    });

    it("stops with 130 when the introspector was interrupted, and claims nothing", async () => {
        execa.mockImplementation(async (_command: string, args: string[] = []) => {
            if (args.includes("introspect")) throw Object.assign(new Error("Command failed with exit code 130"), { exitCode: 130 });
            return { stdout: "", exitCode: 0 };
        });
        vi.spyOn(process, "exit").mockImplementation((code) => {
            throw new Error(`exit ${code}`);
        });

        await expect(init()).rejects.toThrow("exit 130");

        expect(words().some(line => line.includes("schema generate"))).toBe(false);
        expect(output.join("\n")).not.toContain("created successfully");
        // The files are there and the introspection is not: how to finish it.
        expect(output.join("\n")).toContain("cora schema introspect");
    });
});
