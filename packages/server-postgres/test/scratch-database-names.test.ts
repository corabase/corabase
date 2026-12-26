/**
 * Whose the scratch database `<db>_dev_diff` is, when more than one could claim
 * it: a command that was stopped, one that is running now, a person who made it
 * by hand, and the real database itself.
 *
 * Against a server small enough to be kept here: databases with their notes,
 * who may make them, and advisory locks that end with their connection.
 */
import { closeAppClients, createDevDatabase, dropDevDatabase, getDevDatabaseUrl } from "../src/cli-helpers";

const mockServer = {
    databases: new Map<string, string | null>(),
    locks: new Map<string, object>(),
    mayCreate: true,
    connections: 0
};

jest.mock("pg", () => ({
    Client: class {
        on() { return this; }
        async connect() { mockServer.connections += 1; }
        async end() {
            mockServer.connections -= 1;
            for (const [name, holder] of mockServer.locks) if (holder === this) mockServer.locks.delete(name);
        }
        async query(text: string, values: unknown[] = []) {
            if (text.includes("pg_try_advisory_lock")) {
                const name = String(values[1]);
                const holder = mockServer.locks.get(name);
                if (!holder) mockServer.locks.set(name, this);
                return { rows: [{ held: !holder || holder === this }] };
            }
            if (text.includes("FROM pg_database")) {
                const name = String(values[0]);
                const rows = mockServer.databases.has(name) ? [{ note: mockServer.databases.get(name) }] : [];
                return { rows, rowCount: rows.length };
            }
            const quoted = /DATABASE (?:IF EXISTS )?"((?:[^"]|"")+)"/.exec(text)?.[1].replace(/""/g, '"');
            if (quoted === undefined) return { rows: [] };
            if (text.startsWith("DROP")) mockServer.databases.delete(quoted);
            if (text.startsWith("CREATE")) {
                if (!mockServer.mayCreate) throw Object.assign(new Error("permission denied to create database"), { code: "42501" });
                if (mockServer.databases.has(quoted)) throw Object.assign(new Error("already exists"), { code: "42P04" });
                mockServer.databases.set(quoted, null);
            }
            if (text.startsWith("COMMENT")) mockServer.databases.set(quoted, /IS '([^']*)'/.exec(text)?.[1] ?? null);
            return { rows: [] };
        }
    }
}));

const URL = "postgresql://user:pass@localhost:5432/mydb";
const DEV_URL = "postgresql://user:pass@localhost:5432/mydb_dev_diff";
const names = () => [...mockServer.databases.keys()].sort();

beforeEach(() => {
    mockServer.databases.clear();
    mockServer.databases.set("mydb", null);
    mockServer.mayCreate = true;
    jest.spyOn(console, "log").mockImplementation(() => undefined);
});

afterEach(async () => {
    await closeAppClients();
    expect(mockServer.connections).toBe(0);
    jest.restoreAllMocks();
});

describe("the scratch database", () => {
    it("is made, and removed again", async () => {
        await expect(createDevDatabase(URL, DEV_URL)).resolves.toEqual({ kind: "created" });
        expect(names()).toEqual(["mydb", "mydb_dev_diff"]);
        await dropDevDatabase(URL, DEV_URL);
        expect(names()).toEqual(["mydb"]);
    });

    it("is left alone where somebody made it by hand", async () => {
        mockServer.databases.set("mydb_dev_diff", null);
        await expect(createDevDatabase(URL, DEV_URL)).resolves.toEqual({ kind: "existed" });
        expect(mockServer.databases.get("mydb_dev_diff")).toBeNull();
    });

    // Ctrl-C while Atlas plans leaves it half filled, and Atlas then refused
    // every push to that database as "not clean".
    it("is made again after a command that was stopped", async () => {
        await createDevDatabase(URL, DEV_URL);
        await closeAppClients();
        expect(names()).toContain("mydb_dev_diff");

        await expect(createDevDatabase(URL, DEV_URL)).resolves.toEqual({ kind: "created" });
        expect(names()).toEqual(["mydb", "mydb_dev_diff"]);
    });

    // The second dropped the first one's between two of its steps, and either
    // failed on `database "mydb_dev_diff" does not exist`.
    it("is a second one while another command plans in it", async () => {
        await createDevDatabase(URL, DEV_URL);
        const second = await createDevDatabase(URL, DEV_URL);

        expect(second).toMatchObject({ kind: "created", devDatabaseUrl: expect.stringMatching(/\/mydb_[0-9a-f]{6}_dev_diff$/) });
        expect(names()).toHaveLength(3);
        await dropDevDatabase(URL, second.kind === "created" ? second.devDatabaseUrl ?? "" : "");
        expect(names()).toEqual(["mydb", "mydb_dev_diff"]);
    });

    it("that a stopped command of another role left does not stop one that may make none", async () => {
        await createDevDatabase(URL, DEV_URL);
        mockServer.mayCreate = false;
        await expect(createDevDatabase(URL, DEV_URL)).resolves.toMatchObject({ kind: "failed", error: { code: "42501" } });
        expect(names()).toContain("mydb_dev_diff");
    });
});

describe("its name", () => {
    // The CREATE was given the URL's spelling, and Atlas looked for the other.
    it.each([["my%20app", "my app"], ["caf%C3%A9", "café"], ["a%22b", 'a"b']])("is the server's, not the URL's: %s", async (inUrl, name) => {
        const url = `postgresql://user:pass@localhost:5432/${inUrl}`;
        await createDevDatabase(url, getDevDatabaseUrl(url));
        expect(names()).toContain(`${name}_dev_diff`);
        await dropDevDatabase(url, getDevDatabaseUrl(url));
        expect(names()).toEqual(["mydb"]);
    });

    // Postgres cuts a name at 63 bytes: `<63 letters>_dev_diff` is the database
    // being pushed to, and Atlas was told to plan in it.
    it.each(["e".repeat(63), "é".repeat(31)])("leaves room for the ending: %s", (name) => {
        const scratch = decodeURIComponent(getDevDatabaseUrl(`postgresql://u@h/${name}`).split("/").at(-1) ?? "");
        expect(scratch).toMatch(/^(e|é)+_dev_diff$/);
        expect(Buffer.byteLength(scratch)).toBeLessThanOrEqual(63);
    });
});
