import { describe, expect, it, jest } from "@jest/globals";
import { retryingConcurrentDdl } from "../src/schema/boot-ddl";

const race = () => Object.assign(new Error("Failed query"), {
    cause: Object.assign(new Error("tuple concurrently updated"), { code: "XX000" })
});

/** Fails the first `failures` times, as a statement does that keeps losing the race. */
function losing(failures: number, error: () => Error = race) {
    const run = jest.fn(async (_text: string) => {
        if (run.mock.calls.length <= failures) throw error();
        return "done";
    });
    return run;
}

describe("retryingConcurrentDdl", () => {
    it.each([
        "GRANT USAGE ON SCHEMA cora TO cora_user",
        "ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT ON TABLES TO cora_user",
        "CREATE SCHEMA IF NOT EXISTS \"cora\";",
        "\n  CREATE OR REPLACE FUNCTION cora.uid() RETURNS text AS $$ SELECT 1 $$",
        "DO $cora$ BEGIN END $cora$"
    ])("tries %s again when another process won the race", async (statement) => {
        const run = losing(2);
        await expect(retryingConcurrentDdl(run)(statement)).resolves.toBe("done");
        expect(run).toHaveBeenCalledTimes(3);
    });

    it("gives up on one that never wins", async () => {
        const run = losing(100);
        await expect(retryingConcurrentDdl(run)("GRANT cora_user TO app")).rejects.toThrow("Failed query");
        expect(run.mock.calls.length).toBeLessThan(10);
    });

    it("runs once whatever is not idempotent, or did not lose a race", async () => {
        const insert = losing(1);
        await expect(retryingConcurrentDdl(insert)("INSERT INTO t VALUES (1)")).rejects.toThrow();
        expect(insert).toHaveBeenCalledTimes(1);
        const denied = losing(1, () => Object.assign(new Error("permission denied"), { code: "42501" }));
        await expect(retryingConcurrentDdl(denied)("GRANT SELECT ON t TO u")).rejects.toThrow("permission denied");
        expect(denied).toHaveBeenCalledTimes(1);
    });
});
