import { describe, it, expect, jest, beforeEach, afterEach } from "@jest/globals";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { CommitVisibility, snapshotSees } from "../src/services/cdc/commit-visibility";
import { applyAuthContext } from "../src/security/rls-enforcement";
import { logger } from "@corabase/server";
import type { CdcChangeEvent } from "../src/services/cdc/CdcListener";

/**
 * With a synchronous standby, the WAL stream announces a commit before other
 * sessions see it. The whole path runs in e2e/cdc-wal-e2e.test.ts; here, who
 * asks the database what, and when.
 */

describe("snapshotSees", () => {
    it.each([
        ["below every running transaction", "100:110:100,105", 99, true],
        ["running", "100:110:100,105", 105, false],
        ["ended, between running ones", "100:110:100,105", 104, true],
        ["not begun when the snapshot was taken", "100:110:100", 110, false],
        ["nothing running", "110:110:", 109, true],
        ["the same id, epochs later", "4294967396:4294967406:4294967401", 105, false],
        ["seen, epochs later", "4294967396:4294967406:4294967401", 104, true],
        ["before the 32-bit id wrapped", "4294967300:4294967306:", 4294967290, true],
        ["wrapped after the snapshot", "4294967290:4294967290:", 3, false]
    ])("%s", (_what, snapshot, xid, seen) => {
        expect(snapshotSees(snapshot, xid)).toBe(seen);
    });

    it("reads what Postgres writes, taken along with the caller's context", async () => {
        const pglite = new PGlite();
        await pglite.waitReady;
        const auth = { uid: "u", roles: [] };
        const [before, own, none] = await drizzle(pglite).transaction(async (tx) => {
            const snapshot = await applyAuthContext(tx, auth, undefined, { snapshot: true });
            const { rows } = await tx.execute<{ xid: string }>("SELECT pg_current_xact_id()::text AS xid");
            return [snapshot, Number(rows[0].xid), await applyAuthContext(tx, auth)];
        });
        const after = await drizzle(pglite).transaction((tx) => applyAuthContext(tx, auth, undefined, { snapshot: true }));
        await pglite.close();
        expect(none).toBeUndefined();
        expect(snapshotSees(before ?? "", own)).toBe(false);
        expect(snapshotSees(after ?? "", own)).toBe(true);
    });
});

describe("CommitVisibility", () => {
    const change = (xid: number | undefined, table = "posts"): CdcChangeEvent => ({ schema: "public", table, op: "UPDATE", row: { id: 1 }, xid });
    /** Everything below `xid` can be seen. */
    const upTo = (xid: number) => `${xid}:${xid}:`;
    let now: string;
    const readSnapshot = jest.fn(async (): Promise<string | undefined> => now);
    /** The id a transaction begun now would get: everything announced was begun, unless a test says otherwise. */
    let next: string | undefined;
    const readNextXid = jest.fn(async (): Promise<string | undefined> => next);
    const announce = jest.fn();
    let commits: CommitVisibility;

    beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ["performance"] });
        now = upTo(10);
        next = "1000";
        readSnapshot.mockReset().mockImplementation(async () => now);
        readNextXid.mockReset().mockImplementation(async () => next);
        announce.mockReset();
        commits = new CommitVisibility(readSnapshot, announce, readNextXid);
    });
    afterEach(() => { commits.clear(); jest.useRealTimers(); });

    it("asks nothing for changes without a transaction (the capture triggers), nor for commits that can be seen", async () => {
        commits.note([change(undefined)]);
        expect(commits.beginRead()).toBeUndefined();

        commits.note([change(5), change(5), change(6, "tags")]);
        commits.beginRead()?.(upTo(10));
        expect(commits.beginRead()).toBeUndefined();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(readSnapshot).not.toHaveBeenCalled();
        expect(announce).not.toHaveBeenCalled();
    });

    it("announces the tables of a missed commit again, once, when it can be seen", async () => {
        commits.note([change(20), change(20, "tags"), change(5, "other")]);
        commits.beginRead()?.(upTo(10));
        await jest.advanceTimersByTimeAsync(5_000);
        expect(announce).not.toHaveBeenCalled();
        const polls = readSnapshot.mock.calls.length;
        expect(polls).toBeLessThan(10);

        now = upTo(21);
        await jest.advanceTimersByTimeAsync(2_000);
        expect(announce.mock.calls).toEqual([[[{ schema: "public", table: "posts" }, { schema: "public", table: "tags" }]]]);
        await jest.advanceTimersByTimeAsync(60_000);
        expect(readSnapshot).toHaveBeenCalledTimes(polls + 1);
    });

    it("announces it also when another read has seen it since the one that missed it began", async () => {
        commits.note([change(20)]);
        const early = commits.beginRead();
        const late = commits.beginRead();
        late?.(upTo(21));
        early?.(upTo(10));
        now = upTo(21);
        await jest.advanceTimersByTimeAsync(200);
        expect(announce).toHaveBeenCalledTimes(1);
    });

    it("keeps looking when the database cannot be asked", async () => {
        commits.note([change(20)]);
        commits.beginRead()?.(upTo(10));
        readSnapshot.mockRejectedValueOnce(new Error("Connection terminated"));
        now = upTo(21);
        await jest.advanceTimersByTimeAsync(1_000);
        expect(announce).toHaveBeenCalledTimes(1);
    });

    it("waits for a standby that is away for hours, looking seldom, and still announces the commit", async () => {
        commits.note([change(20)]);
        commits.beginRead()?.(upTo(10));
        await jest.advanceTimersByTimeAsync(60_000);
        readSnapshot.mockClear();
        await jest.advanceTimersByTimeAsync(3 * 60 * 60_000);
        expect(announce).not.toHaveBeenCalled();
        expect(readSnapshot.mock.calls.length).toBeLessThanOrEqual(3 * 60 * 6 + 1);

        now = upTo(21);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(announce).toHaveBeenCalledTimes(1);
    });

    it("looks soon again for a commit missed while an old one is waited for", async () => {
        commits.note([change(20, "old")]);
        commits.beginRead()?.(upTo(10));
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        commits.note([change(5)]);
        commits.beginRead()?.("4:21:5,20");
        now = "20:21:20";
        await jest.advanceTimersByTimeAsync(200);
        expect(announce.mock.calls).toEqual([[[{ schema: "public", table: "posts" }]]]);
    });

    // The connection moved to a server that never had the transaction: one
    // restored from a backup, or a standby promoted without it.
    it("gives up a commit the database has not begun: announces its table once, says so once, and stops", async () => {
        const warn = jest.spyOn(logger, "warn").mockImplementation(() => undefined);
        next = "11";
        commits.note([change(20), change(21, "tags")]);
        commits.beginRead()?.(upTo(10));
        await jest.advanceTimersByTimeAsync(30_000);
        expect(announce).not.toHaveBeenCalled();
        await jest.advanceTimersByTimeAsync(60_000);
        expect(announce.mock.calls).toEqual([[[{ schema: "public", table: "posts" }, { schema: "public", table: "tags" }]]]);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(commits.beginRead()).toBeUndefined();

        readSnapshot.mockClear();
        await jest.advanceTimersByTimeAsync(60 * 60_000);
        expect(readSnapshot).not.toHaveBeenCalled();
        warn.mockRestore();
    });

    it("gives up none when the database cannot say (a server in recovery)", async () => {
        commits.note([change(20)]);
        commits.beginRead()?.(upTo(10));
        readNextXid.mockRejectedValue(new Error("cannot assign TransactionIds during recovery"));
        await jest.advanceTimersByTimeAsync(10 * 60_000);
        expect(announce).not.toHaveBeenCalled();
        now = upTo(21);
        await jest.advanceTimersByTimeAsync(10_000);
        expect(announce).toHaveBeenCalledTimes(1);
    });

    it("does not hold up the process over a great many commits", async () => {
        now = upTo(100_000);
        commits.note(Array.from({ length: 200_000 }, (_, xid) => change(xid)));
        const startedAt = performance.now();
        await jest.advanceTimersByTimeAsync(1_000);
        expect(readSnapshot).toHaveBeenCalled();
        // Comparing each with each takes tens of times as long.
        expect(performance.now() - startedAt).toBeLessThan(2_000);
    });

    it("does not collect commits nobody reads after", async () => {
        now = upTo(1_000_000);
        for (let xid = 1; xid <= 5_000; xid++) commits.note([change(xid)]);
        await jest.advanceTimersByTimeAsync(1_000);
        expect(readSnapshot).toHaveBeenCalledTimes(1);
        expect(commits.beginRead()).toBeUndefined();
        expect(announce).not.toHaveBeenCalled();
    });
});
