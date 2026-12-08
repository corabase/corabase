/**
 * `cora cloud db pitr status` after a staged recovery.
 *
 * `pitr restore` only stages a recovered copy, and tells the reader to watch it
 * with `pitr status`. That read only the live database's recovery window
 * (`backup/pitr-status`), so the staged copy, recovering, ready or failed, was
 * nowhere to be seen. Pinned: `status` also reads the restore's progress
 * (`backup/pitr-restore-status`) and prints its stage and whether cutover is
 * possible; a control plane that cannot answer it leaves the window alone.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { CorabaseApiError } from "@corabase/client";
import { setJsonModeForTest } from "./context";

vi.mock("./context", async (importOriginal) => {
    const actual = await importOriginal<typeof import("./context")>();
    return {
        ...actual,
        requireClient: vi.fn(),
        requireProject: vi.fn(async () => "p1")
    };
});

import * as context from "./context";
import { fakeCloudClient } from "../../../test/helpers/cloud-client";
import { dbCommand } from "./databases";

const WINDOW = {
    available: true,
    firstRecoverabilityPoint: "2026-12-01T00:00:00Z",
    lastSuccessfulBackup: "2026-12-08T03:00:00Z",
    message: null
};
const STAGED = {
    staged: true,
    stage: "recovering",
    message: "Recovering to 2026-12-07T10:00:00Z.",
    targetTime: "2026-12-07T10:00:00Z",
    cutover: { available: false, state: "unavailable", reason: "The recovered copy is not ready yet." }
};

let restoreAnswer: () => unknown;

const invoke = vi.fn(async (_name: string, _body: unknown, opts?: { method?: string; path?: string }) => {
    if (opts?.path === "pitr-status/p1") return WINDOW;
    if (opts?.path === "pitr-restore-status/p1") return restoreAnswer();
    throw new Error(`unexpected call ${opts?.path}`);
});

async function output(run: () => Promise<unknown>): Promise<string> {
    const chunks: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => { chunks.push(args.map(String).join(" ")); });
    const write = vi.spyOn(process.stdout, "write").mockImplementation((chunk) => { chunks.push(String(chunk)); return true; });
    try {
        await run();
    } finally {
        log.mockRestore();
        write.mockRestore();
    }
    return chunks.join("\n");
}

const argv = (...words: string[]) => ["node", "cora", "cloud", "db", "pitr", ...words];

beforeEach(() => {
    restoreAnswer = () => STAGED;
    vi.mocked(context.requireClient).mockResolvedValue({ client: fakeCloudClient({ invoke }), url: "https://cp.example" });
});
afterEach(() => {
    setJsonModeForTest(false);
    vi.clearAllMocks();
});

describe("cora cloud db pitr status", () => {
    it("carries the staged restore beside the recovery window in --json", async () => {
        setJsonModeForTest(true);
        const out = JSON.parse(await output(() => dbCommand("pitr", argv("status", "--json"))));
        expect(out).toEqual({ ...WINDOW, restore: STAGED });
        expect(invoke).toHaveBeenCalledWith("backup", undefined, { method: "GET", path: "pitr-restore-status/p1" });
    });

    it("prints the restore's stage and why cutover is not possible yet", async () => {
        setJsonModeForTest(false);
        const out = await output(() => dbCommand("pitr", argv("status")));
        expect(out).toContain("Staged restore");
        expect(out).toContain("recovering");
        expect(out).toContain("2026-12-07T10:00:00Z");
        expect(out).toContain("The recovered copy is not ready yet.");
    });

    it("says cutover is ready when it is", async () => {
        restoreAnswer = () => ({ ...STAGED, stage: "ready", cutover: { available: true, state: "available", reason: "Ready." } });
        const out = await output(() => dbCommand("pitr", argv("status")));
        expect(out).toContain("cora cloud db pitr cutover --yes");
    });

    it("says no restore is staged when none is", async () => {
        restoreAnswer = () => ({ staged: false, stage: null, message: "No restore is staged for this project.", cutover: { available: false } });
        const out = await output(() => dbCommand("pitr", argv("status")));
        expect(out).toContain("No restore is staged for this project.");
    });

    it("still prints the window when the restore's progress cannot be read", async () => {
        setJsonModeForTest(true);
        restoreAnswer = () => { throw new CorabaseApiError("Not Found", { status: 404 }); };
        const out = JSON.parse(await output(() => dbCommand("pitr", argv("status", "--json"))));
        expect(out).toEqual({ ...WINDOW, restore: null });
    });
});
