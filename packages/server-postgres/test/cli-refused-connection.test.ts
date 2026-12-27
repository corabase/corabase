/**
 * A database that refuses the connection is the whole answer to a push and a
 * migrate, once.
 *
 * Both take the provisioning lock before their first real step, on a
 * connection of its own, so a wrong password was reported first as "Could not
 * take the lock that keeps two processes from provisioning this database at
 * once", and only then as a wrong password.
 */
import { spawn } from "child_process";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { jest } from "@jest/globals";
import { checkDatabaseConnectivity } from "../src/cli-errors";

const packageRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(packageRoot, "..", "..");

/** A Postgres that answers every login with what `refusal` says. */
let refusal = { code: "28P01", message: 'password authentication failed for user "app"' };
let connections = 0;
function refusingServer(): net.Server {
    return net.createServer(socket => {
        connections += 1;
        socket.on("error", () => undefined);
        socket.once("data", () => {
            const body = Buffer.from(["SFATAL", "VFATAL", `C${refusal.code}`, `M${refusal.message}`].map(field => `${field}\0`).join("") + "\0");
            const message = Buffer.alloc(5 + body.length);
            message.write("E", 0);
            message.writeInt32BE(4 + body.length, 1);
            body.copy(message, 5);
            socket.end(message);
        });
    });
}

let work: string;
let server: net.Server;
let url: string;

beforeAll(async () => {
    work = fs.mkdtempSync(path.join(os.tmpdir(), "corabase-refused-"));
    fs.mkdirSync(path.join(work, "schema"));
    fs.writeFileSync(path.join(work, "package.json"), JSON.stringify({ name: "refused", type: "module" }));
    fs.writeFileSync(path.join(work, "schema", "index.ts"),
        'import { col, defineTable } from "@corabase/types";\n' +
        'export const items = defineTable("items", { columns: { id: col.integer().primaryKey() }, rls: "admin-only" });\n');
    server = refusingServer();
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("no port");
    url = `postgresql://app:secret@127.0.0.1:${address.port}/shop`;
});

afterAll(async () => {
    await new Promise(resolve => server.close(resolve));
    fs.rmSync(work, { recursive: true, force: true });
});

function driver(...args: string[]): Promise<{ status: number | null; output: string }> {
    return new Promise(resolve => {
        const child = spawn(path.join(repoRoot, "node_modules", ".bin", "tsx"), [path.join(packageRoot, "src", "cli.ts"), ...args], {
            cwd: work,
            stdio: ["ignore", "pipe", "pipe"],
            env: {
                ...process.env,
                DATABASE_URL: url,
                NO_COLOR: "1",
                NODE_OPTIONS: "",
                TSX_TSCONFIG_PATH: path.join(repoRoot, "tsconfig.typecheck.json")
            }
        });
        let output = "";
        child.stdout.on("data", chunk => { output += chunk; });
        child.stderr.on("data", chunk => { output += chunk; });
        child.on("close", status => resolve({ status, output }));
    });
}

it.each(["push", "migrate"])("db %s reports a wrong password once, and not as a lock", async command => {
    const { status, output } = await driver("db", command);

    expect(output).not.toContain("Could not take the lock");
    expect(output.match(/Authentication failed for user/g)).toHaveLength(1);
    expect(status).toBe(1);
}, 60_000);

// It was asked three times, a minute and a quarter each where nothing answers.
it("doctor asks a database that opens no connection once", async () => {
    connections = 0;
    const { status, output } = await driver("doctor");

    expect(output.match(/Authentication failed for user/g)).toHaveLength(1);
    expect(output).toContain("RLS policies, search on large tables: not checked");
    expect(connections).toBe(1);
    expect(status).toBe(1);
}, 60_000);

describe("a database the server does not have", () => {
    beforeAll(() => { refusal = { code: "3D000", message: 'database "shop" does not exist' }; });

    // It warned that the connection "could not be verified", went on "anyway",
    // and stopped on the same sentence with nothing to do about it.
    it.each([["db", "push"], ["db", "migrate"], ["db", "branch", "list"]])("%s %s says so once, and how to create it", async (...command) => {
        const { status, output } = await driver(...command);

        expect(output).toContain('Database "shop" does not exist at 127.0.0.1');
        expect(output).toContain('CREATE DATABASE "shop";');
        expect(output).not.toContain("Proceeding anyway");
        expect(output).not.toContain("SELECT");
        expect(status).toBe(1);
    }, 60_000);

    it("is no failure for a restore that creates it", async () => {
        const exit = jest.spyOn(process, "exit").mockImplementation(() => { throw new Error("exited"); });
        const said = jest.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            await expect(checkDatabaseConnectivity(url, { mayBeMissing: true })).resolves.toBeUndefined();
            expect(said).not.toHaveBeenCalled();
            await expect(checkDatabaseConnectivity(url)).rejects.toThrow("exited");
        } finally {
            exit.mockRestore();
            said.mockRestore();
        }
    });
});

describe("a project that has no migration files yet", () => {
    /** Lets everybody in, and answers every query with no rows. */
    const message = (type: string, body = ""): Buffer => {
        const bytes = Buffer.alloc(5 + Buffer.byteLength(body));
        bytes.write(type, 0);
        bytes.writeInt32BE(4 + Buffer.byteLength(body), 1);
        bytes.write(body, 5);
        return bytes;
    };
    const ready = message("Z", "I");
    let open: net.Server;
    let refusing: string;

    beforeAll(async () => {
        open = net.createServer(socket => {
            socket.on("error", () => undefined);
            socket.once("data", () => {
                socket.write(Buffer.concat([message("R", "\0\0\0\0"), ready]));
                socket.on("data", () => socket.write(Buffer.concat([message("C", "SELECT 0\0"), ready])));
            });
        });
        await new Promise<void>(resolve => open.listen(0, "127.0.0.1", resolve));
        const address = open.address();
        if (address === null || typeof address === "string") throw new Error("no port");
        refusing = url;
        url = `postgresql://app:secret@127.0.0.1:${address.port}/shop`;
    });
    afterAll(async () => {
        url = refusing;
        await new Promise(resolve => open.close(resolve));
    });

    // Atlas answered: "sql/migrate: stat drizzle/migrations: no such file or directory".
    it("db migrate names the command that writes the first one", async () => {
        const { status, output } = await driver("db", "migrate");

        expect(output).toContain("There are no migrations to apply: drizzle/migrations does not exist yet.");
        expect(output).toContain("cora db generate");
        expect(output).not.toContain("no such file or directory");
        expect(status).toBe(1);
    }, 60_000);
});
