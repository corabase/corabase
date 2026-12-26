/** @jest-environment node */
import net from "node:net";
import type { AddressInfo } from "node:net";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import { createPostgresBootstrapper } from "../src/PostgresBootstrapper";

/** Asks for the password in clear, as `password` in pg_hba.conf does, and hangs up once it has it. */
async function serverAskingForPassword(): Promise<{ port: number; answers: string[]; close(): Promise<void> }> {
    const answers: string[] = [];
    const server = net.createServer(socket => {
        socket.on("error", () => undefined);
        socket.once("data", () => {
            socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]));
            socket.once("data", answer => {
                answers.push(Buffer.from(answer.toString()).subarray(5, -1).toString("utf8"));
                socket.destroy();
            });
        });
    });
    await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
    return {
        port: (server.address() as AddressInfo).port,
        answers,
        close: () => new Promise(resolve => { server.close(() => resolve()); })
    };
}

/**
 * node-postgres hides a pool's password from enumeration, so a copy of its
 * settings has none: the lock then fails to log in on every boot, and
 * replicas provision at once as before there was one.
 */
describe("the provisioning lock's own connection", () => {
    it("logs in with the password of a pool that was given one beside the host", async () => {
        const server = await serverAskingForPassword();
        const pool = new Pool({ host: "127.0.0.1", port: server.port, user: "app", database: "app", password: "from the pool" });
        try {
            const release = await createPostgresBootstrapper({ connection: drizzle(pool) }).holdProvisioningLock?.();
            await release?.();

            expect(server.answers).toEqual(["from the pool"]);
        } finally {
            await pool.end();
            await server.close();
        }
    });
});
