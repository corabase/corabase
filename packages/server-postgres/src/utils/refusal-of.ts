/**
 * What an error says about how to answer it, to carry onto the error that
 * names which row of a batch failed.
 *
 * A server error spells its status `statusCode`; the `CorabaseApiError` a hook
 * throws, or is turned into, spells it `status`. Read by the first name alone,
 * a hook's refusal of one row in a bulk write answered 500.
 */
export function refusalOf(error: unknown): { statusCode?: number; code?: string; name?: string } {
    if (typeof error !== "object" || error === null) return {};
    const status = "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode
        : "status" in error && typeof error.status === "number" ? error.status : undefined;
    return {
        statusCode: status,
        code: "code" in error && typeof error.code === "string" ? error.code : undefined,
        name: "name" in error && typeof error.name === "string" ? error.name : undefined
    };
}
