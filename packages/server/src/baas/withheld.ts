/** What stands where a caller may see that a value is set, and not the value. */
export const WITHHELD = "•••";

/**
 * The address a call goes to, without what may be a secret in it: the path of a
 * Slack or Discord hook is its password, and a query or a `user:password@`
 * often holds one.
 */
export function withheldUrl(url: string): string {
    try {
        const { origin, pathname, search, username, password } = new URL(url);
        if (origin === "null") return WITHHELD;
        return pathname === "/" && !search && !username && !password ? url : `${origin}/${WITHHELD}`;
    } catch {
        return WITHHELD;
    }
}

/** The headers a call sends, by name alone. An `Authorization` is somebody's credential. */
export function withheldHeaders(headers: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.keys(headers).map(name => [name, WITHHELD]));
}
