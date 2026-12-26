/**
 * `connect_timeout` in DATABASE_URL is the user's own answer to how long a
 * command waits for the server.
 *
 * Every PostgreSQL tool reads it and the `pg` driver does not, so the CLI's own
 * 30 seconds won: a server that takes 40 to wake could not be reached by any
 * `cora db` command, whatever the URL said.
 */
import net from "net";
import { connectTimeoutMs, withAppClient } from "../src/cli-helpers";

const URL_ = "postgresql://app@db.example:5432/app";

describe("how long a command waits for the server", () => {
    it.each([
        [URL_, 30_000],
        [`${URL_}?sslmode=require`, 30_000],
        [`${URL_}?connect_timeout=90`, 90_000],
        [`${URL_}?sslmode=require&connect_timeout=5&application_name=x`, 5_000],
        // No limit, as libpq reads both. `pg` reads 0 that way too.
        [`${URL_}?connect_timeout=0`, 0],
        [`${URL_}?connect_timeout=-1`, 0],
        // Over what a timer holds, it would fire at once.
        [`${URL_}?connect_timeout=99999999`, 2 ** 31 - 1],
        [`${URL_}?connect_timeout=soon`, 30_000]
    ])("%s", (url, expected) => {
        expect(connectTimeoutMs(url)).toBe(expected);
    });

    it("reaches the connection every step shares", async () => {
        // Accepts, and never says a word.
        const sockets: net.Socket[] = [];
        const silent = net.createServer(socket => { sockets.push(socket); });
        await new Promise<void>(resolve => silent.listen(0, "127.0.0.1", resolve));
        const address = silent.address();
        const port = typeof address === "object" && address ? address.port : 0;
        try {
            const from = Date.now();
            await expect(withAppClient(`postgresql://app@127.0.0.1:${port}/app?connect_timeout=1`, async () => undefined))
                .rejects.toThrow(/timeout/i);
            expect(Date.now() - from).toBeLessThan(5_000);
        } finally {
            for (const socket of sockets) socket.destroy();
            await new Promise(resolve => silent.close(resolve));
        }
    });
});
