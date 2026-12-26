/**
 * What a failed request says to a person. One that got no answer carries the
 * address it asked and the browser's words for it, which are for the console.
 */
export function failureText(error: unknown, t: (key: string) => string): string {
    // By its code: the error can come from another copy of the types package.
    if (typeof error === "object" && error !== null && "code" in error && error.code === "NETWORK_ERROR")
        return t("error_server_unreachable");
    return error instanceof Error ? error.message : String(error);
}
