/**
 * `cora console` in a headless project, which has no `backend/schema` by
 * design: the API is read from the database. It warned that the folder was
 * missing and told the reader to run it from another directory.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from "@jest/globals";
import fs from "fs";
import os from "os";
import path from "path";

import { consoleCommand } from "../src/cli-console";

describe("the console, without a schema directory", () => {
    const cwd = process.cwd();
    let backend: string;
    let said: string[];

    beforeEach(() => {
        backend = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-console-"));
        process.chdir(backend);
        said = [];
        for (const stream of ["warn", "error"] as const) {
            jest.spyOn(console, stream).mockImplementation((line: unknown) => { said.push(String(line)); });
        }
    });

    afterEach(() => {
        jest.restoreAllMocks();
        process.chdir(cwd);
        fs.rmSync(backend, { recursive: true, force: true });
    });

    // Nothing listens on port 1: what is said before the database is opened.
    const open = (...flags: string[]) =>
        consoleCommand(["console", "--eval", "1", "--database-url", "postgresql://u@127.0.0.1:1/app", ...flags]);

    it("says nothing about the default one", async () => {
        await open();
        expect(said.join("\n")).not.toContain("schema directory");
    });

    it("still says that the one it was given is not there", async () => {
        await open("--schema-dir", "tables");
        expect(said.join("\n")).toContain("No schema directory at");
    });
});
