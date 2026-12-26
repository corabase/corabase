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
     * is lost instead: the database never hears of it. With `hold: true` the
     * connection stays open and silent, for a sender that is about to die.
     */
    loseAnswerTo(pattern: RegExp, options?: { times?: number; deliver?: boolean; hold?: boolean }): void;
    /** Whether the database can be reached at all from here on. */
    setDown(down: boolean): void;
    /** How many answers were lost. */
    lost(): number;
    close(): Promise<void>;
}

export async function startLostAnswerRelay(connectionString: string): Promise<LostAnswerRelay> {
    const target = new URL(connectionString);
    const sockets = new Set<Socket>();
    let armed: { pattern: RegExp; left: number; deliver: boolean; hold: boolean } | undefined;
    let lost = 0;
    let down = false;

    const relay: Server = createServer(near => {
        if (down) {
            near.on("error", () => undefined);
            near.destroy();
            return;
        }
        const far = connect({ host: target.hostname, port: Number(target.port) });
        let losing = false;
        let holding = false;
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
                const { deliver, hold } = armed;
                holding = hold;
                armed.left -= 1;
                if (armed.left <= 0) armed = undefined;
                if (!deliver) return hangUp();
            }
            far.write(data);
        });
        far.on("data", data => {
            if (holding) return;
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
        loseAnswerTo(pattern, { times = 1, deliver = true, hold = false } = {}) {
            armed = { pattern, left: times, deliver, hold };
        },
        setDown(value) {
            down = value;
            if (down) for (const socket of sockets) socket.destroy();
        },
        lost: () => lost,
        async close() {
            for (const socket of sockets) socket.destroy();
            await new Promise(resolve => relay.close(resolve));
        }
    };
}
