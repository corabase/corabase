import { connect, createServer, type Server, type Socket } from "node:net";

/**
 * A relay to Postgres that can lose an answer: once armed with a pattern, the
 * next thing sent that matches it reaches the database, and what the database
 * says to it is never passed back — both ends are closed instead. The
 * statement ran, and whoever sent it cannot know that.
 */
export interface LostAnswerRelay {
    /** The database's URL, through the relay. */
    url: string;
    /**
     * Lose the answer to the next `times` messages matching `pattern`, read as
     * the text of the frontend's messages. With `deliver: false` the message
     * is lost instead: the database never hears of it.
     */
    loseAnswerTo(pattern: RegExp, options?: { times?: number; deliver?: boolean }): void;
    /** How many answers were lost. */
    lost(): number;
    close(): Promise<void>;
}

export async function startLostAnswerRelay(connectionString: string): Promise<LostAnswerRelay> {
    const target = new URL(connectionString);
    const sockets = new Set<Socket>();
    let armed: { pattern: RegExp; left: number; deliver: boolean } | undefined;
    let lost = 0;

    const relay: Server = createServer(near => {
        const far = connect({ host: target.hostname, port: Number(target.port) });
        let losing = false;
        const hangUp = () => { near.destroy(); far.destroy(); };
        for (const socket of [near, far]) {
            sockets.add(socket);
            socket.on("error", hangUp);
            socket.on("close", () => { sockets.delete(socket); hangUp(); });
        }
        near.on("data", data => {
            if (!losing && armed && armed.pattern.test(data.toString("latin1"))) {
                losing = true;
                lost += 1;
                const { deliver } = armed;
                armed.left -= 1;
                if (armed.left <= 0) armed = undefined;
                if (!deliver) return hangUp();
            }
            far.write(data);
        });
        far.on("data", data => {
            if (losing) hangUp();
            else near.write(data);
        });
    });
    await new Promise<void>(resolve => relay.listen(0, "127.0.0.1", resolve));
    const address = relay.address();
    if (address === null || typeof address === "string") throw new Error("the relay has no port");
    const url = new URL(connectionString);
    url.hostname = "127.0.0.1";
    url.port = String(address.port);

    return {
        url: url.toString(),
        loseAnswerTo(pattern, { times = 1, deliver = true } = {}) {
            armed = { pattern, left: times, deliver };
        },
        lost: () => lost,
        async close() {
            for (const socket of sockets) socket.destroy();
            await new Promise(resolve => relay.close(resolve));
        }
    };
}
