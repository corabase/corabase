/**
 * An end-to-end run leaves nothing behind: no project directory, no server.
 *
 * With real processes, in the shape that got away: a supervisor that starts
 * its server in a process group of its own, as `cora dev` does, so that
 * killing the supervisor's group leaves the server running.
 *
 * Run: node --test tooling/scripts/test/e2e-cleanup.test.mjs
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const SCRIPTS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ROOT = path.resolve(SCRIPTS, "../..");
const work = fs.mkdtempSync(path.join(os.tmpdir(), "e2e-cleanup-"));
/** Every server a test started, so that a failing test leaves none either. */
const started = new Set();
after(() => {
    for (const pid of started) try { process.kill(pid, "SIGKILL"); } catch { /* gone, as it should be */ }
    fs.rmSync(work, { recursive: true, force: true });
});

const SERVER = "setInterval(() => {}, 1000);";
/** `cora dev`: its server detached, and stopped by it when it is asked to stop. */
const SUPERVISOR = `
const { spawn } = require("node:child_process"), fs = require("node:fs"), path = require("node:path");
const server = spawn(process.execPath, [path.join(__dirname, "server.cjs")], { detached: true, stdio: "ignore" });
process.on("SIGTERM", () => {
    if (process.argv[2] === "deaf") return;
    process.kill(-server.pid, "SIGKILL");
    process.exit(0);
});
fs.writeFileSync(process.argv[3], String(server.pid));
setInterval(() => {}, 1000);
`;
/** A suite: claims its project, scaffolds it, boots it, and ends in the way it is told to. */
const SUITE = `
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { atEnd, claimDirectory, stopServer, trackServer } from ${JSON.stringify(pathToFileURL(path.join(SCRIPTS, "e2e-cleanup.mjs")).href)};
const [project, ending, pidFile, stepFile] = process.argv.slice(2);
claimDirectory(project);
fs.mkdirSync(project);
fs.writeFileSync(path.join(project, "server.cjs"), ${JSON.stringify(SERVER)});
fs.writeFileSync(path.join(project, "dev.cjs"), ${JSON.stringify(SUPERVISOR)});
atEnd(process.execPath, ["-e", "const fs = require('fs'); setTimeout(() => fs.writeFileSync(process.argv[1], String(fs.existsSync(process.argv[2]))), 300)", stepFile, project]);
atEnd(process.execPath, ["-e", "require('fs').writeFileSync(process.argv[1], 'a step that was called off')", stepFile + ".off"])();
const dev = spawn(process.execPath, [path.join(project, "dev.cjs"), ending, pidFile], { detached: true, stdio: "ignore" });
trackServer(dev.pid);
while (!fs.existsSync(pidFile) || !fs.readFileSync(pidFile, "utf8")) await new Promise(resolve => setTimeout(resolve, 20));
if (ending === "passes" || ending === "deaf") {
    const stopped = await stopServer(dev, { graceMs: ending === "deaf" ? 500 : 20_000 });
    if (stopped !== (ending === "passes")) throw new Error("stopServer said " + stopped);
} else if (ending === "fails") {
    throw new Error("an assertion of the suite");
} else {
    console.log("booted");
    setInterval(() => {}, 1000);
}
`;
fs.writeFileSync(path.join(work, "suite.mjs"), SUITE);

const alive = pid => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};
/** Dead, or about to be: a kill is not instant. */
async function goes(pid) {
    for (let i = 0; i < 100 && alive(pid); i++) await new Promise(resolve => setTimeout(resolve, 50));
    return !alive(pid);
}

let runs = 0;
/** Runs the suite to its end, sending it `signal` once its server is up. */
async function run(ending, { signal, killedNext = false, project = path.join(work, `project-${++runs}`) } = {}) {
    const pidFile = path.join(work, `pid-${++runs}`), stepFile = path.join(work, `step-${runs}`);
    const suite = spawn(process.execPath, [path.join(work, "suite.mjs"), project, ending, pidFile, stepFile], { stdio: ["ignore", "pipe", "ignore"] });
    if (signal) suite.stdout.on("data", () => {
        suite.kill(signal);
        if (killedNext) setTimeout(() => suite.kill("SIGKILL"), 150);
    });
    else suite.stdout.resume();
    const [code, killedBy] = await new Promise(resolve => suite.on("close", (...how) => resolve(how)));
    const server = Number(fs.readFileSync(pidFile, "utf8"));
    started.add(server);
    return { code, killedBy, server, project, step: fs.existsSync(stepFile) ? fs.readFileSync(stepFile, "utf8") : undefined, calledOff: fs.existsSync(`${stepFile}.off`) };
}

for (const [ending, signal, code] of [["passes", undefined, 0], ["fails", undefined, 1], ["is stopped", "SIGTERM", 143], ["is stopped", "SIGINT", 130], ["is stopped", "SIGHUP", 129]]) {
    test(`a run that ${ending}${signal ? ` by ${signal}` : ""} leaves no project and no server`, async () => {
        const ended = await run(ending, { signal });
        assert.equal(ended.code, code);
        assert.ok(await goes(ended.server), "the server its supervisor detached is still running");
        assert.equal(fs.existsSync(ended.project), false);
        assert.equal(ended.step, "true", "a last step runs while the project is still there");
        assert.equal(ended.calledOff, false);
    });
}

test("a run that is killed while it cleans up is cleaned up all the same", async () => {
    // What `tsx` does to a script that is busy when a second signal comes.
    const { killedBy, server, project } = await run("is stopped", { signal: "SIGINT", killedNext: true });
    assert.equal(killedBy, "SIGKILL");
    assert.ok(await goes(server));
    for (let i = 0; i < 100 && fs.existsSync(project); i++) await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(fs.existsSync(project), false);
});

test("a server that does not stop when it is asked is killed, with what it started", async () => {
    const { code, server } = await run("deaf");
    assert.equal(code, 0);
    assert.ok(await goes(server));
});

test("what a killed run left is taken down by the next one, and a neighbour's server is not", async () => {
    const killed = await run("is stopped", { signal: "SIGKILL" });
    assert.equal(killed.killedBy, "SIGKILL");
    assert.ok(alive(killed.server) && fs.existsSync(killed.project), "nothing was left to take down");

    const other = `${killed.project}-of-somebody-else`;
    fs.mkdirSync(other);
    fs.writeFileSync(path.join(other, "server.cjs"), SERVER);
    const neighbour = spawn(process.execPath, [path.join(other, "server.cjs")], { stdio: "ignore" });
    started.add(neighbour.pid);

    await run("passes", { project: killed.project });
    assert.ok(await goes(killed.server), "the killed run's server is still running");
    assert.ok(alive(neighbour.pid) && fs.existsSync(other));
    neighbour.kill("SIGKILL");
});

test("both scaffold suites claim the project they make, and none kills `cora dev` outright", () => {
    for (const file of ["tests/e2e/tests/cli-init-e2e.ts", "tests/e2e/tests/cli-init-baas-e2e.ts"]) {
        const text = fs.readFileSync(path.join(ROOT, file), "utf8");
        assert.match(text, /claimDirectory\(projectPath\)/, file);
        assert.doesNotMatch(text, /killTree\(devProcess/, file);
    }
});
