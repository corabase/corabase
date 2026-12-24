/**
 * Ending the servers `cora dev` started, with everything they started in turn.
 *
 * Both run detached, in a process group of their own, behind a shell and a
 * package manager — so the group is what has to go, not the pid.
 */
import { execaCommandSync, type ResultPromise } from "execa";

/** How often a group whose first process has ended is looked at again. */
const LOOK_AGAIN_MS = 1_000;

/** The groups with nothing left in them. */
const gone = new WeakSet<ResultPromise>();

function hasMembers(group: number): boolean {
    try {
        process.kill(-group, 0);
        return true;
    } catch {
        return false;
    }
}

/**
 * Notice when `child`'s group has emptied, so that {@link killChildTree} leaves
 * its number alone from then on. The system keeps a number for as long as the
 * group has a member and gives it to somebody else's after that: a frontend
 * that crashed in the morning was still killed by number at Ctrl+C that evening.
 */
export function followChildTree(child: ResultPromise): void {
    const { pid } = child;
    if (!pid) return;
    const look = (): void => {
        if (process.platform !== "win32" && hasMembers(pid)) setTimeout(look, LOOK_AGAIN_MS).unref();
        else gone.add(child);
    };
    child.on("exit", look);
}

/** Kill `child`, given to {@link followChildTree} when it was started, and all it started. */
export function killChildTree(child: ResultPromise): void {
    if (child.killed || gone.has(child)) return;
    try {
        if (!child.pid) throw new Error("no pid");
        if (process.platform === "win32") {
            execaCommandSync(`taskkill /pid ${child.pid} /T /F`);
        } else {
            process.kill(-child.pid, "SIGKILL");
        }
    } catch {
        try {
            child.kill("SIGKILL");
        } catch {
            // Already gone.
        }
    }
}
