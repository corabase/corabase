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

const packageRoot = path.resolve(__dirname, "..");
const repoRoot = path.resolve(packageRoot, "..", "..");

/** A Postgres that answers every login with 28P01. */
function refusingServer(): net.Server {
    const fields = ["SFATAL", "VFATAL", "C28P01", 'Mpassword authentication failed for user "app"'].map(field => `${field}\0`).join("") + "\0";
    const body = Buffer.from(fields);
    const message = Buffer.alloc(5 + body.length);
    message.write("E", 0);
    message.writeInt32BE(4 + body.length, 1);
    body.copy(message, 5);
    return net.createServer(socket => {
        socket.on("error", () => undefined);
        socket.once("data", () => socket.end(message));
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
