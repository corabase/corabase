/**
 * A `cora` on PATH for every test file, so tools that run the CLI find one.
 *
 * The server spawns only a CLI that is installed (`resolveCorabaseCli`): it
 * never lets a runner fetch one. The suites mock `spawn`, so the file is never
 * run; it only has to exist. Without it a test's outcome would depend on
 * whether the machine has a global `cora`. A test that needs no CLI at all
 * clears PATH itself.
 */
import { chmodSync, mkdtempSync, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { tmpdir } from "node:os";

const binDir = mkdtempSync(join(tmpdir(), "corabase-mcp-fake-cli-"));
for (const name of process.platform === "win32" ? ["cora.CMD"] : ["cora"]) {
    writeFileSync(join(binDir, name), "#!/bin/sh\nexit 0\n");
    chmodSync(join(binDir, name), 0o755);
}
process.env.PATH = [binDir, process.env.PATH ?? ""].filter(Boolean).join(delimiter);
