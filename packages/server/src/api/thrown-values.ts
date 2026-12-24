import type { MiddlewareHandler } from "hono";

import type { HonoEnv } from "./types";
import { errorHandler } from "./errors";

/** Long enough to say what was thrown, short enough for one log line. */
const MAX_DESCRIPTION = 500;

/**
 * Answer a thrown value that is not an `Error` as the error it stands for.
 *
 * Hono hands `onError` nothing but `Error`s and passes anything else on to the
 * server, past the request log: `throw "no stock"`, or `if (error) throw error`
 * with the plain object several SDKs return, answered an empty 500 and left no
 * line saying which function failed, or that one had.
 */
export const answerThrownValues: MiddlewareHandler<HonoEnv> = async (c, next) => {
    try {
        await next();
    } catch (thrown: unknown) {
        if (thrown instanceof Error) throw thrown;
        const answer = await errorHandler(new Error(`Thrown, and not an Error: ${describe(thrown)}`), c);
        c.res = answer;
    }
};

function describe(thrown: unknown): string {
    let text: string | undefined;
    if (thrown instanceof Response) {
        text = `a Response with status ${thrown.status} (return it instead)`;
    } else if (typeof thrown === "object" && thrown !== null) {
        const message: unknown = Reflect.get(thrown, "message");
        if (typeof message === "string" && message !== "") {
            text = message;
        } else {
            try {
                text = JSON.stringify(thrown);
            } catch {
                // Circular, a bigint, a getter that throws: its kind is all there is to say.
                text = Object.prototype.toString.call(thrown);
            }
        }
    }
    return (text ?? String(thrown)).slice(0, MAX_DESCRIPTION);
}
