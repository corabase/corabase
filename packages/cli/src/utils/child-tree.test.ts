import { execa, type ResultPromise } from "execa";
import { afterEach, describe, expect, it, vi } from "vitest";
import { followChildTree, killChildTree } from "./child-tree";

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0);
        return true;
    } catch {
        return false;
    }
};

const started: ResultPromise[] = [];
/** A shell in a group of its own, as `cora dev` starts its servers. */
function server(script: string): ResultPromise {
    const child = execa("sh", ["-c", script], { detached: true, stdout: "pipe", reject: false });
    started.push(child);
    followChildTree(child);
    return child;
}

afterEach(() => {
    vi.restoreAllMocks();
    started.splice(0).forEach(killChildTree);
});

describe.skipIf(process.platform === "win32")("killChildTree", () => {
    // Its number belongs to whoever the system gives it next: `cora dev` runs
    // for days, and killed by it a server that had crashed long before.
    it("does not kill by the number of a server that has ended", async () => {
        const child = server("exit 1");
        await child;
        const kill = vi.spyOn(process, "kill").mockReturnValue(true);
        killChildTree(child);
        expect(kill).not.toHaveBeenCalled();
    });

    it("ends what a server left running behind it", async () => {
        const child = server("sleep 60 >/dev/null 2>&1 & echo $!");
        const { stdout } = await child;
        const left = Number(stdout);
        expect(alive(left)).toBe(true);
        killChildTree(child);
        await vi.waitFor(() => expect(alive(left)).toBe(false));
    });

    it("ends one that is running, the first time and not the second", async () => {
        const child = server("sleep 60");
        killChildTree(child);
        expect((await child).signal).toBe("SIGKILL");
        const kill = vi.spyOn(process, "kill");
        // Once the system has cleared the group away, which Linux may do a moment after the exit.
        await vi.waitFor(() => {
            kill.mockClear();
            killChildTree(child);
            expect(kill).not.toHaveBeenCalled();
        }, 5_000);
    });
});
