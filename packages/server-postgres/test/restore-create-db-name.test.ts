/**
 * `cora db restore --create-db` creates the database it was asked for.
 *
 * It accepted only names Postgres reads without quotes, though it quotes the
 * name, so `--target-db app-restored` was refused — and only after the restore
 * had been confirmed.
 */

const mockQuery = jest.fn<Promise<{ rowCount: number }>, [sql: string, values?: unknown[]]>();
jest.mock("execa", () => ({ execa: jest.fn() }));
jest.mock("pg", () => ({
    Client: class {
        connect = async () => undefined;
        end = async () => undefined;
        on = () => this;
        query = mockQuery;
    }
}));
import { ensureDatabaseExists } from "../src/backup/backup-service";
import { connectionCanName, withDatabaseName } from "../src/backup/pg-tools";

const ADMIN = "postgresql://app@127.0.0.1:1/app";

describe("ensureDatabaseExists", () => {
    beforeEach(() => mockQuery.mockReset().mockResolvedValue({ rowCount: 0 }));

    it.each([
        ["app_restored", "\"app_restored\""],
        ["app-restored", "\"app-restored\""],
        ["2026-12-22", "\"2026-12-22\""],
        ["x\"; DROP DATABASE app; --", "\"x\"\"; DROP DATABASE app; --\""]
    ])("creates %s", async (name, quoted) => {
        await expect(ensureDatabaseExists(ADMIN, name)).resolves.toBe(true);
        expect(mockQuery.mock.calls.map(([sql]) => sql).at(-1)).toBe(`CREATE DATABASE ${quoted}`);
    });

    it("refuses a name its connection string would turn into another", async () => {
        await expect(ensureDatabaseExists(ADMIN, "a%20b")).rejects.toThrow("Invalid database name: \"a%20b\"");
        expect(mockQuery.mock.calls.filter(([sql]) => sql.startsWith("CREATE"))).toEqual([]);
    });
});

describe("connectionCanName", () => {
    it.each(["app", "app-restored", "my db", "café"])("%s", (name) => {
        expect(connectionCanName(name)).toBe(true);
        expect(decodeURI(new URL(withDatabaseName(ADMIN, name)).pathname)).toBe(`/${name}`);
    });
    it.each(["a%20b", "a#b", "a?b", "100%", "."])("not %s", (name) => {
        expect(connectionCanName(name)).toBe(false);
    });
});
