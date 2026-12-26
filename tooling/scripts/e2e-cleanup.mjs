/**
 * What an end-to-end suite started, taken down again: when it passes, when it
 * fails, and when it is stopped.
 *
 * A suite that boots a scaffolded project starts `cora dev`, which starts the
 * backend and the admin panel in process groups of their own. SIGKILL to
 * `cora dev`'s group ends it before it can stop them: `tsx watch` was left
 * running after every such run, on a project nobody removed.
 *
 * So a server is asked to stop and waited for ({@link stopServer}), and what a
 * run still has when it ends goes with it, by {@link trackServer},
 * {@link claimDirectory} and {@link atEnd}. A run that is itself killed cannot
 * do that; the next one's `claimDirectory` does it.
 *
 * The last part is a process of its own. On a Ctrl-C `pnpm exec` ends at once
 * and signals `tsx` again, and `tsx` kills a script that does not answer within
 * milliseconds, which one that is busy cleaning does not.
 */
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** @typedef {{ pid: number, ppid: number, pgid: number, command: string }} Process */

/** Longer than the server's own shutdown takes at most, which is 15 s. */
const GRACE_MS = 20_000;

/** @type {Set<number>} */
const servers = new Set();
/** @type {Set<string>} */
const directories = new Set();
/** @typedef {{ command: string, args: string[], cwd?: string, env?: NodeJS.ProcessEnv }} Step */
/** @type {Set<Step>} */
const steps = new Set();
let installed = false;

/** @returns {Process[]} */
function processes() {
    const { stdout } = spawnSync("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,command="], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
    return (stdout ?? "").split("\n").flatMap(line => {
        const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/.exec(line);
        return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), pgid: Number(match[3]), command: match[4] }] : [];
    });
}

/**
 * `pid`, everything it started in turn, and the rest of each group one of
 * those leads: what is left of one whose leader is gone has another parent.
 *
 * @param {number} pid
 * @param {Process[]} all
 */
function treeOf(pid, all) {
    const ids = new Set([pid]);
    for (let size = 0; size !== ids.size;) {
        size = ids.size;
        for (const one of all) if (ids.has(one.ppid) || ids.has(one.pgid)) ids.add(one.pid);
    }
    return all.filter(one => ids.has(one.pid) && one.pid !== process.pid);
}

/**
 * The servers that run out of `directory`. By what they run, since one whose
 * supervisor was killed has no other tie to it; and only Node and the
 * directory's own programs, not an editor somebody opened a file of it in.
 *
 * @param {string} directory
 */
function runningFrom(directory) {
    const places = [directory, fs.existsSync(directory) ? fs.realpathSync(directory) : directory].map(place => place + path.sep);
    return processes().filter(({ pid, command }) => pid !== process.pid && places.some(place =>
        command.startsWith(place) || (/^(?:\S*\/)?node\s/.test(command) && command.includes(place))));
}

/** @param {number} pid @param {NodeJS.Signals} signal */
function send(pid, signal) {
    try {
        process.kill(pid, signal);
        return true;
    } catch {
        return false; // Already gone.
    }
}

/**
 * Asks a server to stop and waits until it and everything it started are gone.
 * What is left after `graceMs` is killed.
 *
 * @param {{ pid?: number } | undefined} server
 * @param {{ graceMs?: number }} [options]
 * @returns {Promise<boolean>} whether nothing had to be killed
 */
export async function stopServer(server, { graceMs = GRACE_MS } = {}) {
    const pid = server?.pid;
    if (!pid) return true;
    // Read before it is asked: once it is gone, nothing says what it started.
    const started = treeOf(pid, processes());
    // Its group where it leads one (`detached`), which is how a Ctrl-C arrives.
    if (!send(-pid, "SIGTERM")) send(pid, "SIGTERM");
    const left = () => {
        const now = new Map(processes().map(one => [one.pid, one.pgid]));
        // The group too: a pid can be somebody else's by now.
        return started.filter(one => now.get(one.pid) === one.pgid);
    };
    const until = Date.now() + graceMs;
    while (left().length > 0 && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 200));
    const stuck = left();
    for (const { pid: remaining, command } of stuck) {
        console.warn(`Killed what did not stop within ${graceMs / 1000} s: ${command}`);
        send(remaining, "SIGKILL");
    }
    servers.delete(pid);
    return stuck.length === 0;
}

/** Stops the server `pid` when this process ends, unless {@link stopServer} did. @param {number} pid */
export function trackServer(pid) {
    install();
    servers.add(pid);
}

/** The server `pid` ended by itself: the number may be another's from now on. @param {number} pid */
export function forgetServer(pid) {
    servers.delete(pid);
}

/**
 * Makes `directory` this run's: removed now, with any server an earlier run
 * left in it, and again when this process ends.
 *
 * @param {string} directory
 */
export function claimDirectory(directory) {
    install();
    removeDirectory(directory);
    directories.add(directory);
}

/**
 * Runs a command when this process ends, before the directories go.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {() => void} call it when there is nothing left to do
 */
export function atEnd(command, args, options = {}) {
    install();
    const step = { ...options, command, args };
    steps.add(step);
    return () => {
        steps.delete(step);
    };
}

/** @param {string} directory */
function removeDirectory(directory) {
    for (const { pid } of runningFrom(directory)) send(pid, "SIGKILL");
    // Retried: what was just killed may have been writing in it.
    fs.rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}

function install() {
    if (installed) return;
    installed = true;
    process.on("exit", () => {
        if (!servers.size && !steps.size && !directories.size) return;
        spawnSync(process.execPath, [fileURLToPath(import.meta.url)], {
            input: JSON.stringify({ servers: [...servers], steps: [...steps], directories: [...directories] }),
            stdio: ["pipe", "inherit", "inherit"],
            // Out of the terminal's process group, which a second Ctrl-C goes to.
            detached: true
        });
    });
    for (const signal of /** @type {const} */ (["SIGINT", "SIGTERM", "SIGHUP"])) {
        // `setImmediate`: `tsx` is told first that the signal arrived.
        process.on(signal, () => setImmediate(() => process.exit(128 + os.constants.signals[signal])));
    }
}

/** What a run that ended left, from the process that saw it end. @param {{ servers: number[], steps: Step[], directories: string[] }} left */
function takeDown(left) {
    const all = processes();
    for (const server of left.servers) for (const { pid } of treeOf(server, all)) send(pid, "SIGKILL");
    for (const { command, args, cwd, env } of left.steps.reverse()) {
        const { error, status } = spawnSync(command, args, { cwd, env, stdio: "ignore" });
        if (error || status) console.error(`Could not clean up after the run: ${command} ${args.join(" ")}: ${error?.message ?? `exit ${status}`}`);
    }
    for (const directory of left.directories) {
        try {
            removeDirectory(directory);
        } catch (error) {
            console.error("Could not clean up after the run:", error);
        }
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    takeDown(JSON.parse(fs.readFileSync(0, "utf8")));
}
