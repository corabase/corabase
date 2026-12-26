/** @jest-environment node */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { chunksWithReaderPauses, STORE_LIMITS } from "../src/storage/store-calls";

/**
 * A reader that pauses keeps its own connection from counting as idle. Once
 * its body has all arrived, the connection is the next call's.
 */
describe("a reader that pauses on a body that has all arrived", () => {
    const limits = { ...STORE_LIMITS };
    let store: http.Server;
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });

    beforeEach(async () => {
        STORE_LIMITS.idleMs = 200;
        store = http.createServer((req, res) => { if (req.url === "/small") res.end("all of it"); });
        await new Promise<void>(resolve => store.listen(0, "127.0.0.1", resolve));
    });
    afterEach(async () => {
        Object.assign(STORE_LIMITS, limits);
        agent.destroy();
        store.closeAllConnections();
        await new Promise(resolve => store.close(resolve));
    });

    const ask = (path: string) => http.get({ host: "127.0.0.1", port: (store.address() as AddressInfo).port, path, agent });

    it("does not keep the next call on that connection waiting for a store that hangs", async () => {
        const first = await new Promise<http.IncomingMessage>(resolve => { ask("/small").on("response", resolve); });
        const connection = first.socket;
        const reader = chunksWithReaderPauses(first);
        expect(String((await reader.next()).value)).toBe("all of it");

        const hung = ask("/hang");
        hung.on("error", () => undefined);
        await new Promise(resolve => { hung.on("socket", resolve); });
        expect(hung.socket).toBe(connection);
        const cut = await Promise.race([
            new Promise(resolve => { hung.setTimeout(STORE_LIMITS.idleMs, () => resolve("cut")); }),
            new Promise(resolve => setTimeout(resolve, 10_000, "still waiting"))
        ]);
        await reader.return(undefined);

        expect(cut).toBe("cut");
    });
});
