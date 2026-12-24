/** Long enough to say what was thrown, short enough for one log line. */
const MAX_DESCRIPTION = 500;

/**
 * What a thrown value that is not an `Error` says of the failure: its
 * `message` if it has one (the plain error object several SDKs return), its
 * JSON otherwise. `String()` of either is `[object Object]`.
 */
export function describeThrown(thrown: unknown): string {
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
