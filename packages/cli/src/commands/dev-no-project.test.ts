/**
 * `cora dev` in a folder that is no project serves a database with no code.
 *
 * It said "Zero-Code BaaS Dev Server" and nothing else, so someone one folder
 * too high got a running server, an empty one, and no word that their project
 * was not the thing running.
 */
import fs from "fs";
import os from "os";
import path from "path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const booted = vi.hoisted(() => ({ times: 0 }));
vi.mock("@corabase/server", async importOriginal => ({
    ...(await importOriginal<typeof import("@corabase/server")>()),
    runFromBundle: async () => { booted.times++; }
}));

const { devCommand } = await import("./dev");

let dir: string;
let printed: string[];
const cwd = process.cwd();
const env = { ...process.env };

beforeEach(() => {
    dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "corabase-no-project-")));
    process.chdir(dir);
    booted.times = 0;
    printed = [];
    vi.spyOn(console, "log").mockImplementation((...parts: unknown[]) => { printed.push(parts.join(" ")); });
});
afterEach(() => {
    process.chdir(cwd);
    process.env = { ...env };
    vi.restoreAllMocks();
    fs.rmSync(dir, { recursive: true, force: true });
});

const url = ["--database-url", "postgres://u:p@127.0.0.1:5432/app"];

it("says there is no project here, what it serves instead and how to make one", async () => {
    await devCommand(["node", "cora", "dev", ...url]);

    const output = printed.join("\n");
    expect(output).toContain(`No Corabase project in ${dir}`);
    expect(output).toContain("cora init");
    expect(booted.times).toBe(1);
});

it("does not say it to someone who asked for that mode", async () => {
    await devCommand(["node", "cora", "dev", "--zero-code", ...url]);

    expect(printed.join("\n")).not.toContain("No Corabase project");
});
