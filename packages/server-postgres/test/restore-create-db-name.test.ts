/**
 * `cora db restore --create-db` creates the database it was asked for.
 *
 * It accepted only names Postgres reads without quotes, though it quotes the
 * name, so `--target-db app-restored` was refused — and only after the restore
 * had been confirmed.
 */

const mockQuery = jest.fn<Promise<{ rowCount: number; rows?: { owner: string }[] }>, [sql: string, values?: unknown[]]>();
jest.mock("execa", () => ({ execa: jest.fn() }));
jest.mock("pg", () => ({
    Client: class {
        connect = async () => undefined;
        end = async () => undefined;
        on = () => this;
        query = mockQuery;
    }
}));
import { ensureDatabaseExists, setDatabaseOwner } from "../src/backup/backup-service";
import { connectionCanName, parseDumpObjects, withDatabaseName } from "../src/backup/pg-tools";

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

describe("the owner of a database --create-db made", () => {
    const ran = () => mockQuery.mock.calls.map(([sql]) => sql).filter(sql => sql.startsWith("ALTER"));
    beforeEach(() => mockQuery.mockReset());

    // Restored by an administrator into a new server, the database stayed the
    // administrator's, and the app's role could not boot on it.
    it("is the role the backup names", async () => {
        const listed = "4398; 1262 16385 DATABASE - my shop cora_app\n6; 2615 16425 SCHEMA - cora cora_app\n";
        expect(parseDumpObjects(listed).databaseOwner).toBe("cora_app");

        mockQuery.mockResolvedValue({ rowCount: 1, rows: [{ owner: "postgres" }] });
        await expect(setDatabaseOwner(ADMIN, "my shop", "cora_app")).resolves.toBe(true);
        expect(ran()).toEqual(["ALTER DATABASE \"my shop\" OWNER TO \"cora_app\""]);
    });

    it("is read whole when the role's name has a space in it", () => {
        const listed = ";     dbname: my shop\n4398; 1262 16385 DATABASE - my shop app owner\n";
        expect(parseDumpObjects(listed).databaseOwner).toBe("app owner");
    });

    it("is left alone when it is already that role", async () => {
        mockQuery.mockResolvedValue({ rowCount: 1, rows: [{ owner: "cora_app" }] });
        await expect(setDatabaseOwner(ADMIN, "shop", "cora_app")).resolves.toBe(true);
        expect(ran()).toEqual([]);
    });

    it.each(["42501", "42704"])("is reported, not thrown, when it cannot be changed (%s)", async (code) => {
        mockQuery.mockResolvedValueOnce({ rowCount: 1, rows: [{ owner: "postgres" }] })
            .mockRejectedValueOnce(Object.assign(new Error("no"), { code }));
        await expect(setDatabaseOwner(ADMIN, "shop", "cora_app")).resolves.toBe(false);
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
